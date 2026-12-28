"""Prepare manually reviewed, already-redacted excerpts. Never publish raw logs."""
import argparse
import hashlib
import json
from pathlib import Path
from preprocessing import normalize, tokenize

def prepare(records):
    groups = {}
    for record in records:
        if record.get("reviewed") is not True or record.get("label") not in ("retryable", "non_retryable"):
            continue
        if record.get("redaction_reviewed") is not True:
            continue
        excerpt = normalize(record["excerpt"])
        if not excerpt or not tokenize(excerpt):
            continue
        fingerprint = hashlib.sha256(" ".join(tokenize(excerpt)).encode()).hexdigest()
        groups.setdefault(fingerprint, []).append({**record, "excerpt": excerpt,
            "preprocessing_version": 1, "fingerprint": fingerprint})
    result = []
    for group in groups.values():
        if len({r["label"] for r in group}) != 1:
            continue
        result.append(min(group, key=lambda r: (r["created_at"], r["job_id"])))
    return sorted(result, key=lambda r: (r["created_at"], r["job_id"]))

def split_grouped(records, train_ratio=0.6, val_ratio=0.2):
    """Split records chronologically by (repository, run_id); exclude synthetic from holdout."""
    if not (0 < train_ratio < 1 and 0 < val_ratio < 1 and train_ratio + val_ratio < 1):
        raise ValueError("Invalid split ratios")
    synthetic = []
    grouped = {}
    for record in records:
        if record.get("synthetic") is True:
            synthetic.append(record)
            continue
        if record.get("reviewed") is not True:
            raise ValueError("Only reviewed real samples are allowed in holdout splits")
        key = (record["repository"], record["run_id"])
        grouped.setdefault(key, []).append(record)
    ordered = sorted(
        grouped.items(),
        key=lambda item: (min(r["created_at"] for r in item[1]), item[0][0], item[0][1]),
    )
    n = len(ordered)
    train_end = int(n * train_ratio)
    val_end = int(n * (train_ratio + val_ratio))
    train = [r for _, grp in ordered[:train_end] for r in grp] + synthetic
    val = [r for _, grp in ordered[train_end:val_end] for r in grp]
    test = [r for _, grp in ordered[val_end:] for r in grp]
    sort_key = lambda r: (r["created_at"], r["job_id"])
    return sorted(train, key=sort_key), sorted(val, key=sort_key), sorted(test, key=sort_key)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    records = [json.loads(line) for line in args.input.read_text().splitlines() if line.strip()]
    prepared = prepare(records)
    with args.output.open("x") as out:
        for record in prepared:
            out.write(json.dumps(record) + "\n")
    print(f"Prepared {len(prepared)} of {len(records)} records; not a train/test split")

if __name__ == "__main__":
    main()
