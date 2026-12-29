import { extractCausalExcerpt, hasCorrelatedDependency429 } from './controller.js';
import { classify, type Model } from './inference.js';
import { backoffSeconds } from './retry-policy.js';

export interface CommandExecutionResult {
  exitCode: number;
  output: string;
}

export type CommandExecutor = (
  command: string,
  workingDirectory?: string
) => Promise<CommandExecutionResult>;

export interface CommandRetryParams {
  command: string;
  workingDirectory?: string;
  maxRetries?: number;
  confidenceThreshold?: number;
  initialDelaySeconds?: number;
  backoffMultiplier?: number;
  maxDelaySeconds?: number;
  dryRun?: boolean;
}

export interface CommandRetryResult {
  mode: 'shadow' | 'live';
  decision: 'succeeded' | 'retried_succeeded' | 'candidate' | 'below_threshold' | 'abstain' | 'blocked';
  reason: string;
  retryCount: number;
  modelVersion: string;
  retryRequested: boolean;
  score: number | null;
  exitCode: number;
  attempts: number;
}

export interface CommandRetryDeps {
  execFn: CommandExecutor;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}

export async function runWithSmartRetry(
  deps: CommandRetryDeps,
  model: Model,
  params: CommandRetryParams
): Promise<CommandRetryResult> {
  if (!params.command || !params.command.trim()) {
    throw new Error('Missing command');
  }
  const dryRun = params.dryRun ?? false;
  const maxRetries = params.maxRetries ?? 3;
  const threshold = params.confidenceThreshold ?? model.threshold;
  const initialDelay = params.initialDelaySeconds ?? 60;
  const backoffMultiplier = params.backoffMultiplier ?? 2;
  const maxDelay = params.maxDelaySeconds ?? 300;
  if (
    !Number.isSafeInteger(maxRetries) ||
    maxRetries < 0 ||
    maxRetries > 5 ||
    !Number.isFinite(threshold) ||
    threshold < 0.5 ||
    threshold > 1
  ) {
    throw new Error('Invalid retry configuration');
  }

  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? ((msg: string) => console.error(msg));

  let lastScore: number | null = null;
  let retried = false;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const { exitCode, output } = await deps.execFn(params.command, params.workingDirectory);
    if (exitCode === 0) {
      return {
        mode: dryRun ? 'shadow' : 'live',
        decision: retried ? 'retried_succeeded' : 'succeeded',
        reason: retried ? 'retry succeeded' : 'command succeeded',
        retryCount: attempt - 1,
        modelVersion: model.model_version,
        retryRequested: retried,
        score: lastScore,
        exitCode: 0,
        attempts: attempt,
      };
    }

    const excerpt = extractCausalExcerpt(output);
    const correlated429 = hasCorrelatedDependency429(excerpt);
    const scored = classify(model, excerpt);
    lastScore = scored?.score ?? null;

    if (!scored) {
      return {
        mode: dryRun ? 'shadow' : 'live',
        decision: 'abstain',
        reason: 'abstain',
        retryCount: attempt - 1,
        modelVersion: model.model_version,
        retryRequested: retried,
        score: null,
        exitCode,
        attempts: attempt,
      };
    }

    if (!correlated429 || scored.score < threshold) {
      return {
        mode: dryRun ? 'shadow' : 'live',
        decision: 'below_threshold',
        reason: correlated429 ? 'below threshold' : 'non-429 failure',
        retryCount: attempt - 1,
        modelVersion: model.model_version,
        retryRequested: retried,
        score: scored.score,
        exitCode,
        attempts: attempt,
      };
    }

    if (dryRun) {
      return {
        mode: 'shadow',
        decision: 'candidate',
        reason: 'dry run',
        retryCount: attempt - 1,
        modelVersion: model.model_version,
        retryRequested: false,
        score: scored.score,
        exitCode,
        attempts: attempt,
      };
    }

    if (attempt - 1 >= maxRetries) {
      return {
        mode: 'live',
        decision: 'blocked',
        reason: 'retry budget exhausted',
        retryCount: attempt - 1,
        modelVersion: model.model_version,
        retryRequested: retried,
        score: scored.score,
        exitCode,
        attempts: attempt,
      };
    }

    const delaySeconds = backoffSeconds(attempt - 1, initialDelay, backoffMultiplier, maxDelay);
    retried = true;
    log(
      `[smart-retry] Detected Gradle HTTP 429 (score=${scored.score.toFixed(4)}); retrying attempt ${attempt + 1}/${maxRetries + 1} in ${delaySeconds}s...`
    );
    if (delaySeconds > 0) {
      await sleep(delaySeconds * 1000);
    }
  }

  /* c8 ignore next */
  throw new Error('Unreachable retry state');
}
