# Smart Retry Action

Automatically retries failed Gradle CI jobs when they fail due to transient **HTTP 429 (`Too Many Requests`)** errors from Maven Central or Gradle Plugin Portal, while leaving real compile/test/lint failures alone.

Uses a bundled TF-IDF + logistic regression model ([models/model-v0.1.0.json](models/model-v0.1.0.json)) and bundled `dist/`—zero runtime dependencies, no LLMs, no build step required.

## Usage

Add `.github/workflows/smart-retry.yml` to your repository:

```yaml
name: Smart Retry
on:
  workflow_run:
    workflows: [CI]
    types: [completed]

permissions:
  actions: write
  contents: read

concurrency:
  group: smart-retry-${{ github.event.workflow_run.id }}
  cancel-in-progress: false

jobs:
  retry-on-429:
    if: >-
      github.event.workflow_run.conclusion == 'failure' &&
      github.event.workflow_run.head_repository.full_name == github.repository
    runs-on: ubuntu-latest
    steps:
      - uses: cdsap/smart-retry-action-starter@main
```

That's it. When `CI` fails, the action fetches the failed job logs, checks them with the bundled model, waits with exponential backoff (`60s → 120s → 240s`, max 3 retries), and reruns only failed jobs if every failed job is a correlated Gradle HTTP 429.

### Optional Inputs
| Input | Default | Description |
| --- | --- | --- |
| `max-retries` | `'3'` | Max automatic retries (`0`–`5`, includes manual reruns) |
| `allowed-workflows` | `''` | Comma-separated workflow names (empty allows any non-controller workflow) |
| `initial-delay-seconds` | `'60'` | Initial backoff delay before rerunning (`backoff-multiplier: '2'`, `max-delay-seconds: '300'`) |
| `dry-run` | `'false'` | Set `'true'` (with `actions: read`) to classify without triggering reruns |

## CLI
Test any local failure log against the bundled model:
```bash
node cli/smart-retry.mjs classify path/to/failure.log --model models/model-v0.1.0.json --explain
```

## Model (`models/model-v0.1.0.json`)
| Property | Value |
| --- | --- |
| Pipeline | ASCII TF-IDF (1–2 n-grams, 2,000 features) + balanced Logistic Regression (`C=1`), threshold `0.80` |
| Dataset (outside git) | `508` deduplicated real failures (`67` Gradle HTTP 429s across 14 repos, `441` permanent failures across 38 repos) from 2,273 scanned jobs across 53 Gradle/Kotlin repositories |
| Held-out Test (`103` samples, 15 repos) | `100%` precision (`13/13`, `0/89` FP), `92.9%` recall (`13/14`) |
| Size / Latency / Parity | `114 KB` · `p95 0.32 ms` · Python/TS parity `7.77e-16` |

## Development
```bash
npm run lint && npm run test:coverage
python training/check_coverage.py
```
