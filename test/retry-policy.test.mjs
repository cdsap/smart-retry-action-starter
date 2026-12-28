import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decide, backoffSeconds} from '../dist/retry-policy.js';
const base = {attempt:1, expectedAttempt:1, maxRetries:3, status:'completed', conclusion:'failure',
  sameRepository:true, allowedWorkflow:true, dryRun:true, threshold:0.9,
  jobs:[{score:0.98, correlated429:true, permanentOrUnknown:false}]};
test('dry run never requests retry and live mode sets eligible', () => {
  assert.equal(decide(base).eligible,true);
  assert.equal(decide(base).requestRetry,false);
  const live = decide({...base, dryRun: false});
  assert.equal(live.eligible, true);
  assert.equal(live.requestRetry, true);
  assert.equal(live.reason, 'eligible');
});
test('invalid configuration rejects', () => {
  assert.equal(decide({...base, attempt: 0}).reason, 'invalid configuration');
  assert.equal(decide({...base, maxRetries: 6}).reason, 'invalid configuration');
  assert.equal(decide({...base, threshold: 0.4}).reason, 'invalid configuration');
  assert.equal(decide({...base, sameRepository: false}).reason, 'unauthorized workflow');
  assert.equal(decide({...base, status: 'in_progress'}).reason, 'stale or ineligible run');
  assert.equal(decide({...base, jobs: [{score: 0.5, correlated429: true, permanentOrUnknown: false}]}).reason, 'failed job not eligible');
});
test('budget counts manual attempts', () => {
  assert.equal(decide({...base,attempt:4,expectedAttempt:4}).eligible,false);
  assert.equal(decide({...base,maxRetries:0}).eligible,false);
});
test('stale, mixed and unknown failures block', () => {
  assert.equal(decide({...base,expectedAttempt:2}).eligible,false);
  assert.equal(decide({...base,jobs:[...base.jobs,{score:1,correlated429:true,permanentOrUnknown:true}]}).eligible,false);
  assert.equal(decide({...base,jobs:[]}).eligible,false);
});
test('backoff is bounded and rejects invalid parameters', () => {
  assert.deepEqual([0,1,2,3].map(i=>backoffSeconds(i)),[60,120,240,300]);
  assert.throws(() => backoffSeconds(-1));
  assert.throws(() => backoffSeconds(6));
  assert.throws(() => backoffSeconds(0, -1));
  assert.throws(() => backoffSeconds(0, 60, 0.5));
  assert.throws(() => backoffSeconds(0, 60, 2, 1000));
});
