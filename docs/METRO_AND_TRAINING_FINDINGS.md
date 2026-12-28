# CI Failure Findings & Initial Model Training (`v0.1.0`)

## 1. Repository Scan Summary
We scanned recent failed GitHub Actions runs—including prior failed attempts of manually rerun workflows (`run_attempt > 1`)—across `cdsap/ProjectGenerator` and `ZacSweers/metro` for HTTP 429 and 5xx failures. All raw logs and redacted dataset JSONL files were kept outside git per [dataset/README.md](../dataset/README.md).

| Repository | Date Range (UTC) | Failed Jobs Scanned (Logs Available) | HTTP 429 Jobs (Distinct Fingerprints) | HTTP 5xx Jobs |
| --- | --- | --- | --- | --- |
| `cdsap/ProjectGenerator` | 2026-07-06 – 2026-12-28 | 275 (207) | 74 (8) | 0 |
| `ZacSweers/metro` | 2026-11-18 – 2026-12-28 | 1,122 (1,120) | 35 (28) | 1 (`git push gh-pages` 500, excluded) |
| **Total** | | **1,397 (1,327)** | **109 (36)** | **1** |

### Observations
- Every HTTP 429 failure across both repositories was a correlated Gradle dependency resolution failure against public Maven/Gradle repositories (`repo.maven.apache.org/maven2` or `plugins.gradle.org/m2`) returning `Received status code 429 from server: Too Many Requests`.
- The single HTTP 500 match (`ZacSweers/metro` run `45500268528` / job `138821540238`) was a `git push` rejection on `gh-pages` (`remote: Internal Server Error`), outside the initial public dependency HTTP 429 scope and therefore excluded from the `retryable` class.
- Scanning prior failed attempts of rerun workflows (`run_attempt > 1`) significantly increased positive yield because transient 429 failures are frequently manually rerun to `success`.

## 2. Dataset & Chronological Run-Grouped Splits (Outside Git)
Prepared via `training/prepare_dataset.py` with strict ASCII normalization, secret-pattern verification (`0` secrets found), and disjoint runs/excerpts across splits:

| Split | Total | `retryable` (`dependency_http_429`) | `non_retryable` (permanent) | Date Range (UTC) |
| --- | --- | --- | --- | --- |
| `train` | 228 | 16 | 212 | 2026-09-30 – 2026-12-26 |
| `validation` | 84 | 10 | 74 | 2026-11-25 – 2026-12-28 |
| `test` | 74 | 10 | 64 | 2026-12-03 – 2026-12-28 |
| **Total** | **386** | **36** | **350** | |

Permanent `non_retryable` failures were filtered to exclude ambiguous/transient infra signals (timeouts, connection resets, runner shutdowns, OOM, cancellations) and cover `test_failure` (291), `gradle_task_failure` (32), and `compilation_error` (27).

## 3. Training & Class-Weighting Comparison
Per [docs/SPEC.md](SPEC.md), `training/train.py` compares `class_weight=None` (unweighted) vs `class_weight="balanced"` on validation over thresholds `0.80–0.99`:

- **Unweighted (`class_weight=None`)**: Due to the ~13:1 class imbalance in `train`, positive validation probabilities fell in `0.502–0.588` (vs negative `0.014–0.079`), resulting in `0` predicted positives at thresholds `>= 0.80` (abstain).
- **Balanced (`class_weight="balanced"`)**: Selected at threshold **`0.85`**:
  - **Validation**: Precision `1.00`, Recall `1.00` (`TP=10, FP=0, TN=74, FN=0`; positive scores `0.886–0.926` vs negative `0.030–0.225`).
  - **Held-out Test**: Precision `1.00`, Recall `1.00` (`TP=10, FP=0, TN=64, FN=0`).

## 4. Exported Artifact, Parity & Latency (`models/model-v0.1.0.json`)
- **Artifact size**: `63,768 bytes` (~62.3 KB, target `<= 250 KB`) — **Pass**.
- **Vocabulary size**: `1,149` unigrams/bigrams (limit `<= 2,000`) — **Pass**.
- **Python vs TypeScript parity**: `max |py_score - ts_score| = 3.33e-16` across all 74 held-out test samples (target `<= 1e-8`) — **Pass**.
- **TypeScript inference latency**: `p50 = 0.14 ms`, `p95 = 0.24 ms`, `max = 0.73 ms` (target `p95 < 10 ms`) — **Pass**.
- **Release posture**: `dry-run: true` remains enforced; live automatic retries remain deferred pending live shadow validation (`>= 100` independently reviewed predicted positives), verified `workflow_run` event delivery after rerun, and explicit owner approval.
