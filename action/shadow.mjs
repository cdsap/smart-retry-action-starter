import {appendFile, open} from 'node:fs/promises';
import {classify} from '../dist/inference.js';

async function read(path, limit) {
  const f = await open(path, 'r');
  try {
    const b = Buffer.alloc(limit + 1);
    let n = 0;
    while (n < b.length) {
      const {bytesRead} = await f.read(b, n, b.length - n, null);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n > limit) throw new Error('oversized input');
    return new TextDecoder('utf-8', {fatal: true}).decode(b.subarray(0, n));
  } finally {
    await f.close();
  }
}

function formatSummary(payload, modelVersion) {
  const scoreText = typeof payload.score === 'number' ? payload.score.toFixed(4) : 'n/a';
  const versionText = /^[A-Za-z0-9._-]+$/.test(modelVersion) ? modelVersion : 'unknown';
  return [
    '### Smart Retry Shadow Classification',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Mode | \`${payload.mode}\` (dry-run) |`,
    `| Decision | \`${payload.decision}\` |`,
    `| Score | \`${scoreText}\` |`,
    `| Model | \`${versionText}\` |`,
    '| Retry Requested | `false` |',
    '',
  ].join('\n');
}

try {
  const model = JSON.parse(await read(process.env.MODEL_PATH, 250000));
  const result = classify(model, await read(process.env.LOG_PATH, 65536));
  const payload = {
    mode: 'shadow',
    decision: result ? (result.aboveThreshold ? 'candidate' : 'below_threshold') : 'abstain',
    score: result?.score ?? null,
    retryRequested: false,
  };
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, formatSummary(payload, model.model_version), 'utf8');
  }
  if (process.env.GITHUB_OUTPUT) {
    const scoreOut = payload.score === null ? '' : String(payload.score);
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `decision=${payload.decision}\nscore=${scoreOut}\nretry-requested=false\n`,
      'utf8'
    );
  }
  console.log(JSON.stringify(payload));
} catch {
  console.error('Shadow classification unavailable');
  process.exitCode = 1;
}
