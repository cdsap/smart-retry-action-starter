import { spawn } from 'node:child_process';
import { appendFile, chmod, copyFile, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWithSmartRetry } from '../dist/command-runner.js';
import { evaluateAndAct } from '../dist/controller.js';
import { classify } from '../dist/inference.js';
import { installRetry429Shell } from './install-shell.mjs';

const SHIM_MARKER = '# smart-retry-gradlew-shim';

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export async function installGradlewShim(options = {}) {
  const gradlewPath = path.resolve(options.gradlewPath || path.join(process.cwd(), 'gradlew'));
  const existing = await readFile(gradlewPath, 'utf8');
  if (existing.includes(SHIM_MARKER)) {
    return { installed: true, alreadyInstalled: true, gradlewPath };
  }
  const backupDir = path.join(
    options.tempDir || process.env.RUNNER_TEMP || os.tmpdir(),
    'smart-retry-gradlew'
  );
  await mkdir(backupDir, { recursive: true });
  const realPath = path.join(backupDir, 'gradlew.orig');
  await copyFile(gradlewPath, realPath);
  await chmod(realPath, 0o755);

  const wrapperScript = path.join(ACTION_ROOT, 'action/gradlew-wrapper.mjs');
  const modelPath = options.modelPath || path.join(ACTION_ROOT, 'models/model-v0.1.0.json');
  const shim = [
    '#!/usr/bin/env bash',
    SHIM_MARKER,
    `export SMART_RETRY_REAL_GRADLEW=${shellQuote(realPath)}`,
    `export SMART_RETRY_MODEL_PATH=${shellQuote(modelPath)}`,
    `export SMART_RETRY_MAX_RETRIES=${shellQuote(options.maxRetries ?? '3')}`,
    `export SMART_RETRY_THRESHOLD=${shellQuote(options.confidenceThreshold ?? '')}`,
    `export SMART_RETRY_INITIAL_DELAY=${shellQuote(options.initialDelaySeconds ?? '60')}`,
    `export SMART_RETRY_BACKOFF_MULTIPLIER=${shellQuote(options.backoffMultiplier ?? '2')}`,
    `export SMART_RETRY_MAX_DELAY=${shellQuote(options.maxDelaySeconds ?? '300')}`,
    `export SMART_RETRY_DRY_RUN=${shellQuote(options.dryRun ? 'true' : 'false')}`,
    `exec ${shellQuote(process.execPath)} ${shellQuote(wrapperScript)} "$@"`,
    '',
  ].join('\n');

  await writeFile(gradlewPath, shim, 'utf8');
  await chmod(gradlewPath, 0o755);
  return { installed: true, alreadyInstalled: false, gradlewPath, realPath };
}

export function spawnShellCommand(command, workingDirectory, maxCaptureChars = 200_000) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-eo', 'pipefail', '-c', command], {
      cwd: workingDirectory || process.cwd(),
      env: process.env,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    let captured = '';
    const append = (chunk, target) => {
      target.write(chunk);
      captured += chunk.toString('utf8');
      if (captured.length > maxCaptureChars) {
        captured = captured.slice(captured.length - maxCaptureChars);
      }
    };
    child.stdout.on('data', (chunk) => append(chunk, process.stdout));
    child.stderr.on('data', (chunk) => append(chunk, process.stderr));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ exitCode: code ?? 1, output: captured });
    });
  });
}

const ACTION_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function readBounded(filePath, limit) {
  const f = await open(filePath, 'r');
  try {
    const b = Buffer.alloc(limit + 1);
    let n = 0;
    while (n < b.length) {
      const { bytesRead } = await f.read(b, n, b.length - n, null);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n > limit) throw new Error('oversized input');
    return new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, n));
  } finally {
    await f.close();
  }
}

function parseBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const low = value.trim().toLowerCase();
  if (low === 'true') return true;
  if (low === 'false') return false;
  throw new Error('Invalid boolean input');
}

