import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluateAndAct,
  extractCausalExcerpt,
  hasCorrelatedDependency429,
} from '../dist/controller.js';
import { run as runAction } from '../action/run.mjs';

const MODEL_PATH = new URL('../models/model-v0.1.0.json', import.meta.url).pathname;
const RUN_SCRIPT = new URL('../action/run.mjs', import.meta.url).pathname;
const model = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));

const MAVEN_429_LOG = [
  '2026-12-28T10:00:00.000Z \x1b[31m* What went wrong:\x1b[0m',
  "2026-12-28T10:00:00.001Z Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0.",
  "2026-12-28T10:00:00.002Z Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.",
  '2026-12-28T10:00:00.003Z Received status code 429 from server: Too Many Requests ✓',
].join('\n');

const COMPILE_ERR_LOG = [
  "2026-12-28T10:00:00.000Z Execution failed for task ':compiler-tests:test'.",
  '2026-12-28T10:00:00.001Z There were failing tests.',
  '2026-12-28T10:00:00.002Z AssertionError: expected true but was false',
].join('\n');

function makeMockFetch({ run, jobs, logs, postStatus = 201 }) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url });
    if (method === 'POST' && url.endsWith('/rerun-failed-jobs')) {
      return { ok: postStatus >= 200 && postStatus < 300, status: postStatus, json: async () => ({}) };
    }
    if (url.includes('/attempts/') && url.endsWith('/jobs?per_page=100&page=1')) {
      return { ok: true, status: 200, json: async () => ({ jobs }) };
    }
    if (url.includes('/actions/jobs/') && url.endsWith('/logs')) {
      const id = Number(url.match(/\/jobs\/(\d+)\/logs$/)?.[1]);
      if (logs[id] instanceof Error) throw logs[id];
      return { ok: true, status: 200, json: async () => ({}), text: async () => logs[id] };
    }
    if (url.includes('/actions/runs/')) {
      if (run instanceof Error) throw run;
      return { ok: true, status: 200, json: async () => run };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { fetchFn, calls };
}

test('extractCausalExcerpt and hasCorrelatedDependency429 handle 429, failure anchors, and tail fallback', () => {
  const ex429 = extractCausalExcerpt(MAVEN_429_LOG);
  assert.ok(ex429.includes('429'));
  assert.ok(!ex429.includes('✓'));
  assert.equal(hasCorrelatedDependency429(ex429), true);

  const exErr = extractCausalExcerpt(COMPILE_ERR_LOG);
  assert.ok(exErr.includes('AssertionError'));
  assert.equal(hasCorrelatedDependency429(exErr), false);

  const tail = extractCausalExcerpt('line1\nline2\nline3');
  assert.equal(tail, 'line1\nline2\nline3');
});

test('evaluateAndAct runs shadow dry-run without POST and live mode with backoff + rerun POST', async () => {
  const run = { id: 100, run_attempt: 1, status: 'completed', conclusion: 'failure', name: 'CI' };
  const jobs = [
    { id: 10, name: 'build', status: 'completed', conclusion: 'failure' },
    { id: 11, name: 'lint', status: 'completed', conclusion: 'success' },
  ];

  const shadowMock = makeMockFetch({ run, jobs, logs: { 10: MAVEN_429_LOG } });
  const shadowRes = await evaluateAndAct(
    { fetchFn: shadowMock.fetchFn },
    model,
    {
      token: 'ghp_test',
      repository: 'cdsap/ProjectGenerator',
      runId: 100,
      expectedAttempt: 1,
      allowedWorkflows: ['CI'],
      dryRun: true,
    }
  );
  assert.equal(shadowRes.mode, 'shadow');
  assert.equal(shadowRes.decision, 'candidate');
  assert.equal(shadowRes.retryRequested, false);
  assert.equal(shadowMock.calls.some((c) => c.method === 'POST'), false);

  const slept = [];
  const liveMock = makeMockFetch({ run, jobs, logs: { 10: MAVEN_429_LOG }, postStatus: 201 });
  const liveRes = await evaluateAndAct(
    { fetchFn: liveMock.fetchFn, sleep: async (ms) => { slept.push(ms); } },
    model,
    {
      token: 'ghp_test',
      repository: 'cdsap/ProjectGenerator',
      runId: 100,
      expectedAttempt: 1,
      allowedWorkflows: ['CI'],
      initialDelaySeconds: 15,
      dryRun: false,
    }
  );
  assert.equal(liveRes.mode, 'live');
  assert.equal(liveRes.decision, 'retry');
  assert.equal(liveRes.retryRequested, true);
  assert.equal(liveRes.delaySeconds, 15);
  assert.deepEqual(slept, [15000]);
  assert.equal(liveMock.calls.filter((c) => c.method === 'POST').length, 1);

  const rejectedMock = makeMockFetch({ run, jobs, logs: { 10: MAVEN_429_LOG }, postStatus: 403 });
  const rejectedRes = await evaluateAndAct(
    { fetchFn: rejectedMock.fetchFn, sleep: async () => {} },
    model,
    {
      token: 'ghp_test',
      repository: 'cdsap/ProjectGenerator',
      runId: 100,
      expectedAttempt: 1,
      allowedWorkflows: ['CI'],
      initialDelaySeconds: 0,
      dryRun: false,
    }
  );
  assert.equal(rejectedRes.decision, 'blocked');
  assert.equal(rejectedRes.retryRequested, false);
});

