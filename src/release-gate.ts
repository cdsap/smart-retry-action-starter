export interface ReleaseEvidence {
  observedPrecision: number;
  knownPermanentFalsePositives: number;
  reviewedPredictedPositives: number;
  artifactBytes: number;
  p95InferenceMs: number;
  shadowEventDeliveryVerified: boolean;
  explicitOwnerApproval: boolean;
}

export interface ReleaseGateEvaluation {
  decision: 'approved_for_auto_review' | 'defer_retain_dry_run';
  autoModeEnabled: false;
  passedGates: string[];
  failedGates: string[];
}

export const RELEASE_THRESHOLDS = {
  minObservedPrecision: 0.98,
  maxPermanentFalsePositives: 0,
  minReviewedPredictedPositives: 100,
  maxArtifactBytes: 250_000,
  maxP95InferenceMs: 10,
} as const;

export function evaluateReleaseGates(evidence: ReleaseEvidence): ReleaseGateEvaluation {
  const checks: readonly [string, boolean][] = [
    [
      'precision_gte_0_98',
      Number.isFinite(evidence.observedPrecision) &&
        evidence.observedPrecision >= RELEASE_THRESHOLDS.minObservedPrecision &&
        evidence.observedPrecision <= 1,
    ],
    [
      'zero_permanent_false_positives',
      Number.isSafeInteger(evidence.knownPermanentFalsePositives) &&
        evidence.knownPermanentFalsePositives === RELEASE_THRESHOLDS.maxPermanentFalsePositives,
    ],
    [
      'reviewed_predicted_positives_gte_100',
      Number.isSafeInteger(evidence.reviewedPredictedPositives) &&
        evidence.reviewedPredictedPositives >= RELEASE_THRESHOLDS.minReviewedPredictedPositives,
    ],
    [
      'artifact_lte_250kb',
      Number.isSafeInteger(evidence.artifactBytes) &&
        evidence.artifactBytes > 0 &&
        evidence.artifactBytes <= RELEASE_THRESHOLDS.maxArtifactBytes,
    ],
    [
      'p95_inference_lt_10ms',
      Number.isFinite(evidence.p95InferenceMs) &&
        evidence.p95InferenceMs > 0 &&
        evidence.p95InferenceMs < RELEASE_THRESHOLDS.maxP95InferenceMs,
    ],
    ['shadow_event_delivery_verified', evidence.shadowEventDeliveryVerified === true],
    ['explicit_owner_approval', evidence.explicitOwnerApproval === true],
  ];

  const passedGates = checks.filter(([, ok]) => ok).map(([name]) => name);
  const failedGates = checks.filter(([, ok]) => !ok).map(([name]) => name);

  return {
    decision: failedGates.length === 0 ? 'approved_for_auto_review' : 'defer_retain_dry_run',
    autoModeEnabled: false,
    passedGates,
    failedGates,
  };
}