function parseOptionalNumber(value) {
  if (value === undefined || value.trim() === '') return undefined;
  const num = Number(value);
  if (!Number.isFinite(num)) throw new Error('Invalid numeric input');
  return num;
}

function sanitize(value) {
  return /^[A-Za-z0-9._\-\s/]+$/.test(value) ? value : 'unknown';
}

function formatSummary(result) {
  const scoreText = typeof result.score === 'number' ? result.score.toFixed(4) : 'n/a';
  const lines = [
    `### Smart Retry Action (${result.mode})`,
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Mode | \`${result.mode}\` |`,
    `| Decision | \`${result.decision}\` |`,
    `| Reason | \`${sanitize(result.reason)}\` |`,
    `| Score | \`${scoreText}\` |`,
    `| Retry Count | \`${result.retryCount}\` |`,
    `| Model | \`${sanitize(result.modelVersion)}\` |`,
    `| Retry Requested | \`${result.retryRequested}\` |`,
    '',
  ];
  return lines.join('\n');
}

async function emitOutputs(result) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, formatSummary(result), 'utf8');
  }
  if (process.env.GITHUB_OUTPUT) {
    const scoreOut = result.score === null ? '' : String(result.score);
    const out = [
      `decision=${result.decision}`,
      `reason=${sanitize(result.reason)}`,
      `retry-count=${result.retryCount}`,
      `model-version=${sanitize(result.modelVersion)}`,
      `retry-requested=${result.retryRequested}`,
      `score=${scoreOut}`,
      '',
    ].join('\n');
    await appendFile(process.env.GITHUB_OUTPUT, out, 'utf8');
  }
}

