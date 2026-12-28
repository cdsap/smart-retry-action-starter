import unittest
from prepare_dataset import prepare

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
