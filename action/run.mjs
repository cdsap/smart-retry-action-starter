import { appendFile, open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateAndAct } from '../dist/controller.js';
import { classify } from '../dist/inference.js';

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

export async function run(fetchFn = fetch) {
  const modelPathInput = process.env.MODEL_PATH?.trim() || path.join(ACTION_ROOT, 'models/model-v0.1.0.json');
  const model = JSON.parse(await readBounded(modelPathInput, 250_000));
  const runIdRaw = process.env.RUN_ID?.trim();

  if (!runIdRaw) {
    const logPath = process.env.LOG_PATH?.trim();
    if (!logPath) throw new Error('Either RUN_ID or LOG_PATH is required');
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
      dryRun: parseBool(process.env.DRY_RUN, true),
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
