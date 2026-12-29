# CI Failure Findings & Multi-Repository Model Training (`v0.1.0`)

## 1. Repository Scan Summary (53 Repositories)
We scanned failed GitHub Actions runs—including prior failed attempts of manually rerun workflows (`run_attempt > 1`)—across the 3 initial Gradle repositories (`cdsap/ProjectGenerator`, `ZacSweers/metro`, `autonomousapps/dependency-analysis-gradle-plugin`) plus the **top 50 starred active Gradle/Kotlin repositories** on GitHub (discovered via star ranking with active failed Actions runs). All raw logs and redacted dataset JSONL files were kept outside git per [dataset/README.md](../dataset/README.md).

| Source | Failed Jobs Scanned (Logs Available) | Correlated Dependency HTTP 429 Jobs (Distinct Fingerprints) | Repositories with Correlated 429s |
| --- | --- | --- | --- |
| `cdsap/ProjectGenerator` | 275 (207) | 74 (8) | 1 |
| `ZacSweers/metro` | 1,122 (1,120) | 35 (28) | 1 |
| `autonomousapps/dependency-analysis-gradle-plugin` | 158 (77) | 5 (5) | 1 |
| Top 50 popular Gradle/Kotlin repositories | 718 (639) | 27 (26) | 11 |
| **Total (53 repositories)** | **2,273 (2,043)** | **141 (67)** | **14** |

### Repositories Contributing Distinct Correlated HTTP 429 Excerpts (14 Repos)
`ZacSweers/metro` (28), `cdsap/ProjectGenerator` (8), `utkarshdalal/GameNative` (6), `autonomousapps/dependency-analysis-gradle-plugin` (5), `open-ani/animeko` (4), `coil-kt/coil` (3), `microg/GmsCore` (3), `lysine-dev/okhttp` (3), `maxrave-dev/SimpMusic` (2), `breezy-weather/breezy-weather` (1), `iamgio/quarkdown` (1), `mobile-dev-inc/Maestro` (1), `komi-store/komi-store` (1), `ankidroid/Anki-Android` (1).

### Observations
- Across all 14 positive repositories, correlated dependency HTTP 429s hit public Maven Central (`repo.maven.apache.org/maven2`) and Gradle Plugin Portal (`plugins.gradle.org/m2`), including standard `Received status code 429 from server: Too Many Requests`, Gradle/Ivy `[HTTP 429: ...]`, `Repository MavenRepo/Gradle Central Plugin Repository is disabled`, and Kotlin script `artifactResolutionException`.
- Non-dependency 429/5xx signals (e.g., GitHub Cache API 429, `git push gh-pages` 500, `XCTestDriver` 500, external AI API 503) were excluded from the `dependency_http_429` class.
- 3 excerpts containing secret-like patterns were automatically skipped during redaction checks.

## 2. Dataset & Chronological Run-Grouped Splits (Outside Git)
Prepared via `training/prepare_dataset.py` with strict ASCII normalization, secret-pattern verification, and chronological run-grouped splits (`train` / `validation` / `test` with disjoint runs and disjoint normalized excerpts):

| Split | Total | `retryable` (`dependency_http_429`) | `non_retryable` (permanent) | Unique Repositories |
| --- | --- | --- | --- | --- |
| `train` | 304 | 40 | 264 | 27 |
| `validation` | 101 | 13 | 88 | 24 |
| `test` | 103 | 14 | 89 | 15 |
| **Total** | **508** | **67** | **441** | **38+** |

Permanent `non_retryable` negatives (capped per repo for diversity across 38 repositories) cover `test_failure` (191), `compilation_error` (125), `gradle_task_failure` (101), and `lint_or_format` (24), excluding ambiguous/transient infra failures.

## 3. Training, Baseline Comparison & Held-Out Evaluation
Evaluated via `training/train.py` comparing `class_weight=None` vs `class_weight="balanced"` and the strict host/status regex baseline:

- **Selected model**: `class_weight="balanced"` at threshold **`0.80`** (`unweighted` achieved only `7.7%` validation recall at `>= 0.80` due to class imbalance).
- **Validation**: Precision `1.00`, Recall `1.00` (`TP=13, FP=0, TN=88, FN=0`).
- **Held-out Test (103 samples across 15 repositories)**:
  - **Logistic model**: Precision **`1.00`**, Recall **`0.9286`** (`TP=13, FP=0, TN=89, FN=1`; 95% Wilson precision CI `[0.7719, 1.0000]`).
  - **Strict host/status regex baseline**: Precision `1.00`, Recall `1.00` (`TP=14, FP=0, TN=89, FN=0`).
  - **Per-family false positives**: `0/4` `compilation_error`, `0/12` `gradle_task_failure`, `0/6` `lint_or_format`, `0/67` `test_failure`.

## 4. Exported Artifact, Parity & Latency (`models/model-v0.1.0.json`)
- **Artifact size**: `114,318 bytes` (~111.6 KB, target `<= 250 KB`) — **Pass**.
- **Vocabulary size**: `2,000` unigrams/bigrams (limit `<= 2,000`), deterministic metadata (`class_weight: "balanced"`, `feature_count: 2000`) — **Pass**.
- **Python vs TypeScript parity**: `max |py_score - ts_score| = 7.77e-16` across all 103 held-out test samples (target `<= 1e-8`) — **Pass**.
- **TypeScript inference latency**: `p50 = 0.19 ms`, `p95 = 0.32 ms`, `max = 1.06 ms` (target `p95 < 10 ms`) — **Pass**.
- **Release posture**: `dry-run: true` remains enforced; live automatic retries remain deferred pending live shadow validation (`>= 100` independently reviewed predicted positives), verified `workflow_run` event delivery after rerun, and explicit owner approval.
