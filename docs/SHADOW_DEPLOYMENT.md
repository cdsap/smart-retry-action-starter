# ProjectGenerator Shadow Deployment (S11)

Shadow deployment runs strictly in **dry-run mode** (`dry-run: true`). Live automatic retries are disabled.

## Trusted controller invariants
- Trigger only on `workflow_run` (`types: [completed]`) for allowlisted workflows in `cdsap/ProjectGenerator`.
- Exclude the controller workflow itself (`smart-retry-shadow`) to prevent recursive triggers.
- Never check out untrusted triggering code or execute log contents in the privileged controller.
- Use minimal read-only permissions during shadow mode (`actions: read`, `contents: read`).
- Pin action references to full commit SHAs.
- Serialize concurrency per `workflow_run.id` (`group: smart-retry-${{ github.event.workflow_run.id }}`).

## Real 429 replay
Replay reviewed, redacted historical failure excerpts (kept outside git), including ProjectGenerator run `52353871451` job `161929422281`, through `evaluateShadowRun` and `summarizeShadowReplay` (`src/shadow-replay.ts`):
- Verify `requestRetry` is always `false` and `liveRetriesEnabled` is always `false`.
- Confirm correlated dependency HTTP 429 failures score above threshold without false positives on permanent failures.
- Record all abstentions and blocked runs.

## Reporting false positives and event delivery
During shadow observation on `cdsap/ProjectGenerator`:
1. Track every predicted-positive (`eligible: true`) run against manual review to count permanent false positives (`falsePositiveCount`, `falsePositiveRunIds`).
2. Verify `workflow_run` event delivery after manual reruns (`eventDeliveredCount`, `missingEventDeliveryRunIds`) before considering any future non-dry-run mode.
3. Retain dry-run mode until all S12 release gates are met and explicitly approved.
