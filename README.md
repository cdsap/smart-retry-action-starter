# Smart Retry Action

Automatically retries failed Gradle commands or CI jobs when they fail due to transient **HTTP 429 (`Too Many Requests`)** errors from Maven Central or Gradle Plugin Portal, while failing immediately on real compile/test/lint errors.

Uses a bundled TF-IDF + logistic regression model ([models/model-v0.1.0.json](models/model-v0.1.0.json)) and bundled `dist/`—zero runtime dependencies, no LLMs, no build step required.

## Usage

### Option 1: Wrap a Gradle step directly (recommended)
Drop it into any job step—retries in-place immediately on HTTP 429 with exponential backoff (`60s → 120s → 240s`, max 3 retries), no extra permissions needed:

```yaml
- name: Run Gradle tests
  uses: cdsap/smart-retry-action-starter@main
  with:
    command: ./gradlew :project-generator:test
```

### Option 2: External `workflow_run` controller
Watch an entire workflow without modifying its steps (requires `actions: write` and must live on `main`):

```yaml
name: Smart Retry
on:
  workflow_run:
    workflows: [Build]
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

### Optional Inputs
| Input | Default | Description |
| --- | --- | --- |
| `command` | `''` | Shell/Gradle command to execute and retry in-place on HTTP 429 |
| `working-directory` | `''` | Working directory for `command` |
| `max-retries` | `'3'` | Max automatic retries (`0`–`5`) |
| `initial-delay-seconds` | `'60'` | Initial backoff delay (`backoff-multiplier: '2'`, `max-delay-seconds: '300'`) |
| `dry-run` | `'false'` | Set `'true'` to classify without retrying |

## CLI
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
