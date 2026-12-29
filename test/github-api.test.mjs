import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getJobLog,
  getWorkflowRun,
  listAttemptJobs,
  requestRerunFailedJobs,
} from '../dist/github-api.js';

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

test('getWorkflowRun fetches and validates run state without leaking token on error', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, {
      id: 52353871451,
      run_attempt: 1,
      status: 'completed',
      conclusion: 'failure',
      name: 'CI',
      workflow_id: 99,
      html_url: 'https://github.com/org/repo/actions/runs/52353871451',
    });
  };

  const run = await getWorkflowRun(fetchFn, 'secret-token-123', 'org/repo', 52353871451);
  assert.equal(run.id, 52353871451);
  assert.equal(run.run_attempt, 1);
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'failure');
  assert.equal(run.name, 'CI');
  assert.equal(run.workflow_id, 99);
  assert.equal(run.html_url, 'https://github.com/org/repo/actions/runs/52353871451');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/org/repo/actions/runs/52353871451');
  assert.equal(calls[0].init.method, 'GET');

  // Minimal valid payload (no optional fields, undefined conclusion)
  const minimal = await getWorkflowRun(
    async () => jsonResponse(200, { id: 1, run_attempt: 2, status: 'in_progress' }),
    'tok',
    'org/repo',
    1
  );
  assert.equal(minimal.conclusion, null);

  // HTTP error must not leak token
  await assert.rejects(
    () => getWorkflowRun(async () => jsonResponse(403, {}), 'super-secret-tok', 'org/repo', 1),
    (err) => {
      assert.match(err.message, /HTTP 403/);
      assert.ok(!err.message.includes('super-secret-tok'));
      return true;
    }
  );

  // Input validation and invalid payloads
  await assert.rejects(() => getWorkflowRun(fetchFn, '   ', 'org/repo', 1), /Missing GitHub token/);
  await assert.rejects(() => getWorkflowRun(fetchFn, 'tok', '../evil/repo', 1), /Invalid repository/);
  await assert.rejects(() => getWorkflowRun(fetchFn, 'tok', 'org/..', 1), /Invalid repository/);
  await assert.rejects(() => getWorkflowRun(fetchFn, 'tok', 'org/repo', 0), /Invalid runId/);
  await assert.rejects(
    () => getWorkflowRun(async () => jsonResponse(200, null), 'tok', 'org/repo', 1),
    /Invalid workflow run payload/
  );
  await assert.rejects(
    () => getWorkflowRun(async () => jsonResponse(200, { id: 'bad' }), 'tok', 'org/repo', 1),
    /Invalid workflow run fields/
  );
});

test('listAttemptJobs paginates attempt jobs and enforces pagination limit guard', async () => {
  // Multi-page ending with partial page
  const urls = [];
  const multiPageFetch = async (url) => {
    urls.push(url);
    if (url.includes('page=1')) {
      return jsonResponse(200, {
        total_count: 3,
        jobs: [
          { id: 101, name: 'build', status: 'completed', conclusion: 'failure', run_attempt: 1 },
          { id: 102, name: 'test', status: 'completed', conclusion: 'success', run_attempt: 1 },
        ],
      });
    }
    return jsonResponse(200, {
      total_count: 3,
      jobs: [{ id: 103, name: 'lint', status: 'completed' }],
    });
  };

  const jobs = await listAttemptJobs(multiPageFetch, 'tok', 'org/repo', 42, 1, {
    perPage: 2,
    maxPages: 5,
  });
  assert.equal(jobs.length, 3);
  assert.equal(jobs[0].id, 101);
  assert.equal(jobs[0].run_attempt, 1);
  assert.equal(jobs[2].conclusion, null);
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes('/runs/42/attempts/1/jobs?per_page=2&page=1'));
  assert.ok(urls[1].includes('/runs/42/attempts/1/jobs?per_page=2&page=2'));

  // Exact multiple of perPage stops cleanly via total_count
  let exactCalls = 0;
  const exactFetch = async () => {
    exactCalls += 1;
    return jsonResponse(200, {
      total_count: 2,
      jobs: [
        { id: 1, name: 'j1', status: 'completed', conclusion: 'failure' },
        { id: 2, name: 'j2', status: 'completed', conclusion: 'failure' },
      ],
    });
  };
  const exactJobs = await listAttemptJobs(exactFetch, 'tok', 'org/repo', 42, 1, {
    perPage: 2,
    maxPages: 1,
  });
  assert.equal(exactJobs.length, 2);
  assert.equal(exactCalls, 1);

  // Pagination limit exceeded fails closed
  const infiniteFetch = async () =>
    jsonResponse(200, {
      total_count: 999,
      jobs: [
        { id: 1, name: 'j1', status: 'completed', conclusion: 'failure' },
        { id: 2, name: 'j2', status: 'completed', conclusion: 'failure' },
      ],
    });
  await assert.rejects(
    () => listAttemptJobs(infiniteFetch, 'tok', 'org/repo', 42, 1, { perPage: 2, maxPages: 2 }),
    /Pagination limit exceeded/
  );

  // Validation and API/payload errors
  await assert.rejects(
    () => listAttemptJobs(exactFetch, 'tok', 'org/repo', 42, 1, { maxPages: 0 }),
    /Invalid maxPages/
  );
  await assert.rejects(
    () => listAttemptJobs(exactFetch, 'tok', 'org/repo', 42, 1, { perPage: 101 }),
    /Invalid perPage/
  );
  await assert.rejects(
    () => listAttemptJobs(async () => jsonResponse(500, {}), 'tok', 'org/repo', 42, 1),
    /HTTP 500/
  );
  await assert.rejects(
    () => listAttemptJobs(async () => jsonResponse(200, { jobs: 'not-array' }), 'tok', 'org/repo', 42, 1),
    /Invalid attempt jobs payload/
  );
  await assert.rejects(
    () => listAttemptJobs(async () => jsonResponse(200, { jobs: [null] }), 'tok', 'org/repo', 42, 1),
    /Invalid workflow job payload/
  );
  await assert.rejects(
    () => listAttemptJobs(async () => jsonResponse(200, { jobs: [{ id: 0 }] }), 'tok', 'org/repo', 42, 1),
    /Invalid workflow job fields/
  );
});