test('evaluateAndAct blocks on permanent failures, abstain, log errors, and API failures', async () => {
  const run = { id: 101, run_attempt: 1, status: 'completed', conclusion: 'failure', name: 'CI' };

  // Permanent failure
  const permMock = makeMockFetch({
    run,
    jobs: [{ id: 20, name: 'test', status: 'completed', conclusion: 'failure' }],
    logs: { 20: COMPILE_ERR_LOG },
  });
  const permRes = await evaluateAndAct({ fetchFn: permMock.fetchFn }, model, {
    token: 'ghp_test',
    repository: 'cdsap/ProjectGenerator',
    runId: 101,
    expectedAttempt: 1,
    allowedWorkflows: [],
    dryRun: false,
  });
  assert.equal(permRes.decision, 'below_threshold');
  assert.equal(permRes.retryRequested, false);

  // Unseen / abstain log
  const absMock = makeMockFetch({
    run,
    jobs: [{ id: 21, name: 'test', status: 'completed', conclusion: 'failure' }],
    logs: { 21: 'zzzz_unseen_1 zzzz_unseen_2' },
  });
  const absRes = await evaluateAndAct({ fetchFn: absMock.fetchFn }, model, {
    token: 'ghp_test',
    repository: 'cdsap/ProjectGenerator',
    runId: 101,
    expectedAttempt: 1,
    allowedWorkflows: ['CI'],
    dryRun: true,
  });
  assert.equal(absRes.decision, 'abstain');
  assert.equal(absRes.score, null);

  // Job log fetch error
  const logErrMock = makeMockFetch({
    run,
    jobs: [{ id: 22, name: 'test', status: 'completed', conclusion: 'failure' }],
    logs: { 22: new Error('network down') },
  });
  const logErrRes = await evaluateAndAct({ fetchFn: logErrMock.fetchFn }, model, {
    token: 'ghp_test',
    repository: 'cdsap/ProjectGenerator',
    runId: 101,
    expectedAttempt: 1,
    allowedWorkflows: ['CI'],
    dryRun: true,
  });
  assert.equal(logErrRes.decision, 'abstain');

  // Run fetch error
  const runErrMock = makeMockFetch({ run: new Error('api down'), jobs: [], logs: {} });
  const runErrRes = await evaluateAndAct({ fetchFn: runErrMock.fetchFn }, model, {
    token: 'ghp_test',
    repository: 'cdsap/ProjectGenerator',
    runId: 101,
    expectedAttempt: 1,
    allowedWorkflows: ['CI'],
    dryRun: true,
  });
  assert.equal(runErrRes.decision, 'blocked');
  assert.equal(runErrRes.reason, 'github api error');

  // Jobs list error
  const jobsErrFetch = async (url) => {
    if (url.includes('/attempts/')) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => run };
  };
  const jobsErrRes = await evaluateAndAct({ fetchFn: jobsErrFetch }, model, {
    token: 'ghp_test',
    repository: 'cdsap/ProjectGenerator',
    runId: 101,
    expectedAttempt: 1,
    allowedWorkflows: ['CI'],
    dryRun: true,
  });
  assert.equal(jobsErrRes.decision, 'blocked');
  assert.equal(jobsErrRes.reason, 'github api error');

  // Empty failed jobs list -> blocked
  const emptyMock = makeMockFetch({ run, jobs: [], logs: {} });
  const emptyRes = await evaluateAndAct({ fetchFn: emptyMock.fetchFn }, model, {
    token: 'ghp_test',
    repository: 'cdsap/ProjectGenerator',
    runId: 101,
    expectedAttempt: 1,
    allowedWorkflows: ['CI'],
    dryRun: true,
  });
  assert.equal(emptyRes.decision, 'blocked');
});

