import {
  getJobLog,
  getWorkflowRun,
  listAttemptJobs,
  requestRerunFailedJobs,
  type FetchLike,
  type RerunResult,
} from './github-api.js';
import { classify, type Model } from './inference.js';
import { backoffSeconds, decide } from './retry-policy.js';

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
const TS_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T\S+\s+/;
const HTTP_429_RE =
  /(?:status(?:\s+code)?\s*(?:=|:|is)?\s*429\b|http(?:\/\d(?:\.\d)?)?\s+429\b|received\s+status\s+code\s+429\b|too\s+many\s+requests)/i;
const DEP_HOST_OR_RESOLVE_RE =
  /(?:repo\.maven\.apache\.org|repo1\.maven\.org|plugins\.gradle\.org|services\.gradle\.org|dl\.google\.com|maven-metadata\.xml|could not resolve|could not download|could not get|could not head|failed to get resource|repository (?:mavenrepo|gradle central plugin repository) is disabled|artifactresolutionexception)/i;
const FAILURE_ANCHOR_RE =
  /(?:FAILURE:\s+Build failed|What went wrong:|Execution failed for task|##\[error\]|Caused by:|AssertionError|Compilation error)/i;

const CONTROLLER_WORKFLOW_NAMES = new Set(['smart-retry-shadow', 'Smart Retry Shadow', 'Smart Retry']);

export interface ControllerParams {
  token: string;
  repository: string;
  headRepository?: string;
  runId: number;
  expectedAttempt: number;
  workflowName?: string;
  allowedWorkflows: readonly string[];
  maxRetries?: number;
  confidenceThreshold?: number;
  initialDelaySeconds?: number;
  backoffMultiplier?: number;
  maxDelaySeconds?: number;
  dryRun?: boolean;
}

export interface ControllerJobSummary {
  jobId: number;
  name: string;
  decision: 'candidate' | 'below_threshold' | 'abstain';
  score: number | null;
  correlated429: boolean;
}

export interface ControllerResult {
  mode: 'shadow' | 'live';
  decision: 'retry' | 'candidate' | 'below_threshold' | 'abstain' | 'blocked';
  reason: string;
  retryCount: number;
  modelVersion: string;
  retryRequested: boolean;
  score: number | null;
  delaySeconds: number;
  jobs: ControllerJobSummary[];
  rerun?: RerunResult;
}

export interface ControllerDeps {
  fetchFn: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

function cleanAsciiLine(line: string): string {
  return line
    .replace(ANSI_RE, '')
    .replace(TS_PREFIX_RE, '')
    .replace(/[^\x00-\x7f]/g, '')
    .trimEnd();
}

export function extractCausalExcerpt(rawLog: string, maxChars = 4000): string {
  const lines = rawLog.split(/\r?\n/);
  let anchor = lines.findIndex((line) => HTTP_429_RE.test(line));
  if (anchor === -1) {
    anchor = lines.findIndex((line) => FAILURE_ANCHOR_RE.test(line));
  }
  const start = anchor === -1 ? Math.max(0, lines.length - 15) : Math.max(0, anchor - 6);
  const end = anchor === -1 ? lines.length : Math.min(lines.length, anchor + 10);
  const chunk = lines
    .slice(start, end)
    .map(cleanAsciiLine)
    .filter((line) => line.trim().length > 0);
  return chunk.join('\n').slice(0, maxChars);
}

export function hasCorrelatedDependency429(excerpt: string): boolean {
  return HTTP_429_RE.test(excerpt) && DEP_HOST_OR_RESOLVE_RE.test(excerpt);
}

export async function evaluateAndAct(
  deps: ControllerDeps,
  model: Model,
  params: ControllerParams
): Promise<ControllerResult> {
  const dryRun = params.dryRun ?? true;
  const threshold = params.confidenceThreshold ?? model.threshold;
  const maxRetries = params.maxRetries ?? 3;
  const initialDelay = params.initialDelaySeconds ?? 60;
  const backoffMultiplier = params.backoffMultiplier ?? 2;
  const maxDelay = params.maxDelaySeconds ?? 300;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let run;
  try {
    run = await getWorkflowRun(deps.fetchFn, params.token, params.repository, params.runId);
  } catch {
    return {
      mode: dryRun ? 'shadow' : 'live',
      decision: 'blocked',
      reason: 'github api error',
      retryCount: Math.max(0, params.expectedAttempt - 1),
      modelVersion: model.model_version,
      retryRequested: false,
      score: null,
      delaySeconds: 0,
      jobs: [],
    };
  }

  const workflowName = params.workflowName ?? run.name ?? '';
  const sameRepository = (params.headRepository ?? params.repository) === params.repository;
  const allowedWorkflow =
    workflowName.length > 0 &&
    !CONTROLLER_WORKFLOW_NAMES.has(workflowName) &&
    (params.allowedWorkflows.length === 0 || params.allowedWorkflows.includes(workflowName));

  let failedJobs;
  try {
    const allJobs = await listAttemptJobs(
      deps.fetchFn,
      params.token,
      params.repository,
      params.runId,
      params.expectedAttempt
    );
    failedJobs = allJobs.filter((job) => job.conclusion === 'failure');
  } catch {
    return {
      mode: dryRun ? 'shadow' : 'live',
      decision: 'blocked',
      reason: 'github api error',
      retryCount: Math.max(0, run.run_attempt - 1),
      modelVersion: model.model_version,
      retryRequested: false,
      score: null,
      delaySeconds: 0,
      jobs: [],
    };
  }

  const jobSummaries: ControllerJobSummary[] = [];
  const policyJobs: { score: number; correlated429: boolean; permanentOrUnknown: boolean }[] = [];

  for (const job of failedJobs) {
    let rawLog: string;
    try {
      rawLog = await getJobLog(deps.fetchFn, params.token, params.repository, job.id);
    } catch {
      jobSummaries.push({
        jobId: job.id,
        name: job.name,
        decision: 'abstain',
        score: null,
        correlated429: false,
      });
      policyJobs.push({ score: 0, correlated429: false, permanentOrUnknown: true });
      continue;
    }

    const excerpt = extractCausalExcerpt(rawLog);
    const correlated429 = hasCorrelatedDependency429(excerpt);
    const scored = classify(model, excerpt);
    if (!scored) {
      jobSummaries.push({
        jobId: job.id,
        name: job.name,
        decision: 'abstain',
        score: null,
        correlated429,
      });
      policyJobs.push({ score: 0, correlated429, permanentOrUnknown: true });
      continue;
    }

    const above = scored.score >= threshold;
    jobSummaries.push({
      jobId: job.id,
      name: job.name,
      decision: above ? 'candidate' : 'below_threshold',
      score: scored.score,
      correlated429,
    });
    policyJobs.push({
      score: scored.score,
      correlated429,
      permanentOrUnknown: !correlated429 || !above,
    });
  }

  const policyDecision = decide({
    attempt: run.run_attempt,
    expectedAttempt: params.expectedAttempt,
    maxRetries,
    status: run.status,
    conclusion: run.conclusion ?? '',
    sameRepository,
    allowedWorkflow,
    dryRun,
    threshold,
    jobs: policyJobs,
  });

  const minScore = jobSummaries.length
    ? jobSummaries.reduce<number | null>(
        (acc, j) => (j.score === null ? null : acc === null ? j.score : Math.min(acc, j.score)),
        null
      )
    : null;

  if (!policyDecision.requestRetry) {
    let overallDecision: ControllerResult['decision'] = 'blocked';
    if (policyDecision.eligible) {
      overallDecision = 'candidate';
    } else if (jobSummaries.length > 0 && jobSummaries.every((j) => j.decision === 'abstain')) {
      overallDecision = 'abstain';
    } else if (jobSummaries.some((j) => j.decision === 'below_threshold')) {
      overallDecision = 'below_threshold';
    }
    return {
      mode: dryRun ? 'shadow' : 'live',
      decision: overallDecision,
      reason: policyDecision.reason,
      retryCount: policyDecision.retryCount,
      modelVersion: model.model_version,
      retryRequested: false,
      score: minScore,
      delaySeconds: 0,
      jobs: jobSummaries,
    };
  }

  const delaySeconds = backoffSeconds(
    policyDecision.retryCount,
    initialDelay,
    backoffMultiplier,
    maxDelay
  );
  if (delaySeconds > 0) {
    await sleep(delaySeconds * 1000);
  }

  const rerun = await requestRerunFailedJobs(deps.fetchFn, {
    token: params.token,
    repo: params.repository,
    runId: params.runId,
    expectedAttempt: params.expectedAttempt,
    dryRun: false,
  });

  return {
    mode: 'live',
    decision: rerun.requested ? 'retry' : 'blocked',
    reason: rerun.reason,
    retryCount: policyDecision.retryCount,
    modelVersion: model.model_version,
    retryRequested: rerun.requested,
    score: minScore,
    delaySeconds,
    jobs: jobSummaries,
    rerun,
  };
}
