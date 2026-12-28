# CI Failure Findings & Initial Model Training (`v0.1.0`)

## 1. Repository Scan Summary
We scanned recent failed GitHub Actions runs—including prior failed attempts of manually rerun workflows (`run_attempt > 1`)—across `cdsap/ProjectGenerator`, `ZacSweers/metro`, and `autonomousapps/dependency-analysis-gradle-plugin` for HTTP 429 and 5xx failures. All raw logs and redacted dataset JSONL files were kept outside git per [dataset/README.md](../dataset/README.md).

| Repository | Date Range (UTC) | Failed Jobs Scanned (Logs Available) | HTTP 429 Jobs (Distinct Fingerprints) | HTTP 5xx Jobs |
| --- | --- | --- | --- | --- |
| `cdsap/ProjectGenerator` | 2026-07-06 – 2026-12-28 | 275 (207) | 74 (8) | 0 |
| `ZacSweers/metro` | 2026-11-18 – 2026-12-28 | 1,122 (1,120) | 35 (28) | 1 (`git push gh-pages` 500, excluded) |
| `autonomousapps/dependency-analysis-gradle-plugin` | 2026-05-05 – 2026-12-23 | 158 (77) | 5 (5) | 0 |
| **Total** | | **1,555 (1,404)** | **114 (41)** | **1** |

### Observations
- Every HTTP 429 failure across all three repositories was a correlated Gradle dependency resolution failure against public Maven/Gradle repositories (`repo.maven.apache.org/maven2` or `plugins.gradle.org/m2`).
- `autonomousapps/dependency-analysis-gradle-plugin` surfaced two distinct Gradle HTTP 429 log phrasings:
  - Standard `Received status code 429 from server: Too Many Requests` (3 jobs, e.g. `kotlin-bom` and `dependency-analysis-gradle-plugin` POM resolution).
  - Ivy/plugin-resolution format `Failed to get resource: GET. [HTTP 429: https://repo.maven.apache.org/maven2/...]` (2 jobs, runs `49924048039` and `49914277843`).
- The single HTTP 500 match (`ZacSweers/metro` run `45500268528` / job `138821540238`) was a `git push` rejection on `gh-pages` (`remote: Internal Server Error`), outside the initial public dependency HTTP 429 scope and therefore excluded from the `retryable` class.
- Scanning prior failed attempts of rerun workflows (`run_attempt > 1`) significantly increased positive yield because transient 429 failures are frequently manually rerun to `success`.

## 2. Dataset & Chronological Run-Grouped Splits (Outside Git)
Prepared via `training/prepare_dataset.py` with strict ASCII normalization, secret-pattern verification (`0` secrets found), and disjoint runs/excerpts across splits:

| Split | Total | `retryable` (`dependency_http_429`) | `non_retryable` (permanent) | Repositories |
| --- | --- | --- | --- | --- |
| `train` | 263 | 21 | 242 | `ProjectGenerator` (37), `metro` (215), `dependency-analysis-gradle-plugin` (11 neg) |
| `validation` | 95 | 10 | 85 | `metro` (92), `ProjectGenerator` (3) |
| `test` | 83 | 10 | 73 | `metro` (75), `ProjectGenerator` (3), `dependency-analysis-gradle-plugin` (5 pos) |
| **Total** | **441** | **41** | **400** | |

Because all 5 `dependency-analysis-gradle-plugin` 429s occurred in late December 2026, chronological splitting held out **all 5 `dependency-analysis-gradle-plugin` positives** in `test` (0 in `train`), providing a true unseen-repository generalization check per [docs/SPEC.md](SPEC.md).

Permanent `non_retryable` failures were filtered to exclude ambiguous/transient infra signals (timeouts, connection resets, runner shutdowns, OOM, cancellations) and cover `test_failure` (334), `gradle_task_failure` (35), `compilation_error` (30), and `lint_or_format` (1).

## 3. Training & Class-Weighting Comparison
Per [docs/SPEC.md](SPEC.md), `training/train.py` compares `class_weight=None` (unweighted) vs `class_weight="balanced"` on validation over thresholds `0.80–0.99`:

- **Unweighted (`class_weight=None`)**: Due to the ~11.5:1 class imbalance in `train`, `0` validation samples reached `>= 0.80` (abstain).
- **Balanced (`class_weight="balanced"`)**: Selected at threshold **`0.85`**:
  - **Validation**: Precision `1.00`, Recall `1.00` (`TP=10, FP=0, TN=85, FN=0`).
  - **Held-out Test (including unseen-repo positives)**: Precision `1.00`, Recall `0.60` (`TP=6, FP=0, TN=73, FN=4`):
    - `5/5` (`100%` recall) on held-out `metro` + `ProjectGenerator` positives (scores `0.914–0.929`).
    - `1/5` on unseen `dependency-analysis-gradle-plugin` positives (`0.869` caught; two POM 429s scored `0.839` just below `0.85`; two unseen `[HTTP 429: ...]` phrasing jobs scored `0.710` and safely failed closed with `0` false positives).

## 4. Exported Artifact, Parity & Latency (`models/model-v0.1.0.json`)
- **Artifact size**: `70,901 bytes` (~69.2 KB, target `<= 250 KB`) — **Pass**.
- **Vocabulary size**: `1,269` unigrams/bigrams (limit `<= 2,000`) — **Pass**.
- **Python vs TypeScript parity**: `max |py_score - ts_score| = 4.44e-16` across all 83 held-out test samples (target `<= 1e-8`) — **Pass**.
- **TypeScript inference latency**: `p50 = 0.13 ms`, `p95 = 0.26 ms`, `max = 0.80 ms` (target `p95 < 10 ms`) — **Pass**.
- **Release posture**: `dry-run: true` remains enforced; live automatic retries remain deferred pending live shadow validation (`>= 100` independently reviewed predicted positives), verified `workflow_run` event delivery after rerun, and explicit owner approval.
