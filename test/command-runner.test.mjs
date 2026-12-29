import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runWithSmartRetry } from '../dist/command-runner.js';
import { run as runAction, spawnShellCommand } from '../action/run.mjs';

const MODEL_PATH = new URL('../models/model-v0.1.0.json', import.meta.url).pathname;
const model = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));

const MAVEN_429_OUTPUT = [
  "Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0.",
  "Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.",
  'Received status code 429 from server: Too Many Requests',
].join('\n');

const COMPILE_ERR_OUTPUT = [
  "Execution failed for task ':compiler-tests:test'.",
  'There were failing tests.',
  'AssertionError: expected true but was false',
].join('\n');

test('spawnShellCommand executes bash command, captures stdout/stderr, and bounds buffer', async () => {
  const ok = await spawnShellCommand('echo hello && echo err >&2', os.tmpdir());
  assert.equal(ok.exitCode, 0);
  assert.ok(ok.output.includes('hello'));
  assert.ok(ok.output.includes('err'));

  const trunc = await spawnShellCommand('printf 0123456789ABCDEF', os.tmpdir(), 6);
  assert.equal(trunc.exitCode, 0);
  assert.equal(trunc.output, 'ABCDEF');

  const fail = await spawnShellCommand('echo boom >&2 && exit 7', os.tmpdir());
  assert.equal(fail.exitCode, 7);
  assert.ok(fail.output.includes('boom'));
});

test('runWithSmartRetry retries Gradle HTTP 429 in-place with backoff and succeeds', async () => {
  const slept = [];
  const logs = [];
  let calls = 0;
  const execFn = async () => {
    calls++;
    if (calls === 1) return { exitCode: 1, output: MAVEN_429_OUTPUT };
    return { exitCode: 0, output: 'BUILD SUCCESSFUL' };
  };

  const res = await runWithSmartRetry(
    { execFn, sleep: async (ms) => { slept.push(ms); }, log: (m) => logs.push(m) },
    model,
    { command: './gradlew test', initialDelaySeconds: 10, maxRetries: 3 }
  );
  assert.equal(res.decision, 'retried_succeeded');
  assert.equal(res.exitCode, 0);
  assert.equal(res.attempts, 2);
  assert.equal(res.retryCount, 1);
  assert.equal(res.retryRequested, true);
  assert.deepEqual(slept, [10000]);
  assert.equal(logs.length, 1);

  // First-try success
  const okRes = await runWithSmartRetry(
    { execFn: async () => ({ exitCode: 0, output: 'ok' }) },
    model,
    { command: './gradlew test' }
  );
  assert.equal(okRes.decision, 'succeeded');
  assert.equal(okRes.retryCount, 0);
  assert.equal(okRes.retryRequested, false);
});

test('runWithSmartRetry stops immediately on permanent error, abstain, dry-run, or exhausted budget', async () => {
  // Permanent failure -> no retry
  let permCalls = 0;
  const permRes = await runWithSmartRetry(
    { execFn: async () => { permCalls++; return { exitCode: 1, output: COMPILE_ERR_OUTPUT }; } },
    model,
    { command: './gradlew test', initialDelaySeconds: 0 }
  );
  assert.equal(permRes.decision, 'below_threshold');
  assert.equal(permRes.exitCode, 1);
  assert.equal(permCalls, 1);

  // Abstain -> no retry
  const absRes = await runWithSmartRetry(
    { execFn: async () => ({ exitCode: 2, output: 'zzzz_unseen_1 zzzz_unseen_2' }) },
    model,
    { command: './gradlew test', initialDelaySeconds: 0 }
  );
  assert.equal(absRes.decision, 'abstain');
  assert.equal(absRes.exitCode, 2);

  // Dry-run on 429 -> no retry
  let dryCalls = 0;
  const dryRes = await runWithSmartRetry(
    { execFn: async () => { dryCalls++; return { exitCode: 1, output: MAVEN_429_OUTPUT }; } },
    model,
    { command: './gradlew test', dryRun: true }
  );
  assert.equal(dryRes.decision, 'candidate');
  assert.equal(dryRes.retryRequested, false);
  assert.equal(dryCalls, 1);

  // Exhausted budget
  let budgetCalls = 0;
  const budgetRes = await runWithSmartRetry(
    { execFn: async () => { budgetCalls++; return { exitCode: 1, output: MAVEN_429_OUTPUT }; }, sleep: async () => {}, log: () => {} },
    model,
    { command: './gradlew test', maxRetries: 1, initialDelaySeconds: 0 }
  );
  assert.equal(budgetRes.decision, 'blocked');
  assert.equal(budgetRes.reason, 'retry budget exhausted');
  assert.equal(budgetCalls, 2);

  // Validation errors
  await assert.rejects(() => runWithSmartRetry({}, model, { command: '   ' }), /Missing command/);
  await assert.rejects(() => runWithSmartRetry({}, model, { command: 'echo 1', maxRetries: 9 }), /Invalid retry/);
});

test('action/run.mjs executes COMMAND mode and propagates non-zero exit code on failure', async () => {
  const origEnv = { ...process.env };
  const origExitCode = process.exitCode;
  try {
    let attempt = 0;
    Object.assign(process.env, {
      COMMAND: './gradlew test',
      MAX_RETRIES: '2',
      INITIAL_DELAY_SECONDS: '0',
      DRY_RUN: 'false',
      MODEL_PATH,
    });
    delete process.env.LOG_PATH;
    delete process.env.RUN_ID;

    const ok = await runAction(
      fetch,
      async () => {
        attempt++;
        return attempt === 1
          ? { exitCode: 1, output: MAVEN_429_OUTPUT }
          : { exitCode: 0, output: 'ok' };
      },
      async () => {}
    );
    assert.equal(ok.decision, 'retried_succeeded');
    assert.equal(ok.exitCode, 0);

    const fail = await runAction(
      fetch,
      async () => ({ exitCode: 1, output: COMPILE_ERR_OUTPUT }),
      async () => {}
    );
    assert.equal(fail.decision, 'below_threshold');
    assert.equal(process.exitCode, 1);
  } finally {
    process.exitCode = origExitCode;
    for (const k of Object.keys(process.env)) {
      if (!(k in origEnv)) delete process.env[k];
    }
    Object.assign(process.env, origEnv);
  }
});
