import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateShadowRun,
  summarizeShadowReplay,
  SHADOW_CONTROLLER_WORKFLOW,
} from '../dist/shadow-replay.js';

const model = {
  schema_version: 1,
  preprocessing_version: 1,
  model_version: 'shadow-fixture-v1',
  positive_class: 1,
  vocabulary: {
    http: 0,
    '429': 1,
    too: 2,
    many: 3,
    requests: 4,
    maven: 5,
    compile: 6,
    error: 7,
  },
  idf: [1, 1, 1, 1, 1, 1, 1, 1],
  weights: [2.5, 4.0, 2.0, 2.0, 2.0, 1.5, -4.0, -4.0],
  intercept: 0,
  threshold: 0.9,
  ngram_range: [1, 2],
  sublinear_tf: true,
  norm: 'l2',
};

const config = {
  allowedWorkflows: ['CI', 'Build'],
};

test('replays ProjectGenerator 429 failure in dry-run shadow mode without requesting retry', () => {
  const result = evaluateShadowRun(
    model,
    {
      repository: 'cdsap/ProjectGenerator',
      workflowName: 'CI',
      runId: 52353871451,
      attempt: 1,
      expectedAttempt: 1,
      status: 'completed',
      conclusion: 'failure',
      eventDelivered: true,
      jobs: [
        {
          jobId: 161929422281,
          excerpt: 'maven http 429 too many requests',
          correlated429: true,
          permanentOrUnknown: false,
          reviewedLabel: 'retryable',
        },
      ],
    },
    config
  );
  assert.equal(result.eligible, true);
  assert.equal(result.requestRetry, false);
  assert.equal(result.reason, 'dry run');
  assert.equal(result.falsePositive, false);
  assert.equal(result.eventDelivered, true);
});

test('replays ZacSweers/metro 429 failure in dry-run shadow mode without requesting retry', () => {
  const result = evaluateShadowRun(
    model,
    {
      repository: 'ZacSweers/metro',
      workflowName: 'CI',
      runId: 50290707425,
      attempt: 1,
      expectedAttempt: 1,
      status: 'completed',
      conclusion: 'failure',
      eventDelivered: true,
      jobs: [
        {
          jobId: 155121062760,
          excerpt: 'maven http 429 too many requests',
          correlated429: true,
          permanentOrUnknown: false,
          reviewedLabel: 'retryable',
        },
      ],
    },
    config
  );
  assert.equal(result.eligible, true);
  assert.equal(result.requestRetry, false);
  assert.equal(result.reason, 'dry run');
  assert.equal(result.falsePositive, false);
  assert.equal(result.eventDelivered, true);
});

test('replays autonomousapps/dependency-analysis-gradle-plugin 429 failure in dry-run shadow mode', () => {
  const result = evaluateShadowRun(
    model,
    {
      repository: 'autonomousapps/dependency-analysis-gradle-plugin',
      workflowName: 'CI',
      runId: 50896482874,
      attempt: 1,
      expectedAttempt: 1,
      status: 'completed',
      conclusion: 'failure',
      eventDelivered: true,
      jobs: [
        {
          jobId: 157105698235,
          excerpt: 'maven http 429 too many requests',
          correlated429: true,
          permanentOrUnknown: false,
          reviewedLabel: 'retryable',
        },
      ],
    },
    config
  );
  assert.equal(result.eligible, true);
  assert.equal(result.requestRetry, false);
  assert.equal(result.reason, 'dry run');
  assert.equal(result.falsePositive, false);
  assert.equal(result.eventDelivered, true);
});

test('flags false positives and missing workflow_run event delivery in summary', () => {
  const fpRun = evaluateShadowRun(
    model,
    {
      repository: 'cdsap/ProjectGenerator',
      workflowName: 'CI',
      runId: 1001,
      attempt: 1,
      expectedAttempt: 1,
      status: 'completed',
      conclusion: 'failure',
      eventDelivered: false,
      jobs: [
        {
          jobId: 2001,
          excerpt: 'maven http 429 too many requests',
          correlated429: true,
          permanentOrUnknown: false,
          reviewedLabel: 'non_retryable',
        },
      ],
    },
    config
  );
  const abstainRun = evaluateShadowRun(
    model,
    {
      repository: 'cdsap/ProjectGenerator',
      workflowName: 'CI',
      runId: 1002,
      attempt: 1,
      expectedAttempt: 1,
      status: 'completed',
      conclusion: 'failure',
      eventDelivered: true,
      jobs: [
        {
          jobId: 2002,
          excerpt: 'unseen unknown failure tokens',
          correlated429: true,
          permanentOrUnknown: false,
          reviewedLabel: 'abstain',
        },
      ],
    },
    config
  );
  const summary = summarizeShadowReplay([fpRun, abstainRun]);
  assert.equal(summary.mode, 'shadow');
  assert.equal(summary.liveRetriesEnabled, false);
  assert.equal(summary.totalRuns, 2);
  assert.equal(summary.eligibleRuns, 1);
  assert.equal(summary.blockedRuns, 1);
  assert.equal(summary.falsePositiveCount, 1);
  assert.deepEqual(summary.falsePositiveRunIds, [1001]);
  assert.equal(summary.eventDeliveredCount, 1);
  assert.deepEqual(summary.missingEventDeliveryRunIds, [1001]);
});

test('blocks controller self-trigger and non-allowlisted repositories', () => {
  const selfTrigger = evaluateShadowRun(
    model,
    {
      repository: 'cdsap/ProjectGenerator',
      workflowName: SHADOW_CONTROLLER_WORKFLOW,
      runId: 1003,
      attempt: 1,
      expectedAttempt: 1,
      status: 'completed',
      conclusion: 'failure',
      eventDelivered: true,
      jobs: [
        {
          jobId: 2003,
          excerpt: 'maven http 429 too many requests',
          correlated429: true,
          permanentOrUnknown: false,
        },
      ],
    },
    { allowedWorkflows: ['CI', SHADOW_CONTROLLER_WORKFLOW] }
  );
  const otherRepo = evaluateShadowRun(
    model,
    {
      repository: 'other/Repo',
      workflowName: 'CI',
      runId: 1004,
      attempt: 1,
      expectedAttempt: 1,
      status: 'completed',
      conclusion: 'failure',
      eventDelivered: true,
      jobs: [
        {
          jobId: 2004,
          excerpt: 'maven http 429 too many requests',
          correlated429: true,
          permanentOrUnknown: false,
        },
      ],
    },
    config
  );
  assert.equal(selfTrigger.eligible, false);
  assert.equal(selfTrigger.reason, 'unauthorized workflow');
  assert.equal(otherRepo.eligible, false);
  assert.equal(otherRepo.reason, 'unauthorized workflow');
});

test('marks permanent failure excerpt as below_threshold and respects custom config overrides', () => {
  const result = evaluateShadowRun(
    model,
    {
      repository: 'custom/Repo',
      workflowName: 'CI',
      runId: 1005,
      attempt: 1,
      expectedAttempt: 1,
      status: 'completed',
      conclusion: 'failure',
      eventDelivered: true,
      jobs: [
        {
          jobId: 2005,
          excerpt: 'compile error',
          correlated429: false,
          permanentOrUnknown: true,
          reviewedLabel: 'non_retryable',
        },
      ],
    },
    {
      allowedRepositories: ['custom/Repo'],
      allowedWorkflows: ['CI'],
      maxRetries: 2,
      threshold: 0.85,
    }
  );
  assert.equal(result.eligible, false);
  assert.equal(result.jobs[0].decision, 'below_threshold');
  assert.equal(result.falsePositive, false);
});
