import unittest
from preprocessing import normalize, tokenize

class PreprocessingTest(unittest.TestCase):
    def test_status(self):
        self.assertEqual(tokenize(normalize("2026-12-28T00:00:00Z HTTP 429 Too Many Requests")), ["http","429","too","many","requests"])
    def test_redaction(self):
        self.assertEqual(normalize("token=example"), "redacted")
        self.assertIsNone(normalize("a" * 65537))
