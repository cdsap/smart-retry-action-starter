# Release Decision (S12)

## Decision
**DEFER auto mode — retain dry-run (`dry-run: true`) only.**

Live automatic retries are **not** enabled.

## Evaluation gate review
Per [docs/SPEC.md](SPEC.md) and enforced by `src/release-gate.ts`:

| Gate | Target | Current Status | Result |
| --- | --- | --- | --- |
| Observed precision (held-out / shadow) | `>= 98%` | `100%` (`13/13`, 95% CI `[77.2%, 100%]`) offline 53-repo held-out test (`v0.1.0`); live shadow pending | Fail (shadow pending) |
| Known permanent false positives | `0` | `0` (`0/89`) offline held-out test; live shadow pending | Fail (shadow pending) |
| Independently reviewed predicted positives | `>= 100` | `13` offline test (`0` live shadow) | Fail |
| Exported model artifact size | `<= 250 KB` | `114,318 bytes` (`models/model-v0.1.0.json`, 2,000 features) | Pass |
| p95 TypeScript inference latency | `< 10 ms` | `0.32 ms` across 103 held-out samples (`max 1.06 ms`, parity `7.77e-16`) | Pass |
| `workflow_run` event delivery after rerun | Verified | Pending live shadow run | Fail |
| Explicit owner approval | Required | Not granted | Fail |

## Remaining governance items
- Run shadow deployment (S11) in dry-run mode on allowlisted repositories (`cdsap/ProjectGenerator`, `ZacSweers/metro`, `autonomousapps/dependency-analysis-gradle-plugin`) and collect `>= 100` independently reviewed predicted positives (see [METRO_AND_TRAINING_FINDINGS.md](METRO_AND_TRAINING_FINDINGS.md)).
- Re-evaluate all gates via `evaluateReleaseGates` and record explicit owner approval before any live retry change.
- Repository license remains an owner decision.
