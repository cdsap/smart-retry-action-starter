# Local classifier
Run npm run build, then:
```bash
node cli/smart-retry.mjs classify build.log --model model.json --explain
```
Read-only. JSON output distinguishes candidate, below_threshold and abstain. Candidate is not retry authorization. Inputs are bounded. Explanation exposes signed contribution values only, not feature names, to avoid leaking vocabulary or log tokens. No raw logs printed. Pending: CLI integration tests, reviewed safe feature naming and packaging.
