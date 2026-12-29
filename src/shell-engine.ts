import { classify, type Model } from './inference.js';
import {
  assessCausalHttp429,
  assessScriptEligibility,
  computeJitteredBackoffSeconds,
  validateShellConfig,
  type ShellRetryConfig,
} from './shell-policy.js';

export interface ScriptExecResult {
  exitCode: number;
  signal?: string | null;
  output: string;
}

export type ScriptExecutor = (scriptPath: string) => Promise<ScriptExecResult>;

export interface JobBudgetStore {
  getUsed(): number;
  increment(): number;
}

export interface ShellEngineDeps {
  execScript: ScriptExecutor;
  sleep?: (ms: number) => Promise<boolean>; // returns false if cancelled
  isCancelled?: () => boolean;
  random?: () => number;
  budgetStore?: JobBudgetStore;
  log?: (msg: string) => void;
}

export interface AttemptTelemetry {
  attempt: number;
  exitCode: number;
  reason: string;
  score: number | null;
  delaySeconds: number;
}

export interface ShellEngineResult {
  mode: 'shadow' | 'live';
  eligibleScript: boolean;
  eligibilityReason: string;
  decision:
    | 'succeeded'
    | 'retried_succeeded'
    | 'passthrough_failed'
    | 'candidate'
    | 'vetoed'
    | 'below_threshold'
    | 'abstain'
    | 'budget_exhausted'
    | 'cancelled';
  reason: string;
  exitCode: number;
  attempts: number;
  retriesPerformed: number;
  score: number | null;
  telemetry: AttemptTelemetry[];
}

