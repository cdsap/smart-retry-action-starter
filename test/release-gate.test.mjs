import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReleaseGates } from '../dist/release-gate.js';

const passingEvidence = {
  observedPrecision: 0.99,
  knownPermanentFalsePositives: 0,
  reviewedPredictedPositives: 120,
  artifactBytes: 42_000,
  p95InferenceMs: 3.2,
  shadowEventDeliveryVerified: true,
  explicitOwnerApproval: true,
};

test('defers auto mode when shadow evidence is unmeasured', () => {
  const result = evaluateReleaseGates({
    observedPrecision: 0,
    knownPermanentFalsePositives: 0,
    reviewedPredictedPositives: 0,
    artifactBytes: 0,
    p95InferenceMs: 0,
    shadowEventDeliveryVerified: false,
    explicitOwnerApproval: false,
  });
  assert.equal(result.decision, 'defer_retain_dry_run');
  assert.equal(result.autoModeEnabled, false);
  assert.ok(result.failedGates.includes('precision_gte_0_98'));
  assert.ok(result.failedGates.includes('reviewed_predicted_positives_gte_100'));
  assert.ok(result.failedGates.includes('explicit_owner_approval'));
});

test('defers auto mode if any single release gate fails', () => {
  const cases = [
    { ...passingEvidence, observedPrecision: 0.97 },
    { ...passingEvidence, knownPermanentFalsePositives: 1 },
    { ...passingEvidence, reviewedPredictedPositives: 99 },
    { ...passingEvidence, artifactBytes: 250_001 },
    { ...passingEvidence, p95InferenceMs: 10 },
    { ...passingEvidence, shadowEventDeliveryVerified: false },
    { ...passingEvidence, explicitOwnerApproval: false },
  ];
  for (const evidence of cases) {
    const result = evaluateReleaseGates(evidence);
    assert.equal(result.decision, 'defer_retain_dry_run');
    assert.equal(result.autoModeEnabled, false);
    assert.equal(result.failedGates.length, 1);
  }
});

test('reports readiness only when all gates pass without enabling live retries', () => {
  const result = evaluateReleaseGates(passingEvidence);
  assert.equal(result.decision, 'approved_for_auto_review');
  assert.equal(result.autoModeEnabled, false);
  assert.deepEqual(result.failedGates, []);
  assert.equal(result.passedGates.length, 7);
});
