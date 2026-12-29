import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStepScript } from '../dist/shell-engine.js';
import { validateShellConfig } from '../dist/shell-policy.js';

const HEAD_CAPTURE_CHARS = 32_000;
const TAIL_CAPTURE_CHARS = 160_000;

function createRollingCapture() {
  let head = '';
  let tail = '';
  let truncated = false;
  return {
    push(text) {
      if (head.length < HEAD_CAPTURE_CHARS) {
        const remaining = HEAD_CAPTURE_CHARS - head.length;
        head += text.slice(0, remaining);
        const overflow = text.slice(remaining);
        if (overflow) {
          tail += overflow;
          truncated = true;
        }
      } else {
        tail += text;
        truncated = true;
      }
      if (tail.length > TAIL_CAPTURE_CHARS) {
        tail = tail.slice(tail.length - TAIL_CAPTURE_CHARS);
      }
    },
    result() {
      if (!truncated) return head;
      return `${head}\n[smart-retry: middle output omitted]\n${tail}`;
    },
  };
}

export function createFileBudgetStore(statePath) {
  return {
    getUsed() {
      try {
        const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
        return Number.isSafeInteger(parsed.retriesUsed) && parsed.retriesUsed >= 0 ? parsed.retriesUsed : 0;
      } catch {
        return 0;
      }
    },
    increment() {
      const next = this.getUsed() + 1;
      writeFileSync(statePath, JSON.stringify({ retriesUsed: next }) + '\n', { encoding: 'utf8', mode: 0o600 });
      return next;
    },
  };
}

function killProcessGroup(pid, signal) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Child already exited.
    }
  }
}

export function createManagedBashExecutor(signalState) {
  return function execScript(scriptPath) {
    return new Promise((resolve, reject) => {
      const capture = createRollingCapture();
      const child = spawn('bash', ['--noprofile', '--norc', '-eo', 'pipefail', scriptPath], {
        cwd: process.cwd(),
        env: process.env,
        detached: true,
        stdio: ['inherit', 'pipe', 'pipe'],
      });
      signalState.activePid = child.pid;

      child.stdout.on('data', (chunk) => {
        process.stdout.write(chunk);
        capture.push(chunk.toString('utf8'));
      });
      child.stderr.on('data', (chunk) => {
        process.stderr.write(chunk);
        capture.push(chunk.toString('utf8'));
      });
      child.on('error', (err) => {
        signalState.activePid = null;
        reject(err);
      });
      child.on('close', (code, signal) => {
        signalState.activePid = null;
        const exitCode = code !== null ? code : signal === 'SIGINT' ? 130 : 143;
        resolve({ exitCode, signal, output: capture.result() });
      });
    });
  };
}

function formatStepSummary(result) {
  const scoreText = typeof result.score === 'number' ? result.score.toFixed(4) : 'n/a';
  return [
    `### Smart Retry Shell (\`retry429\` · ${result.mode})`,
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Decision | \`${result.decision}\` |`,
    `| Reason | \`${result.reason}\` |`,
    `| Attempts | \`${result.attempts}\` (retries: \`${result.retriesPerformed}\`) |`,
    `| Score | \`${scoreText}\` |`,
    `| Exit Code | \`${result.exitCode}\` |`,
    '',
  ].join('\n');
}

export async function runRetry429Cli(scriptPath = process.argv[2], depsOverride = undefined) {
  if (!scriptPath) {
    throw new Error('Usage: retry429 <script-path>');
  }
  const configPath = process.env.SMART_RETRY_SHELL_CONFIG;
  if (!configPath) {
    throw new Error('SMART_RETRY_SHELL_CONFIG is not set');
  }
  const persisted = JSON.parse(readFileSync(configPath, 'utf8'));
  const config = validateShellConfig(persisted.config ?? {});
  const model = JSON.parse(readFileSync(persisted.modelPath, 'utf8'));
  const scriptContent = readFileSync(scriptPath, 'utf8');

  const signalState = { cancelled: false, activePid: null, activeTimer: null, resolveWait: null };
  const onSignal = (sig) => {
    signalState.cancelled = true;
    if (signalState.activeTimer) {
      clearTimeout(signalState.activeTimer);
      signalState.activeTimer = null;
      if (signalState.resolveWait) {
        const fn = signalState.resolveWait;
        signalState.resolveWait = null;
        fn(false);
      }
    }
    killProcessGroup(signalState.activePid, sig);
  };

  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);

  const cancellableSleep = (ms) =>
    new Promise((resolve) => {
      if (signalState.cancelled) {
        resolve(false);
        return;
      }
      signalState.resolveWait = resolve;
      signalState.activeTimer = setTimeout(() => {
        signalState.activeTimer = null;
        signalState.resolveWait = null;
        resolve(!signalState.cancelled);
      }, ms);
    });

  try {
    const budgetStore = persisted.statePath ? createFileBudgetStore(persisted.statePath) : undefined;
    const result = await runStepScript(
      {
        execScript: depsOverride?.execScript ?? createManagedBashExecutor(signalState),
        sleep: depsOverride?.sleep ?? cancellableSleep,
        isCancelled: depsOverride?.isCancelled ?? (() => signalState.cancelled),
        budgetStore: depsOverride?.budgetStore ?? budgetStore,
        log: depsOverride?.log,
      },
      model,
      scriptPath,
      scriptContent,
      config
    );

    if (
      process.env.GITHUB_STEP_SUMMARY &&
      (result.retriesPerformed > 0 || result.decision === 'candidate' || result.decision === 'budget_exhausted')
    ) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatStepSummary(result), 'utf8');
    }

    if (result.exitCode !== 0) {
      process.exitCode = result.exitCode;
    }
    return result;
  } finally {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runRetry429Cli().catch((err) => {
    console.error(`[retry429] failed closed: ${err?.message ?? 'invalid configuration'}`);
    process.exitCode = 1;
  });
}
