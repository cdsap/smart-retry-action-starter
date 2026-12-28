import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from prepare_dataset import main, prepare, split_grouped

class PrepareTest(unittest.TestCase):
    def record(self, **kwargs):
        return dict({"reviewed": True, "redaction_reviewed": True, "label": "retryable",
                     "excerpt": "HTTP 429", "created_at": "2026-12-28", "job_id": 1}, **kwargs)
    def test_duplicates(self):
        self.assertEqual(len(prepare([self.record(), self.record(job_id=2)])), 1)
    def test_conflicting_labels(self):
        self.assertEqual(prepare([self.record(), self.record(label="non_retryable")]), [])
    def test_review_required(self):
        self.assertEqual(prepare([self.record(reviewed=False), self.record(redaction_reviewed=False)]), [])
    def test_skips_empty_or_non_ascii(self):
        self.assertEqual(prepare([self.record(excerpt="   "), self.record(excerpt="bad ✓")]), [])
    def test_main_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "in.jsonl"
            dst = Path(tmp) / "out.jsonl"
            src.write_text(json.dumps(self.record()) + "\n")
            with patch("sys.argv", ["prepare_dataset.py", str(src), str(dst)]):
                main()
            rows = [json.loads(line) for line in dst.read_text().splitlines() if line.strip()]
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["preprocessing_version"], 1)

    def test_split_grouped_chronological_and_no_run_leakage(self):
        records = [
            self.record(repository="cdsap/ProjectGenerator", run_id=3, job_id=31, created_at="2026-12-03T00:00:00Z", synthetic=False),
            self.record(repository="cdsap/ProjectGenerator", run_id=1, job_id=11, created_at="2026-12-01T00:00:00Z", synthetic=False),
            self.record(repository="cdsap/ProjectGenerator", run_id=1, job_id=12, created_at="2026-12-01T01:00:00Z", synthetic=False),
            self.record(repository="ZacSweers/metro", run_id=2, job_id=21, created_at="2026-12-02T00:00:00Z", synthetic=False),
            self.record(repository="ZacSweers/metro", run_id=4, job_id=41, created_at="2026-12-04T00:00:00Z", synthetic=False),
            self.record(repository="ZacSweers/metro", run_id=4, job_id=42, created_at="2026-12-04T01:00:00Z", synthetic=False),
            self.record(repository="cdsap/ProjectGenerator", run_id=5, job_id=51, created_at="2026-12-05T00:00:00Z", synthetic=False),
        ]
        train, val, test = split_grouped(records, train_ratio=0.6, val_ratio=0.2)
        train_runs = {(r["repository"], r["run_id"]) for r in train}
        val_runs = {(r["repository"], r["run_id"]) for r in val}
        test_runs = {(r["repository"], r["run_id"]) for r in test}
        self.assertEqual(train_runs, {("cdsap/ProjectGenerator", 1), ("ZacSweers/metro", 2), ("cdsap/ProjectGenerator", 3)})
        self.assertEqual(val_runs, {("ZacSweers/metro", 4)})
        self.assertEqual(test_runs, {("cdsap/ProjectGenerator", 5)})
        self.assertFalse(train_runs & val_runs)
        self.assertFalse(train_runs & test_runs)
        self.assertFalse(val_runs & test_runs)
        self.assertEqual([r["job_id"] for r in val], [41, 42])

    def test_split_grouped_excludes_synthetic_from_holdout(self):
        records = [
            self.record(repository="cdsap/ProjectGenerator", run_id=1, job_id=1, created_at="2026-12-01T00:00:00Z", synthetic=False),
            self.record(repository="cdsap/ProjectGenerator", run_id=2, job_id=2, created_at="2026-12-02T00:00:00Z", synthetic=False),
            self.record(repository="cdsap/ProjectGenerator", run_id=3, job_id=3, created_at="2026-12-03T00:00:00Z", synthetic=False),
            self.record(repository="cdsap/ProjectGenerator", run_id=4, job_id=4, created_at="2026-12-04T00:00:00Z", synthetic=False),
            self.record(repository="cdsap/ProjectGenerator", run_id=5, job_id=5, created_at="2026-12-05T00:00:00Z", synthetic=False),
            self.record(repository="cdsap/ProjectGenerator", run_id=99, job_id=99, created_at="2026-12-99T00:00:00Z", synthetic=True),
        ]
        train, val, test = split_grouped(records, train_ratio=0.6, val_ratio=0.2)
        self.assertTrue(any(r.get("synthetic") is True for r in train))
        self.assertTrue(all(r.get("synthetic") is not True for r in val))
        self.assertTrue(all(r.get("synthetic") is not True for r in test))
        self.assertEqual(len(val), 1)
        self.assertEqual(len(test), 1)

    def test_split_grouped_validation_errors(self):
        with self.assertRaises(ValueError):
            split_grouped([], train_ratio=0.8, val_ratio=0.3)
        with self.assertRaises(ValueError):
            split_grouped([], train_ratio=0.0, val_ratio=0.2)
        with self.assertRaises(ValueError):
            split_grouped([self.record(repository="cdsap/ProjectGenerator", run_id=1, reviewed=False, synthetic=False)])