export async function runStepScript(
  deps: ShellEngineDeps,
  model: Model,
  scriptPath: string,
  scriptContent: string,
  rawConfig: Partial<ShellRetryConfig>
): Promise<ShellEngineResult> {
  const config = validateShellConfig(rawConfig);
  const mode: 'shadow' | 'live' = config.dryRun ? 'shadow' : 'live';
  const isCancelled = deps.isCancelled ?? (() => false);
  const log = deps.log ?? ((msg: string) => console.error(msg));
  const sleep =
    deps.sleep ??
    ((ms: number) =>
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(!isCancelled()), ms);
      }));

  const eligibility = assessScriptEligibility(scriptContent);
  if (!eligibility.eligible) {
    const res = await deps.execScript(scriptPath);
    return {
      mode,
      eligibleScript: false,
      eligibilityReason: eligibility.reason,
      decision: res.exitCode === 0 ? 'succeeded' : 'passthrough_failed',
      reason: res.exitCode === 0 ? 'command_succeeded' : eligibility.reason,
      exitCode: res.exitCode,
      attempts: 1,
      retriesPerformed: 0,
      score: null,
      telemetry: [{ attempt: 1, exitCode: res.exitCode, reason: eligibility.reason, score: null, delaySeconds: 0 }],
    };
  }

  const telemetry: AttemptTelemetry[] = [];
  let retriesPerformed = 0;
  let lastScore: number | null = null;

  for (let attempt = 1; attempt <= config.maxRetries + 1; attempt++) {
    const res = await deps.execScript(scriptPath);
    if (res.exitCode === 0) {
      telemetry.push({ attempt, exitCode: 0, reason: 'succeeded', score: lastScore, delaySeconds: 0 });
      return {
        mode,
        eligibleScript: true,
        eligibilityReason: eligibility.reason,
        decision: retriesPerformed > 0 ? 'retried_succeeded' : 'succeeded',
        reason: retriesPerformed > 0 ? 'retry_succeeded' : 'command_succeeded',
        exitCode: 0,
        attempts: attempt,
        retriesPerformed,
        score: lastScore,
        telemetry,
      };
    }

    if (isCancelled() || res.signal) {
      telemetry.push({ attempt, exitCode: res.exitCode, reason: 'cancelled', score: null, delaySeconds: 0 });
      return {
        mode,
        eligibleScript: true,
        eligibilityReason: eligibility.reason,
        decision: 'cancelled',
        reason: res.signal ? `signal_${res.signal}` : 'cancelled',
        exitCode: res.exitCode,
        attempts: attempt,
        retriesPerformed,
        score: lastScore,
        telemetry,
      };
    }

    const causal = assessCausalHttp429(res.output, { allowedTestHosts: config.allowedTestHosts });
    // Deterministic veto: ML score cannot override deterministic veto.
    if (!causal.correlated429 || causal.mixedFailure) {
      telemetry.push({ attempt, exitCode: res.exitCode, reason: causal.reason, score: null, delaySeconds: 0 });
      return {
        mode,
        eligibleScript: true,
        eligibilityReason: eligibility.reason,
        decision: 'vetoed',
        reason: causal.reason,
        exitCode: res.exitCode,
        attempts: attempt,
        retriesPerformed,
        score: null,
        telemetry,
      };
    }

    const scored = classify(model, causal.excerpt);
    lastScore = scored?.score ?? null;
    if (!scored) {
      telemetry.push({ attempt, exitCode: res.exitCode, reason: 'abstain', score: null, delaySeconds: 0 });
      return {
        mode,
        eligibleScript: true,
        eligibilityReason: eligibility.reason,
        decision: 'abstain',
        reason: 'abstain',
        exitCode: res.exitCode,
        attempts: attempt,
        retriesPerformed,
        score: null,
        telemetry,
      };
    }

    if (scored.score < config.confidenceThreshold) {
      telemetry.push({
        attempt,
        exitCode: res.exitCode,
        reason: 'below_threshold',
        score: scored.score,
        delaySeconds: 0,
      });
      return {
        mode,
        eligibleScript: true,
        eligibilityReason: eligibility.reason,
        decision: 'below_threshold',
        reason: 'below_threshold',
        exitCode: res.exitCode,
        attempts: attempt,
        retriesPerformed,
        score: scored.score,
        telemetry,
      };
    }

    if (config.dryRun) {
      telemetry.push({ attempt, exitCode: res.exitCode, reason: 'dry_run', score: scored.score, delaySeconds: 0 });
      log(
        `[retry429] dry-run candidate (attempt=${attempt}, score=${scored.score.toFixed(4)}, reason=correlated_gradle_http_429)`
      );
      return {
        mode: 'shadow',
        eligibleScript: true,
        eligibilityReason: eligibility.reason,
        decision: 'candidate',
        reason: 'dry_run',
        exitCode: res.exitCode,
        attempts: attempt,
        retriesPerformed: 0,
        score: scored.score,
        telemetry,
      };
    }

    if (retriesPerformed >= config.maxRetries) {
      telemetry.push({
        attempt,
        exitCode: res.exitCode,
        reason: 'step_retry_budget_exhausted',
        score: scored.score,
        delaySeconds: 0,
      });
      return {
        mode: 'live',
        eligibleScript: true,
        eligibilityReason: eligibility.reason,
        decision: 'budget_exhausted',
        reason: 'step_retry_budget_exhausted',
        exitCode: res.exitCode,
        attempts: attempt,
        retriesPerformed,
        score: scored.score,
        telemetry,
      };
    }

    if (config.jobMaxRetries !== null && deps.budgetStore) {
      const used = deps.budgetStore.getUsed();
      if (used >= config.jobMaxRetries) {
        telemetry.push({
          attempt,
          exitCode: res.exitCode,
          reason: 'job_retry_budget_exhausted',
          score: scored.score,
          delaySeconds: 0,
        });
        return {
          mode: 'live',
          eligibleScript: true,
          eligibilityReason: eligibility.reason,
          decision: 'budget_exhausted',
          reason: 'job_retry_budget_exhausted',
          exitCode: res.exitCode,
          attempts: attempt,
          retriesPerformed,
          score: scored.score,
          telemetry,
        };
      }
    }

    const delaySeconds = computeJitteredBackoffSeconds(retriesPerformed, config, deps.random);
    telemetry.push({
      attempt,
      exitCode: res.exitCode,
      reason: 'retry_scheduled',
      score: scored.score,
      delaySeconds,
    });
    log(
      `[retry429] Gradle HTTP 429 detected (attempt=${attempt}/${config.maxRetries + 1}, score=${scored.score.toFixed(4)}); retrying in ${delaySeconds}s`
    );

    if (delaySeconds > 0) {
      const completedWait = await sleep(delaySeconds * 1000);
      if (!completedWait || isCancelled()) {
        return {
          mode: 'live',
          eligibleScript: true,
          eligibilityReason: eligibility.reason,
          decision: 'cancelled',
          reason: 'cancelled_during_backoff',
          exitCode: res.exitCode,
          attempts: attempt,
          retriesPerformed,
          score: scored.score,
          telemetry,
        };
      }
    }

    retriesPerformed++;
    if (deps.budgetStore) {
      deps.budgetStore.increment();
    }
  }

  /* c8 ignore next */
  throw new Error('Unreachable shell retry state');
}