test('action/run.mjs supports controller mode, single-log mode, outputs, and fail-closed errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-run-'));
  const origEnv = { ...process.env };
  try {
    const summaryPath = path.join(dir, 'summary.md');
    const outputPath = path.join(dir, 'output.txt');

    // Controller mode (dry-run=false with 0s delay)
    const run = { id: 500, run_attempt: 1, status: 'completed', conclusion: 'failure', name: 'CI' };
    const jobs = [{ id: 51, name: 'build', status: 'completed', conclusion: 'failure' }];
    const mock = makeMockFetch({ run, jobs, logs: { 51: MAVEN_429_LOG }, postStatus: 201 });

    Object.assign(process.env, {
      GITHUB_TOKEN: 'ghp_test',
      GITHUB_REPOSITORY: 'cdsap/ProjectGenerator',
      HEAD_REPOSITORY: 'cdsap/ProjectGenerator',
      RUN_ID: '500',
      EXPECTED_ATTEMPT: '1',
      WORKFLOW_NAME: 'CI',
      ALLOWED_WORKFLOWS: 'CI, Build',
      MAX_RETRIES: '3',
      CONFIDENCE_THRESHOLD: '',
      INITIAL_DELAY_SECONDS: '0',
      BACKOFF_MULTIPLIER: '2',
      MAX_DELAY_SECONDS: '300',
      DRY_RUN: 'false',
      MODEL_PATH,
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_OUTPUT: outputPath,
    });
    delete process.env.LOG_PATH;

    const liveResult = await runAction(mock.fetchFn);
    assert.equal(liveResult.decision, 'retry');
    assert.equal(liveResult.retryRequested, true);
    assert.ok(fs.readFileSync(summaryPath, 'utf8').includes('Smart Retry Action (live)'));
    assert.ok(fs.readFileSync(outputPath, 'utf8').includes('retry-requested=true'));

    // Single-log mode via CLI subprocess
    const logPath = path.join(dir, '429.log');
    fs.writeFileSync(logPath, extractCausalExcerpt(MAVEN_429_LOG));
    const stdout = execFileSync(process.execPath, [RUN_SCRIPT], {
      encoding: 'utf8',
      env: { ...origEnv, LOG_PATH: logPath, MODEL_PATH },
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'candidate');
    assert.equal(parsed.retryRequested, false);

    // Invalid boolean / numeric / missing inputs fail closed
    process.env.DRY_RUN = 'maybe';
    await assert.rejects(() => runAction(mock.fetchFn), /Invalid boolean/);
    process.env.DRY_RUN = 'true';
    process.env.MAX_RETRIES = 'abc';
    await assert.rejects(() => runAction(mock.fetchFn), /Invalid numeric/);

    // Subprocess failure when neither RUN_ID nor LOG_PATH set
    let failedCode = 0;
    try {
      execFileSync(process.execPath, [RUN_SCRIPT], {
        encoding: 'utf8',
        env: { ...origEnv, MODEL_PATH },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      failedCode = err.status ?? 1;
    }
    assert.equal(failedCode, 1);
  } finally {
    for (const k of Object.keys(process.env)) {
      if (!(k in origEnv)) delete process.env[k];
    }
    Object.assign(process.env, origEnv);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
