# Smart Retry Action

Automatically detects and retries failed CI jobs caused by transient public dependency **HTTP 429 (`Too Many Requests`)** errors (Maven Central, Gradle Plugin Portal, etc.) using a bundled TF-IDF + logistic regression model (`models/model-v0.1.0.json`)—zero runtime dependencies, no LLMs. Permanent failures (compile, test, lint) are never retried.

## Usage

### GitHub Action (auto-retry HTTP 429 failures)
Add `.github/workflows/smart-retry.yml` to your repository (uses the bundled `models/model-v0.1.0.json` and `dist/` out of the box—no build step needed):

```yaml
name: Smart Retry
on:
  workflow_run:
    workflows: [CI]
    types: [completed]

permissions:
  actions: write   # use `actions: read` if running with dry-run: 'true'
  contents: read

concurrency:
  group: smart-retry-${{ github.event.workflow_run.id }}
  cancel-in-progress: false

jobs:
  smart-retry:
    if: >-
      github.event.workflow_run.conclusion == 'failure' &&
      github.event.workflow_run.head_repository.full_name == github.repository
    runs-on: ubuntu-latest
    steps:
      - uses: cdsap/smart-retry-action-starter@<pinned-sha>
        with:
          run-id: ${{ github.event.workflow_run.id }}
          expected-attempt: ${{ github.event.workflow_run.run_attempt }}
          allowed-workflows: CI
          dry-run: 'false'   # omit or set 'true' for shadow / dry-run mode
```

Outputs: `decision` (`retry` | `candidate` | `below_threshold` | `abstain` | `blocked`), `reason`, `retry-count`, `model-version`, `retry-requested`, and `score`.

### CLI
```bash
npm install --ignore-scripts && npm run build
node cli/smart-retry.mjs classify path/to/failure.log --model models/model-v0.1.0.json --explain
```

`--explain` prints the top signed vocabulary contributions without exposing raw log secrets.

## Model (`models/model-v0.1.0.json`)

| Property | Value |
| --- | --- |
| Pipeline | ASCII TF-IDF (1–2 n-grams, 2,000 features, sublinear TF, L2) + balanced Logistic Regression (`C=1`) |
| Threshold | `0.80` |
| Dataset (kept outside git) | `508` deduplicated real failures (`67` dependency HTTP 429s across 14 repos, `441` permanent failures across 38 repos) from 2,273 scanned jobs across 53 Gradle/Kotlin repositories |
| Splits (chronological, run-grouped) | `train` 304 (`40`/`264`), `validation` 101 (`13`/`88`), `test` 103 (`14`/`89`) |
| Validation / Held-out Test | Val: `100%` precision, `100%` recall (`13/13`, `0/88` FP) · Test: `100%` precision, `92.9%` recall (`13/14`, `0/89` FP) |
| Artifact / Latency / Parity | `114 KB` (`<= 250 KB`) · TS `p95 0.32 ms` (`< 10 ms`) · Python/TS max diff `7.77e-16` (`<= 1e-8`) |

## Development & Retraining
```bash
npm run lint && npm run test:coverage          # TypeScript/Node tests + coverage
python training/check_coverage.py              # Python tests + coverage
python training/train.py train.jsonl val.jsonl test.jsonl --export-out models/model-v0.1.0.json --model-version v0.1.0
```

## Docs
[Spec](docs/SPEC.md) · [Model & Findings](docs/METRO_AND_TRAINING_FINDINGS.md) · [Shadow Deployment](docs/SHADOW_DEPLOYMENT.md) · [Release Decision](docs/RELEASE_DECISION.md) · [CLI](docs/CLI.md) · [Dataset Protocol](dataset/README.md)
