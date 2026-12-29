export interface ResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text?(): Promise<string>;
  headers?: { get(name: string): string | null };
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<ResponseLike>;

export interface WorkflowRunState {
  id: number;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  name?: string;
  workflow_id?: number;
  html_url?: string;
}

export interface WorkflowJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  run_attempt?: number;
}

export interface ListJobsOptions {
  maxPages?: number;
  perPage?: number;
}

export interface RerunRequestParams {
  token: string;
  repo: string;
  runId: number;
  expectedAttempt: number;
  dryRun: boolean;
}

export interface RerunResult {
  requested: boolean;
  reconciled?: boolean;
  reason: string;
  observedAttempt?: number;
  observedStatus?: string;
  observedConclusion?: string | null;
}

const API_BASE = 'https://api.github.com';
const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const DEFAULT_MAX_PAGES = 20;
const MAX_ALLOWED_PAGES = 100;
const DEFAULT_PER_PAGE = 100;

function assertValidRepo(repo: string): void {
  if (typeof repo !== 'string' || !REPO_PATTERN.test(repo) || repo.includes('..')) {
    throw new Error('Invalid repository identifier');
  }
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid ${label}`);
  }
}

function assertToken(token: string): void {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error('Missing GitHub token');
  }
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'smart-retry-action/0.1.0',
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWorkflowRun(payload: unknown): WorkflowRunState {
  if (!isRecord(payload)) {
    throw new Error('Invalid workflow run payload');
  }
  const { id, run_attempt, status, conclusion, name, workflow_id, html_url } = payload;
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    typeof run_attempt !== 'number' ||
    !Number.isSafeInteger(run_attempt) ||
    run_attempt < 1 ||
    typeof status !== 'string' ||
    (conclusion !== null && conclusion !== undefined && typeof conclusion !== 'string')
  ) {
    throw new Error('Invalid workflow run fields');
  }
  const run: WorkflowRunState = {
    id,
    run_attempt,
    status,
    conclusion: conclusion ?? null,
  };
  if (typeof name === 'string') run.name = name;
  if (typeof workflow_id === 'number') run.workflow_id = workflow_id;
  if (typeof html_url === 'string') run.html_url = html_url;
  return run;
}

function parseWorkflowJob(item: unknown): WorkflowJob {
  if (!isRecord(item)) {
    throw new Error('Invalid workflow job payload');
  }
  const { id, name, status, conclusion, run_attempt } = item;
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    typeof name !== 'string' ||
    typeof status !== 'string' ||
    (conclusion !== null && conclusion !== undefined && typeof conclusion !== 'string')
  ) {
    throw new Error('Invalid workflow job fields');
  }
  const job: WorkflowJob = {
    id,
    name,
    status,
    conclusion: conclusion ?? null,
  };
  if (typeof run_attempt === 'number' && Number.isSafeInteger(run_attempt)) {
    job.run_attempt = run_attempt;
  }
  return job;
}

export async function getWorkflowRun(
  fetchFn: FetchLike,
  token: string,
  repo: string,
  runId: number
): Promise<WorkflowRunState> {
  assertToken(token);
  assertValidRepo(repo);
  assertPositiveInt(runId, 'runId');

  const url = `${API_BASE}/repos/${repo}/actions/runs/${runId}`;
  const res = await fetchFn(url, {
    method: 'GET',
    headers: githubHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`GitHub API error fetching workflow run: HTTP ${res.status}`);
  }
  const payload = await res.json();
  return parseWorkflowRun(payload);
}

export async function listAttemptJobs(
  fetchFn: FetchLike,
  token: string,
  repo: string,
  runId: number,
  attempt: number,
  options: ListJobsOptions = {}
): Promise<WorkflowJob[]> {
  assertToken(token);
  assertValidRepo(repo);
  assertPositiveInt(runId, 'runId');
  assertPositiveInt(attempt, 'attempt');

  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  const perPage = options.perPage ?? DEFAULT_PER_PAGE;
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > MAX_ALLOWED_PAGES) {
    throw new Error('Invalid maxPages');
  }
  if (!Number.isSafeInteger(perPage) || perPage < 1 || perPage > DEFAULT_PER_PAGE) {
    throw new Error('Invalid perPage');
  }

  const allJobs: WorkflowJob[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const url = `${API_BASE}/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=${perPage}&page=${page}`;
    const res = await fetchFn(url, {
      method: 'GET',
      headers: githubHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`GitHub API error listing attempt jobs: HTTP ${res.status}`);
    }
    const payload = await res.json();
    if (!isRecord(payload) || !Array.isArray(payload.jobs)) {
      throw new Error('Invalid attempt jobs payload');
    }
    for (const item of payload.jobs) {
      allJobs.push(parseWorkflowJob(item));
    }
    if (payload.jobs.length < perPage) {
      return allJobs;
    }
    if (typeof payload.total_count === 'number' && allJobs.length >= payload.total_count) {
      return allJobs;
    }
  }
  throw new Error('Pagination limit exceeded while listing attempt jobs');
}

export async function requestRerunFailedJobs(
  fetchFn: FetchLike,
  params: RerunRequestParams
): Promise<RerunResult> {
  if (params.dryRun) {
    return { requested: false, reason: 'dry_run' };
  }

  let preflight: WorkflowRunState;
  try {
    assertPositiveInt(params.expectedAttempt, 'expectedAttempt');
    preflight = await getWorkflowRun(fetchFn, params.token, params.repo, params.runId);
  } catch {
    return { requested: false, reason: 'preflight_fetch_failed' };
  }

  if (
    preflight.run_attempt !== params.expectedAttempt ||
    preflight.status !== 'completed' ||
    preflight.conclusion !== 'failure'
  ) {
    return {
      requested: false,
      reason: 'stale_or_ineligible_run',
      observedAttempt: preflight.run_attempt,
      observedStatus: preflight.status,
      observedConclusion: preflight.conclusion,
    };
  }

  const postUrl = `${API_BASE}/repos/${params.repo}/actions/runs/${params.runId}/rerun-failed-jobs`;
  let ambiguous = false;
  let postRes: ResponseLike | null = null;
  try {
    postRes = await fetchFn(postUrl, {
      method: 'POST',
      headers: githubHeaders(params.token),
    });
  } catch {
    ambiguous = true;
  }

  if (!ambiguous && postRes !== null) {
    if (postRes.ok) {
      return {
        requested: true,
        reason: 'rerun_requested',
        observedAttempt: preflight.run_attempt,
        observedStatus: preflight.status,
        observedConclusion: preflight.conclusion,
      };
    }
    if (postRes.status >= 500 || postRes.status === 408 || postRes.status === 429) {
      ambiguous = true;
    } else {
      return {
        requested: false,
        reason: `rerun_rejected_http_${postRes.status}`,
        observedAttempt: preflight.run_attempt,
        observedStatus: preflight.status,
        observedConclusion: preflight.conclusion,
      };
    }
  }

  // Reconcile ambiguous POST failure by re-fetching workflow run state (never repeat POST).
  try {
    const reconciledRun = await getWorkflowRun(fetchFn, params.token, params.repo, params.runId);
    if (
      reconciledRun.run_attempt > params.expectedAttempt ||
      reconciledRun.status !== 'completed'
    ) {
      return {
        requested: true,
        reconciled: true,
        reason: 'reconciled_already_triggered',
        observedAttempt: reconciledRun.run_attempt,
        observedStatus: reconciledRun.status,
        observedConclusion: reconciledRun.conclusion,
      };
    }
    return {
      requested: false,
      reconciled: false,
      reason: 'ambiguous_post_failed_closed',
      observedAttempt: reconciledRun.run_attempt,
      observedStatus: reconciledRun.status,
      observedConclusion: reconciledRun.conclusion,
    };
  } catch {
    return {
      requested: false,
      reconciled: false,
      reason: 'reconciliation_fetch_failed',
    };
  }
}

export async function getJobLog(
  fetchFn: FetchLike,
  token: string,
  repo: string,
  jobId: number,
  maxChars = 500_000
): Promise<string> {
  assertToken(token);
  assertValidRepo(repo);
  assertPositiveInt(jobId, 'jobId');
  assertPositiveInt(maxChars, 'maxChars');

  const url = `${API_BASE}/repos/${repo}/actions/jobs/${jobId}/logs`;
  const res = await fetchFn(url, {
    method: 'GET',
    headers: githubHeaders(token),
    redirect: 'manual',
  });

  let logRes = res;
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers?.get('location');
    if (!location || !location.startsWith('https://')) {
      throw new Error('Invalid log redirect location');
    }
    // Strip Authorization header on redirect to signed blob storage URL.
    logRes = await fetchFn(location, {
      method: 'GET',
      headers: { 'User-Agent': 'smart-retry-action/0.1.0' },
    });
  }

  if (!logRes.ok || typeof logRes.text !== 'function') {
    throw new Error(`GitHub API job log fetch failed with HTTP ${logRes.status}`);
  }
  const body = await logRes.text();
  return body.length > maxChars ? body.slice(body.length - maxChars) : body;
}
