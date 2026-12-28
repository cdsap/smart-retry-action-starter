# Release Decision (S12)

## Decision
**DEFER auto mode — retain dry-run (`dry-run: true`) only.**

Live automatic retries are **not** enabled.

## Evaluation gate review
Per [docs/SPEC.md](SPEC.md) and enforced by `src/release-gate.ts`:

| Gate | Target | Current Status | Result |
| --- | --- | --- | --- |
| Observed precision (held-out / shadow) | `>= 98%` | `100%` (`6/6`) offline held-out test (`v0.1.0`, incl. unseen repo); live shadow pending | Fail (shadow pending) |
| Known permanent false positives | `0` | `0` (`0/73`) offline held-out test; live shadow pending | Fail (shadow pending) |
| Independently reviewed predicted positives | `>= 100` | `6` offline test (`0` live shadow) | Fail |
| Exported model artifact size | `<= 250 KB` | `70,901 bytes` (`models/model-v0.1.0.json`) | Pass |
| p95 TypeScript inference latency | `< 10 ms` | `0.26 ms` across 83 held-out samples (`max 0.80 ms`, parity `4.44e-16`) | Pass |
| `workflow_run` event delivery after rerun | Verified | Pending live shadow run | Fail |
| Explicit owner approval | Required | Not granted | Fail |

## Remaining governance items
- Run shadow deployment (S11) in dry-run mode on allowlisted repositories (`cdsap/ProjectGenerator`, `ZacSweers/metro`, `autonomousapps/dependency-analysis-gradle-plugin`) and collect `>= 100` independently reviewed predicted positives (see [METRO_AND_TRAINING_FINDINGS.md](METRO_AND_TRAINING_FINDINGS.md)).
- Re-evaluate all gates via `evaluateReleaseGates` and record explicit owner approval before any live retry change.
- Repository license remains an owner decision.
