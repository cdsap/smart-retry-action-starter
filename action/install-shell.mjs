import { appendFile, chmod, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateShellConfig } from '../dist/shell-policy.js';

const ACTION_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export async function installRetry429Shell(options = {}) {
  const config = validateShellConfig({
    maxRetries: options.maxRetries,
    jobMaxRetries: options.jobMaxRetries,
    confidenceThreshold: options.confidenceThreshold,
    initialDelaySeconds: options.initialDelaySeconds,
    backoffMultiplier: options.backoffMultiplier,
    maxDelaySeconds: options.maxDelaySeconds,
    jitterRatio: options.jitterRatio,
    dryRun: options.dryRun,
    allowedTestHosts: options.allowedTestHosts,
  });

  const modelPath = path.resolve(
    options.modelPath || path.join(ACTION_ROOT, 'models/model-v0.1.0.json')
  );
  const runnerTemp = options.runnerTemp || process.env.RUNNER_TEMP || os.tmpdir();
  const baseDir = await mkdtemp(path.join(runnerTemp, 'smart-retry-shell-'));
  await chmod(baseDir, 0o700);

  const configPath = path.join(baseDir, 'config.json');
  const statePath = path.join(baseDir, 'state.json');
  const binPath = path.join(baseDir, 'retry429');
  const entryScript = path.join(ACTION_ROOT, 'action/retry429.mjs');

  const persistedConfig = {
    version: 1,
    modelPath,
    statePath,
    config,
  };

  await writeFile(configPath, JSON.stringify(persistedConfig, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  await writeFile(statePath, JSON.stringify({ retriesUsed: 0 }) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });

  const executable = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `export SMART_RETRY_SHELL_CONFIG=${shellQuote(configPath)}`,
    `exec ${shellQuote(process.execPath)} ${shellQuote(entryScript)} "$@"`,
    '',
  ].join('\n');

  await writeFile(binPath, executable, { encoding: 'utf8', mode: 0o755 });
  await chmod(binPath, 0o755);

  const githubPath = options.githubPath ?? process.env.GITHUB_PATH;
  if (githubPath) {
    await appendFile(githubPath, `${baseDir}\n`, 'utf8');
  }

  const githubEnv = options.githubEnv ?? process.env.GITHUB_ENV;
  if (githubEnv) {
    const envLines = [
      `SMART_RETRY_SHELL_CONFIG=${configPath}`,
      `SMART_RETRY_SHELL_STATE=${statePath}`,
      'SMART_RETRY_CONTROLLER_DISABLED=1',
      '',
    ].join('\n');
    await appendFile(githubEnv, envLines, 'utf8');
  }

  return {
    installed: true,
    binDir: baseDir,
    binPath,
    configPath,
    statePath,
    modelPath,
    config,
  };
}