test('requestRerunFailedJobs NEVER sends POST or any HTTP call when dryRun is true', async () => {
  let called = 0;
  const fetchFn = async () => {
    called += 1;
    throw new Error('should never be called');
  };

  const res = await requestRerunFailedJobs(fetchFn, {
    token: 'tok',
    repo: 'org/repo',
    runId: 100,
    expectedAttempt: 1,
    dryRun: true,
  });
  assert.deepEqual(res, { requested: false, reason: 'dry_run' });
  assert.equal(called, 0);
});

test('requestRerunFailedJobs aborts on stale attempt or ineligible run before POST', async () => {
  const methods = [];
  const staleFetch = async (_url, init) => {
    methods.push(init.method);
    return jsonResponse(200, {
      id: 100,
      run_attempt: 2,
      status: 'completed',
      conclusion: 'failure',
    });
  };

  const staleRes = await requestRerunFailedJobs(staleFetch, {
    token: 'tok',
    repo: 'org/repo',
    runId: 100,
    expectedAttempt: 1,
    dryRun: false,
  });
  assert.equal(staleRes.requested, false);
  assert.equal(staleRes.reason, 'stale_or_ineligible_run');
  assert.equal(staleRes.observedAttempt, 2);
  assert.deepEqual(methods, ['GET']);

  // Non-failure conclusion also aborts before POST
  const nonFailure = await requestRerunFailedJobs(
    async () => jsonResponse(200, { id: 100, run_attempt: 1, status: 'completed', conclusion: 'cancelled' }),
    { token: 'tok', repo: 'org/repo', runId: 100, expectedAttempt: 1, dryRun: false }
  );
  assert.equal(nonFailure.requested, false);
  assert.equal(nonFailure.reason, 'stale_or_ineligible_run');
  assert.equal(nonFailure.observedConclusion, 'cancelled');

  // Preflight API error fails closed
  const preflightErr = await requestRerunFailedJobs(
    async () => jsonResponse(503, {}),
    { token: 'tok', repo: 'org/repo', runId: 100, expectedAttempt: 1, dryRun: false }
  );
  assert.deepEqual(preflightErr, { requested: false, reason: 'preflight_fetch_failed' });
});

test('requestRerunFailedJobs succeeds on 201 and fails closed on definite 4xx without repeating POST', async () => {
  let postCount = 0;
  const okFetch = async (url, init) => {
    if (init.method === 'GET') {
      return jsonResponse(200, { id: 100, run_attempt: 1, status: 'completed', conclusion: 'failure' });
    }
    postCount += 1;
    assert.ok(url.endsWith('/runs/100/rerun-failed-jobs'));
    return jsonResponse(201, {});
  };
  const okRes = await requestRerunFailedJobs(okFetch, {
    token: 'tok',
    repo: 'org/repo',
    runId: 100,
    expectedAttempt: 1,
    dryRun: false,
  });
  assert.equal(okRes.requested, true);
  assert.equal(okRes.reason, 'rerun_requested');
  assert.equal(postCount, 1);

  // Definite 403 rejection does not repeat POST
  let rejectedCalls = [];
  const rejectFetch = async (_url, init) => {
    rejectedCalls.push(init.method);
    if (init.method === 'GET') {
      return jsonResponse(200, { id: 100, run_attempt: 1, status: 'completed', conclusion: 'failure' });
    }
    return jsonResponse(403, { message: 'Resource not accessible' });
  };
  const rejRes = await requestRerunFailedJobs(rejectFetch, {
    token: 'tok',
    repo: 'org/repo',
    runId: 100,
    expectedAttempt: 1,
    dryRun: false,
  });
  assert.equal(rejRes.requested, false);
  assert.equal(rejRes.reason, 'rerun_rejected_http_403');
  assert.deepEqual(rejectedCalls, ['GET', 'POST']);
});

