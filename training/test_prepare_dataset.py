import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from prepare_dataset import main, prepare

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
