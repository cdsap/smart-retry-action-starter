"""Collect metadata only by default; raw logs require a private local directory."""
import argparse
from datetime import datetime, timezone
import json
import os
import re
import subprocess
import time
from pathlib import Path
from preprocessing import normalize

RATE_LIMIT_RE = re.compile(r"\b429\b|rate limit|secondary rate limit|abuse detection|retry-after", re.I)

def api(path, *, max_retries=3, base_delay=1.0, max_delay=30.0, sleep=time.sleep):
    for attempt in range(max_retries + 1):
        try:
            return json.loads(subprocess.check_output(["gh", "api", path], text=True))
        except subprocess.CalledProcessError as exc:
            detail = f"{exc.output or ''} {exc.stderr or ''}"
            if attempt >= max_retries or not RATE_LIMIT_RE.search(detail):
                raise
            sleep(min(max_delay, base_delay * (2 ** attempt)))

def redact_excerpt(text):
    """Normalize and redact secrets, ANSI codes, and timestamps from an excerpt."""
    return normalize(text)

def pages(path, key):
    for page in range(1, 101):
        data = api(f"{path}{'&' if '?' in path else '?'}per_page=100&page={page}")[key]
        yield from data
        if len(data) < 100:
            return
    raise RuntimeError("Pagination limit reached")

ALLOWED_REPOSITORIES = frozenset({
    "cdsap/ProjectGenerator",
    "ZacSweers/metro",
    "autonomousapps/dependency-analysis-gradle-plugin",
})

def collect(repo, limit):
    if repo not in ALLOWED_REPOSITORIES:
        raise ValueError("Repository not allowlisted")
    collected_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    for index, run in enumerate(pages(f"repos/{repo}/actions/runs?status=failure", "workflow_runs")):
        if index >= limit:
            break
        attempt = run["run_attempt"]
        for job in pages(f"repos/{repo}/actions/runs/{run['id']}/attempts/{attempt}/jobs", "jobs"):
            if job["conclusion"] == "failure":
                yield {
                    "repository": repo,
                    "run_id": run["id"],
                    "attempt": attempt,
                    "job_id": job["id"],
                    "created_at": run["created_at"],
                    "workflow_id": run.get("workflow_id"),
                    "workflow_name": run.get("name"),
                    "head_sha": run.get("head_sha"),
                    "job_name": job.get("name"),
                    "collected_at": collected_at,
                    "label": None,
                }

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default="cdsap/ProjectGenerator")
    parser.add_argument("--limit", type=int, default=20, choices=range(1, 101))
    parser.add_argument("--raw-dir", type=Path)
    args = parser.parse_args()
    if args.raw_dir:
        args.raw_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        if args.raw_dir.stat().st_mode & 0o077:
            raise ValueError("Raw directory must be private (0700)")
    for record in collect(args.repo, args.limit):
        if args.raw_dir:
            path = args.raw_dir / f"{record['job_id']}.log"
            with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
                subprocess.run(["gh", "api", f"repos/{args.repo}/actions/jobs/{record['job_id']}/logs"], stdout=out, check=True)
        print(json.dumps(record))

if __name__ == "__main__":
    main()
