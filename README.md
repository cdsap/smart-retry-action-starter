# Smart Retry Action

Automatically retries `./gradlew` when it fails due to transient **HTTP 429 (`Too Many Requests`)** errors from Maven Central or Gradle Plugin Portal, while failing immediately on real compile/test/lint errors.

Uses a bundled TF-IDF + logistic regression model ([models/model-v0.1.0.json](models/model-v0.1.0.json)) and bundled `dist/`—zero runtime dependencies, no LLMs, no build step required.

## Usage

### Drop it before your `./gradlew` step (composable, recommended)
Place it alongside your other setup actions (like `setup-java` or `build-process-watcher`)—no changes to your `./gradlew` commands:

```yaml
- name: Smart Retry
  uses: cdsap/smart-retry-action-starter@main
- name: Run tests
  run: ./gradlew :project-generator:test
```

The action wraps `./gradlew` transparently so every `./gradlew` invocation in the job automatically detects Maven/Gradle HTTP 429 failures using the bundled model and retries in-place with exponential backoff (`60s → 120s → 240s`, max 3 retries).

### Alternative: Wrap a single command explicitly
```yaml
- name: Run Gradle tests
  uses: cdsap/smart-retry-action-starter@main
  with:
    command: ./gradlew :project-generator:test
```

### Optional Inputs
| Input | Default | Description |
| --- | --- | --- |
| `max-retries` | `'3'` | Max automatic retries (`0`–`5`) |
| `initial-delay-seconds` | `'60'` | Initial backoff delay (`backoff-multiplier: '2'`, `max-delay-seconds: '300'`) |
| `gradlew-path` | `./gradlew` | Path to `gradlew` when composing before `./gradlew` |
| `command` | `''` | Explicit shell command to wrap instead of `./gradlew` shim |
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