export async function run(fetchFn = fetch, execFn = spawnShellCommand, sleepFn = undefined) {
  const modelPathInput = process.env.MODEL_PATH?.trim() || path.join(ACTION_ROOT, 'models/model-v0.1.0.json');
  const model = JSON.parse(await readBounded(modelPathInput, 250_000));
  const actionMode = (process.env.ACTION_MODE || '').trim().toLowerCase();

  if (actionMode === 'install-shell') {
    const allowedTestHosts = (process.env.ALLOWED_TEST_HOSTS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const installed = await installRetry429Shell({
      modelPath: modelPathInput,
      maxRetries: parseOptionalNumber(process.env.MAX_RETRIES),
      jobMaxRetries: parseOptionalNumber(process.env.JOB_MAX_RETRIES) ?? null,
      confidenceThreshold: parseOptionalNumber(process.env.CONFIDENCE_THRESHOLD) ?? model.threshold,
      initialDelaySeconds: parseOptionalNumber(process.env.INITIAL_DELAY_SECONDS),
      backoffMultiplier: parseOptionalNumber(process.env.BACKOFF_MULTIPLIER),
      maxDelaySeconds: parseOptionalNumber(process.env.MAX_DELAY_SECONDS),
      jitterRatio: parseOptionalNumber(process.env.JITTER_RATIO),
      dryRun: parseBool(process.env.DRY_RUN, false),
      allowedTestHosts,
    });
    const result = {
      mode: installed.config.dryRun ? 'shadow' : 'live',
      decision: 'installed',
      reason: 'retry429 shell installed',
      retryCount: 0,
      modelVersion: model.model_version,
      retryRequested: false,
      score: null,
      binDir: installed.binDir,
      binPath: installed.binPath,
      configPath: installed.configPath,
    };
    await emitOutputs(result);
    console.log(JSON.stringify(result));
    return result;
  }

  const command = process.env.COMMAND?.trim();

  if (command) {
    const result = await runWithSmartRetry(
      { execFn, sleep: sleepFn },
      model,
      {
        command,
        workingDirectory: process.env.WORKING_DIRECTORY?.trim() || undefined,
        maxRetries: parseOptionalNumber(process.env.MAX_RETRIES),
        confidenceThreshold: parseOptionalNumber(process.env.CONFIDENCE_THRESHOLD),
        initialDelaySeconds: parseOptionalNumber(process.env.INITIAL_DELAY_SECONDS),
        backoffMultiplier: parseOptionalNumber(process.env.BACKOFF_MULTIPLIER),
        maxDelaySeconds: parseOptionalNumber(process.env.MAX_DELAY_SECONDS),
        dryRun: parseBool(process.env.DRY_RUN, false),
      }
    );
    await emitOutputs(result);
    if (result.exitCode !== 0) {
      process.exitCode = result.exitCode;
    }
    return result;
  }

  const logPath = process.env.LOG_PATH?.trim();

  if (logPath) {
    const scored = classify(model, await readBounded(logPath, 65_536));
    const result = {
      mode: 'shadow',
      decision: scored ? (scored.aboveThreshold ? 'candidate' : 'below_threshold') : 'abstain',
      reason: scored ? (scored.aboveThreshold ? 'dry run' : 'below threshold') : 'abstain',
      retryCount: 0,
      modelVersion: model.model_version,
      retryRequested: false,
      score: scored?.score ?? null,
    };
    await emitOutputs(result);
    console.log(JSON.stringify(result));
    return result;
  }

  const runIdRaw = process.env.RUN_ID?.trim();
  if (!runIdRaw) {
    const shimInfo = await installGradlewShim({
      gradlewPath: process.env.GRADLEW_PATH?.trim() || undefined,
      modelPath: modelPathInput,
      maxRetries: process.env.MAX_RETRIES?.trim() || '3',
      confidenceThreshold: process.env.CONFIDENCE_THRESHOLD?.trim() || '',
      initialDelaySeconds: process.env.INITIAL_DELAY_SECONDS?.trim() || '60',
      backoffMultiplier: process.env.BACKOFF_MULTIPLIER?.trim() || '2',
      maxDelaySeconds: process.env.MAX_DELAY_SECONDS?.trim() || '300',
      dryRun: parseBool(process.env.DRY_RUN, false),
    });
    const result = {
      mode: parseBool(process.env.DRY_RUN, false) ? 'shadow' : 'live',
      decision: 'installed',
      reason: shimInfo.alreadyInstalled ? 'gradlew shim already installed' : 'gradlew shim installed',
      retryCount: 0,
      modelVersion: model.model_version,
      retryRequested: false,
      score: null,
    };
    await emitOutputs(result);
    console.log(JSON.stringify(result));
    return result;
  }
  const runId = Number(runIdRaw);
  const expectedAttempt = Number(process.env.EXPECTED_ATTEMPT?.trim());
  const token = process.env.GITHUB_TOKEN?.trim() || '';
  const repository = process.env.GITHUB_REPOSITORY?.trim() || '';
  const headRepository = process.env.HEAD_REPOSITORY?.trim() || repository;
  const workflowName = process.env.WORKFLOW_NAME?.trim() || undefined;
  const allowedWorkflows = (process.env.ALLOWED_WORKFLOWS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const result = await evaluateAndAct(
    { fetchFn },
    model,
    {
      token,
      repository,
      headRepository,
      runId,
      expectedAttempt,
      workflowName,
      allowedWorkflows,
      maxRetries: parseOptionalNumber(process.env.MAX_RETRIES),
      confidenceThreshold: parseOptionalNumber(process.env.CONFIDENCE_THRESHOLD),
      initialDelaySeconds: parseOptionalNumber(process.env.INITIAL_DELAY_SECONDS),
      backoffMultiplier: parseOptionalNumber(process.env.BACKOFF_MULTIPLIER),
      maxDelaySeconds: parseOptionalNumber(process.env.MAX_DELAY_SECONDS),
      dryRun: parseBool(process.env.DRY_RUN, false),
    }
  );

  await emitOutputs(result);
  console.log(JSON.stringify(result));
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(() => {
    console.error('Smart retry action failed closed');
    process.exitCode = 1;
  });
}
