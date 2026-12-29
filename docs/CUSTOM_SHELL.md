# Custom Shell Mode (`defaults.run.shell: retry429 {0}`)

Non-mutating Gradle HTTP 429 retry for GitHub Actions jobs without modifying `./gradlew`, without requiring `actions: write`, and without rewriting existing `run: ./gradlew ...` steps.

## How It Works
1. Install the `retry429` executable into a unique `RUNNER_TEMP` directory via `mode: install-shell` (appends the directory to `GITHUB_PATH` and writes a private `0600` config file to `GITHUB_ENV`).
2. Set `defaults.run.shell: retry429 {0}` at the job level (or `shell: retry429 {0}` on individual steps).
3. Any `run:` step before installation must specify `shell: bash` explicitly.
4. For every step executed via `retry429 {0}`:
   - **Script eligibility (S04)**: Only provably single Gradle invocations (`./gradlew`, `gradlew`, `gradle`, `*/gradlew`) without compound operators (`&&`, `||`, `;`, `|`, `>`, `<`, `$(...)`, backticks, `&`) and without publishing/deployment tasks (`publish*`, `deploy*`, `upload*`, `release`, etc.) are eligible for retry. All other scripts execute **once** with ordinary `bash --noprofile --norc -eo pipefail` semantics.
   - **Causal HTTP 429 gate + ML model**: On non-zero exit, `retry429` checks that the terminal Gradle failure block is a correlated dependency resolution HTTP 429 from an approved repository host (`repo.maven.apache.org`, `repo1.maven.org`, `plugins.gradle.org`, `services.gradle.org`, `dl.google.com`, `maven.pkg.jetbrains.space`), rejects mixed failures (compile/test/lint/401/403/404) deterministically, and scores the causal excerpt with the bundled TF-IDF + logistic regression model (`models/model-v0.1.0.json`). The ML score can never override a deterministic veto.
   - **Process lifecycle & budgets (S05)**: Runs each attempt in its own detached process group, forwards `SIGTERM`/`SIGINT` to the child process group, cancels active backoff timers on cancellation, enforces per-step (`max-retries`, 0–5) and optional job-wide (`job-max-retries`, 0–20) retry budgets, sets `SMART_RETRY_CONTROLLER_DISABLED=1` to prevent simultaneous controller retries, and writes sanitized step summaries without raw secrets.

## Example YAML (Dry-Run PoC / Migration)
```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    defaults:
      run:
        shell: retry429 {0}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '21'
      - name: Install Smart Retry shell (dry-run)
        uses: cdsap/smart-retry-action-starter@<pinned-sha>
        with:
          mode: install-shell
          max-retries: '3'
          job-max-retries: '6'
          dry-run: 'true'   # flip to 'false' only after shadow validation
      - name: Run Gradle tests
        run: ./gradlew :project-generator:test
```

## Supported Platforms & Fallback
- **Supported**: GitHub-hosted Linux (`ubuntu-latest`) and self-hosted Linux/macOS runners with `bash` and Node 22+ available on `PATH`.
- **Unsupported**: Windows runners (`pwsh`/`cmd`) are not supported by `retry429 {0}`; fall back to explicit `shell: pwsh` or `shell: bash` without `retry429`.
- **Limitations**: Multi-command shell scripts (`./gradlew a && ./gradlew b`, pipes, redirects, subshells, helper scripts like `./scripts/*.sh`) are intentionally passed through once without retry; split them into separate single-command Gradle steps if retry protection is desired.
- **Rollback**: Remove the `Install Smart Retry shell` step and `defaults.run.shell: retry429 {0}` from the workflow YAML—zero repository files are modified by the shell installer.
