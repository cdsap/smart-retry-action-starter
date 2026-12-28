import { classify, type Model } from './inference.js';
import { decide } from './retry-policy.js';

export const SHADOW_CONTROLLER_WORKFLOW = 'smart-retry-shadow';
export const DEFAULT_ALLOWED_REPOSITORIES = [
  'cdsap/ProjectGenerator',
  'ZacSweers/metro',
  'autonomousapps/dependency-analysis-gradle-plugin',
] as const;

export interface ShadowJobInput {
  jobId: number;
  excerpt: string;
  correlated429: boolean;
  permanentOrUnknown: boolean;
  reviewedLabel?: 'retryable' | 'non_retryable' | 'abstain';
}

export interface ShadowRunInput {
  repository: string;
  workflowName: string;
  runId: number;
  attempt: number;
  expectedAttempt: number;
  status: string;
  conclusion: string;
  eventDelivered: boolean;
  jobs: readonly ShadowJobInput[];
}

export interface ShadowConfig {
  allowedRepositories?: readonly string[];
  allowedWorkflows: readonly string[];
  maxRetries?: number;
  threshold?: number;
}

export interface ShadowJobResult {
  jobId: number;
  decision: 'candidate' | 'below_threshold' | 'abstain';
  score: number | null;
  coverage: number | null;
}

export interface ShadowRunResult {
  runId: number;
  attempt: number;
  eligible: boolean;
  requestRetry: false;
  reason: string;
  retryCount: number;
  eventDelivered: boolean;
  falsePositive: boolean;
  jobs: ShadowJobResult[];
}

export interface ShadowReplaySummary {
  mode: 'shadow';
  liveRetriesEnabled: false;
  totalRuns: number;
  eligibleRuns: number;
  blockedRuns: number;
  falsePositiveCount: number;
  falsePositiveRunIds: number[];
  eventDeliveredCount: number;
  missingEventDeliveryRunIds: number[];
}

export function evaluateShadowRun(
  model: Model,
  run: ShadowRunInput,
  config: ShadowConfig
): ShadowRunResult {
  const allowedRepos = config.allowedRepositories ?? DEFAULT_ALLOWED_REPOSITORIES;
  const sameRepository = allowedRepos.includes(run.repository);
  const allowedWorkflow =
    run.workflowName !== SHADOW_CONTROLLER_WORKFLOW &&
    config.allowedWorkflows.includes(run.workflowName);

  const jobResults: ShadowJobResult[] = [];
  const policyJobs = run.jobs.map((job) => {
    const scored = classify(model, job.excerpt);
    if (!scored) {
      jobResults.push({ jobId: job.jobId, decision: 'abstain', score: null, coverage: null });
      return { score: 0, correlated429: false, permanentOrUnknown: true };
    }
    jobResults.push({
      jobId: job.jobId,
      decision: scored.aboveThreshold ? 'candidate' : 'below_threshold',
      score: scored.score,
      coverage: scored.coverage,
    });
    return {
      score: scored.score,
      correlated429: job.correlated429,
      permanentOrUnknown: job.permanentOrUnknown,
    };
  });

  const decision = decide({
    attempt: run.attempt,
    expectedAttempt: run.expectedAttempt,
    maxRetries: config.maxRetries ?? 3,
    status: run.status,
    conclusion: run.conclusion,
    sameRepository,
    allowedWorkflow,
    dryRun: true,
    threshold: config.threshold ?? model.threshold,
    jobs: policyJobs,
  });

  const hasKnownPermanent = run.jobs.some((j) => j.reviewedLabel === 'non_retryable');
  return {
    runId: run.runId,
    attempt: run.attempt,
    eligible: decision.eligible,
    requestRetry: false,
    reason: decision.reason,
    retryCount: decision.retryCount,
    eventDelivered: run.eventDelivered,
    falsePositive: decision.eligible && hasKnownPermanent,
    jobs: jobResults,
  };
}

export function summarizeShadowReplay(results: readonly ShadowRunResult[]): ShadowReplaySummary {
  const falsePositiveRunIds = results.filter((r) => r.falsePositive).map((r) => r.runId);
  const missingEventDeliveryRunIds = results.filter((r) => !r.eventDelivered).map((r) => r.runId);
  const eligibleRuns = results.filter((r) => r.eligible).length;
  return {
    mode: 'shadow',
    liveRetriesEnabled: false,
    totalRuns: results.length,
    eligibleRuns,
    blockedRuns: results.length - eligibleRuns,
    falsePositiveCount: falsePositiveRunIds.length,
    falsePositiveRunIds,
    eventDeliveredCount: results.length - missingEventDeliveryRunIds.length,
    missingEventDeliveryRunIds,
  };
}
