import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWithSmartRetry } from '../dist/command-runner.js';

const ACTION_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function spawnBinary(binPath, args, maxCaptureChars = 200_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, args, {
      cwd: process.cwd(),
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

function parseOptionalNumber(value) {
  if (value === undefined || value.trim() === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

export async function runGradlewWrapper(args = process.argv.slice(2), execFn = undefined, sleepFn = undefined) {
  const realGradlew = process.env.SMART_RETRY_REAL_GRADLEW;
  if (!realGradlew) {
    throw new Error('SMART_RETRY_REAL_GRADLEW is not set');
  }
  const modelPath = process.env.SMART_RETRY_MODEL_PATH || path.join(ACTION_ROOT, 'models/model-v0.1.0.json');
  const model = JSON.parse(readFileSync(modelPath, 'utf8'));
  const runner = execFn ?? (() => spawnBinary(realGradlew, args));

  const result = await runWithSmartRetry(
    { execFn: runner, sleep: sleepFn },
    model,
    {
      command: `${realGradlew} ${args.join(' ')}`.trim(),
      maxRetries: parseOptionalNumber(process.env.SMART_RETRY_MAX_RETRIES),
      confidenceThreshold: parseOptionalNumber(process.env.SMART_RETRY_THRESHOLD),
      initialDelaySeconds: parseOptionalNumber(process.env.SMART_RETRY_INITIAL_DELAY),
      backoffMultiplier: parseOptionalNumber(process.env.SMART_RETRY_BACKOFF_MULTIPLIER),
      maxDelaySeconds: parseOptionalNumber(process.env.SMART_RETRY_MAX_DELAY),
      dryRun: process.env.SMART_RETRY_DRY_RUN === 'true',
    }
  );

  if (result.exitCode !== 0) {
    process.exitCode = result.exitCode;
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runGradlewWrapper().catch((err) => {
    console.error(`[smart-retry] gradlew wrapper failed: ${err?.message ?? 'unknown error'}`);
    process.exitCode = 1;
  });
}
