# Release Decision (S12)

## Decision
**DEFER auto mode — retain dry-run (`dry-run: true`) only.**

Live automatic retries are **not** enabled.

## Evaluation gate review
Per [docs/SPEC.md](SPEC.md) and enforced by `src/release-gate.ts`:

| Gate | Target | Current Status | Result |
| --- | --- | --- | --- |
| Observed precision (held-out / shadow) | `>= 98%` | Not yet measured on real reviewed data | Fail |
| Known permanent false positives | `0` | Not yet measured in live shadow | Fail |
| Independently reviewed predicted positives | `>= 100` | `0` (dataset collection pending) | Fail |
| Exported model artifact size | `<= 250 KB` | Enforced in exporter; no trained artifact yet | Fail |
| p95 TypeScript inference latency | `< 10 ms` | Not yet benchmarked on trained artifact | Fail |
| `workflow_run` event delivery after rerun | Verified | Pending live ProjectGenerator shadow run | Fail |
| Explicit owner approval | Required | Not granted | Fail |

## Remaining governance items
- Complete real reviewed dataset collection and training (S04–S06) without synthetic samples in holdout.
- Run ProjectGenerator shadow deployment (S11) in dry-run mode and collect >= 100 independently reviewed predicted positives.
- Re-evaluate all gates via `evaluateReleaseGates` and record explicit owner approval before any live retry change.
- Repository license remains an owner decision.