test('requestRerunFailedJobs reconciles ambiguous POST failures without repeating POST', async () => {
  // Case 1: Network timeout on POST, reconciliation shows run_attempt incremented -> already triggered
  const seq1 = [];
  let getIdx1 = 0;
  const fetchReconciledAttempt = async (_url, init) => {
    seq1.push(init.method);
    if (init.method === 'POST') {
      throw new Error('socket hang up');
    }
    getIdx1 += 1;
    if (getIdx1 === 1) {
      return jsonResponse(200, { id: 100, run_attempt: 1, status: 'completed', conclusion: 'failure' });
    }
    return jsonResponse(200, { id: 100, run_attempt: 2, status: 'queued', conclusion: null });
  };
  const r1 = await requestRerunFailedJobs(fetchReconciledAttempt, {
    token: 'tok',
    repo: 'org/repo',
    runId: 100,
    expectedAttempt: 1,
    dryRun: false,
  });
  assert.equal(r1.requested, true);
  assert.equal(r1.reconciled, true);
  assert.equal(r1.reason, 'reconciled_already_triggered');
  assert.equal(r1.observedAttempt, 2);
  assert.deepEqual(seq1, ['GET', 'POST', 'GET']);

  // Case 2: HTTP 502 on POST, reconciliation shows run still completed at attempt 1 -> fails closed
  const seq2 = [];
  const fetchFailedClosed = async (_url, init) => {
    seq2.push(init.method);
    if (init.method === 'POST') {
      return jsonResponse(502, {});
    }
    return jsonResponse(200, { id: 100, run_attempt: 1, status: 'completed', conclusion: 'failure' });
  };
  const r2 = await requestRerunFailedJobs(fetchFailedClosed, {
    token: 'tok',
    repo: 'org/repo',
    runId: 100,
    expectedAttempt: 1,
    dryRun: false,
  });
  assert.equal(r2.requested, false);
  assert.equal(r2.reconciled, false);
  assert.equal(r2.reason, 'ambiguous_post_failed_closed');
  assert.deepEqual(seq2, ['GET', 'POST', 'GET']);

  // Case 3: HTTP 500 on POST and reconciliation GET also fails -> fails closed without repeating POST
  const seq3 = [];
  let getIdx3 = 0;
  const fetchReconcileFail = async (_url, init) => {
    seq3.push(init.method);
    if (init.method === 'POST') {
      return jsonResponse(500, {});
    }
    getIdx3 += 1;
    if (getIdx3 === 1) {
      return jsonResponse(200, { id: 100, run_attempt: 1, status: 'completed', conclusion: 'failure' });
    }
    throw new Error('network down');
  };
  const r3 = await requestRerunFailedJobs(fetchReconcileFail, {
    token: 'tok',
    repo: 'org/repo',
    runId: 100,
    expectedAttempt: 1,
    dryRun: false,
  });
  assert.deepEqual(r3, {
    requested: false,
    reconciled: false,
    reason: 'reconciliation_fetch_failed',
  });
  assert.deepEqual(seq3, ['GET', 'POST', 'GET']);
});

test('getJobLog handles 200 direct, 302 redirect stripping auth, truncation, and errors', async () => {
  const seenHeaders = [];
  const redirectFetch = async (url, init) => {
    seenHeaders.push({ url, headers: init?.headers });
    if (url.startsWith('https://api.github.com/')) {
      return {
        ok: false,
        status: 302,
        json: async () => ({}),
        headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://blobs.example.com/job.log' : null) },
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '0123456789ABCDEF',
    };
  };

  const log = await getJobLog(redirectFetch, 'ghp_secret', 'cdsap/ProjectGenerator', 42, 6);
  assert.equal(log, 'ABCDEF');
  assert.equal(seenHeaders.length, 2);
  assert.ok(seenHeaders[0].headers.Authorization.includes('ghp_secret'));
  assert.equal(seenHeaders[1].headers.Authorization, undefined);

  const directFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => 'hello log',
  });
  assert.equal(await getJobLog(directFetch, 'ghp_secret', 'cdsap/ProjectGenerator', 42), 'hello log');

  const badRedirect = async () => ({
    ok: false,
    status: 302,
    json: async () => ({}),
    headers: { get: () => 'http://insecure.example.com/log' },
  });
  await assert.rejects(() => getJobLog(badRedirect, 'ghp_secret', 'cdsap/ProjectGenerator', 42), /Invalid log redirect/);

  const httpErr = async () => ({
    ok: false,
    status: 404,
    json: async () => ({}),
  });
  await assert.rejects(() => getJobLog(httpErr, 'ghp_secret', 'cdsap/ProjectGenerator', 42), /HTTP 404/);
});
