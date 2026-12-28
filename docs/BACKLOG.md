# Backlog
S01 Bootstrap TypeScript and Python workspace, lockfiles, lint, tests, CI.
S02 Collect historical logs (S01): pagination, allowlist, redaction, provenance.
S03 Shared preprocessing/schema (S01): nested 429, mixed failures, ANSI, secrets, truncation fixtures.
S04 Label/deduplicate (S02,S03): reviewed labels, grouped splits.
S05 Train/evaluate (S04): baseline, validation threshold, held-out metrics.
S06 Export model (S05): versioned validated deterministic artifact.
S07 TypeScript inference (S03,S06): sparse inference, coverage, parity <=1e-8.
S08 CLI/explainability (S07): signed contributions, JSON, abstention.
S09 GitHub API/retry policy (S01,S03): pagination, stale attempts, mixed jobs, budget, backoff, ambiguous POST, dry-run.
S10 Action integration (S07,S09): trusted controller, mocks, concurrency, bundle.
S11 ProjectGenerator shadow deployment (S10): dry-run, real 429 replay, false positives, event delivery.
S12 Release decision (S11): evaluation gates, explicit auto-mode approval or defer.
Parallelize S02/S03 after S01; S09 after S03 while training proceeds.