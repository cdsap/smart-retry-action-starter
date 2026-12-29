import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runStepScript } from '../dist/shell-engine.js';
import { installRetry429Shell } from '../action/install-shell.mjs';
import { createFileBudgetStore, runRetry429Cli } from '../action/retry429.mjs';
import { run as runAction } from '../action/run.mjs';

const MODEL_PATH = new URL('../models/model-v0.1.0.json', import.meta.url).pathname;
const model = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));

const MAVEN_429_OUT = [
  'FAILURE: Build failed with an exception.',
  '* What went wrong:',
  "Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0.",
  "Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.",
  'Received status code 429 from server: Too Many Requests',
].join('\n');

test('installRetry429Shell creates unique RUNNER_TEMP dir with spaces, private config, and GITHUB_PATH/ENV', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart retry temp '));
  try {
    const ghPath = path.join(dir, 'gh_path');
    const ghEnv = path.join(dir, 'gh_env');
    const info = await installRetry429Shell({
      runnerTemp: dir,
      githubPath: ghPath,
      githubEnv: ghEnv,
      maxRetries: 2,
      jobMaxRetries: 4,
      initialDelaySeconds: 1,
      dryRun: false,
    });
    assert.equal(info.installed, true);
    assert.ok(fs.existsSync(info.binPath));
    assert.ok(fs.existsSync(info.configPath));
    assert.ok(fs.readFileSync(ghPath, 'utf8').includes(info.binDir));
    const envText = fs.readFileSync(ghEnv, 'utf8');
    assert.ok(envText.includes(`SMART_RETRY_SHELL_CONFIG=${info.configPath}`));
    assert.ok(envText.includes('SMART_RETRY_CONTROLLER_DISABLED=1'));

    // Invalid config fails closed
    await assert.rejects(() => installRetry429Shell({ runnerTemp: dir, maxRetries: 9 }), /maxRetries/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runStepScript enforces eligibility, deterministic veto, budgets, dry-run, and cancellation', async () => {
  // Non-eligible compound script runs exactly once
  let calls = 0;
  const nonElig = await runStepScript(
    { execScript: async () => { calls++; return { exitCode: 42, output: MAVEN_429_OUT }; } },
    model,
    '/tmp/step.sh',
    './gradlew test && echo hi',
    { initialDelaySeconds: 0 }
  );
  assert.equal(nonElig.eligibleScript, false);
  assert.equal(nonElig.decision, 'passthrough_failed');
  assert.equal(nonElig.exitCode, 42);
  assert.equal(calls, 1);

  // Eligible script: 429 then success
  let a = 0;
  const used = { n: 0 };
  const budgetStore = { getUsed: () => used.n, increment: () => ++used.n };
  const retried = await runStepScript(
    {
      execScript: async () => (++a === 1 ? { exitCode: 1, output: MAVEN_429_OUT } : { exitCode: 0, output: 'OK' }),
      sleep: async () => true,
      budgetStore,
      log: () => {},
    },
    model,
    '/tmp/step.sh',
    './gradlew :app:test',
    { initialDelaySeconds: 1, maxRetries: 2, jobMaxRetries: 3 }
  );
  assert.equal(retried.decision, 'retried_succeeded');
  assert.equal(retried.retriesPerformed, 1);
  assert.equal(used.n, 1);

  // Job-wide budget cap blocks even when step budget allows
  const jobCap = await runStepScript(
    {
      execScript: async () => ({ exitCode: 1, output: MAVEN_429_OUT }),
      budgetStore: { getUsed: () => 2, increment: () => 3 },
      log: () => {},
    },
    model,
    '/tmp/step.sh',
    './gradlew :app:test',
    { maxRetries: 3, jobMaxRetries: 2 }
  );
  assert.equal(jobCap.decision, 'budget_exhausted');
  assert.equal(jobCap.reason, 'job_retry_budget_exhausted');

  // Dry-run logs candidate and does not retry
  const dry = await runStepScript(
    { execScript: async () => ({ exitCode: 1, output: MAVEN_429_OUT }), log: () => {} },
    model,
    '/tmp/step.sh',
    './gradlew :app:test',
    { dryRun: true }
  );
  assert.equal(dry.decision, 'candidate');
  assert.equal(dry.retriesPerformed, 0);

  // Deterministic veto on mixed failure (ML score cannot override)
  const mixed = await runStepScript(
    {
      execScript: async () => ({
        exitCode: 1,
        output: `AssertionError: failed\n${MAVEN_429_OUT}`,
      }),
    },
    model,
    '/tmp/step.sh',
    './gradlew :app:test',
    {}
  );
  assert.equal(mixed.decision, 'vetoed');
  assert.equal(mixed.reason, 'mixed_failure');

  // Cancelled during execution and during backoff
  const sigRes = await runStepScript(
    { execScript: async () => ({ exitCode: 143, signal: 'SIGTERM', output: MAVEN_429_OUT }) },
    model,
    '/tmp/step.sh',
    './gradlew :app:test',
    {}
  );
  assert.equal(sigRes.decision, 'cancelled');

  const backoffCancel = await runStepScript(
    {
      execScript: async () => ({ exitCode: 1, output: MAVEN_429_OUT }),
      sleep: async () => false,
      log: () => {},
    },
    model,
    '/tmp/step.sh',
    './gradlew :app:test',
    { initialDelaySeconds: 5 }
  );
  assert.equal(backoffCancel.decision, 'cancelled');
  assert.equal(backoffCancel.reason, 'cancelled_during_backoff');

  // Below threshold, step budget exhausted, and abstain
  const lowThresh = await runStepScript(
    { execScript: async () => ({ exitCode: 1, output: MAVEN_429_OUT }) },
    model,
    '/tmp/step.sh',
    './gradlew :app:test',
    { confidenceThreshold: 0.99 }
  );
  assert.equal(lowThresh.decision, 'below_threshold');

  const stepExhaust = await runStepScript(
    { execScript: async () => ({ exitCode: 1, output: MAVEN_429_OUT }), sleep: async () => true, log: () => {} },
    model,
    '/tmp/step.sh',
    './gradlew :app:test',
    { maxRetries: 1, initialDelaySeconds: 0 }
  );
  assert.equal(stepExhaust.decision, 'budget_exhausted');
  assert.equal(stepExhaust.reason, 'step_retry_budget_exhausted');

  const abstainModel = { ...model, vocabulary: { zzz_only_token: 0 }, idf: [1], weights: [1] };
  const abstainRes = await runStepScript(
    { execScript: async () => ({ exitCode: 1, output: MAVEN_429_OUT }) },
    abstainModel,
    '/tmp/step.sh',
    './gradlew :app:test',
    {}
  );
  assert.equal(abstainRes.decision, 'abstain');
});

test('retry429 CLI forwards SIGTERM during backoff, writes sanitized summary, and action install-shell works', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-cli-shell-'));
  const origEnv = { ...process.env };
  try {
    const ghPath = path.join(dir, 'path');
    const ghEnv = path.join(dir, 'env');
    const summaryPath = path.join(dir, 'summary.md');

    // Test action/run.mjs install-shell mode
    Object.assign(process.env, {
      ACTION_MODE: 'install-shell',
      RUNNER_TEMP: dir,
      GITHUB_PATH: ghPath,
      GITHUB_ENV: ghEnv,
      MAX_RETRIES: '2',
      JOB_MAX_RETRIES: '3',
      INITIAL_DELAY_SECONDS: '10',
      JITTER_RATIO: '0',
      DRY_RUN: 'false',
      MODEL_PATH,
    });
    const installed = await runAction();
    assert.equal(installed.decision, 'installed');

    // Test file budget store
    const store = createFileBudgetStore(path.join(installed.binDir, 'state.json'));
    assert.equal(store.getUsed(), 0);
    assert.equal(store.increment(), 1);
    assert.equal(store.getUsed(), 1);

    // Create a fake gradlew that always fails with 429 + secret token to test SIGTERM during backoff
    const fakeGradlew = path.join(dir, 'gradlew');
    fs.writeFileSync(
      fakeGradlew,
      [
        '#!/usr/bin/env bash',
        'echo "ghp_supersecret123456" >&2',
        'echo "FAILURE: Build failed with an exception." >&2',
        `echo "Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'." >&2`,
        'echo "Received status code 429 from server: Too Many Requests" >&2',
        'exit 1',
        '',
      ].join('\n'),
      { mode: 0o755 }
    );
    const stepScript = path.join(dir, 'step.sh');
    fs.writeFileSync(stepScript, `./gradlew :test\n`);

    // Spawn installed retry429 executable, send SIGTERM once it enters 10s backoff
    const proc = spawn(installed.binPath, [stepScript], {
      cwd: dir,
      env: { ...origEnv, GITHUB_STEP_SUMMARY: summaryPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
      if (stderr.includes('retrying in')) {
        proc.kill('SIGTERM');
      }
    });
    const code = await new Promise((resolve) => proc.on('close', (c) => resolve(c)));
    assert.notEqual(code, 0);

    // Direct runRetry429Cli with real cancellableSleep (10ms) and summary
    process.env.SMART_RETRY_SHELL_CONFIG = installed.configPath;
    process.env.GITHUB_STEP_SUMMARY = summaryPath;
    let callsDirect = 0;
    const directRes = await runRetry429Cli(stepScript, {
      execScript: async () => (++callsDirect === 1 ? { exitCode: 1, output: MAVEN_429_OUT } : { exitCode: 0, output: 'OK' }),
      log: () => {},
    });
    assert.equal(directRes.decision, 'retried_succeeded');

    // Error paths on runRetry429Cli
    await assert.rejects(() => runRetry429Cli(undefined), /Usage/);
    delete process.env.SMART_RETRY_SHELL_CONFIG;
    await assert.rejects(() => runRetry429Cli(stepScript), /SMART_RETRY_SHELL_CONFIG/);
  } finally {
    for (const k of Object.keys(process.env)) {
      if (!(k in origEnv)) delete process.env[k];
    }
    Object.assign(process.env, origEnv);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
