import unittest
from preprocessing import normalize, tokenize

class PreprocessingTest(unittest.TestCase):
    def test_status(self):
        self.assertEqual(tokenize(normalize("2026-12-28T00:00:00Z HTTP 429 Too Many Requests")), ["http","429","too","many","requests"])
    def test_redaction(self):
        self.assertEqual(normalize("token=example"), "redacted")
        self.assertEqual(normalize("https://user:pass@example.com/pkg"), "https://redacted@example.com/pkg")
        self.assertEqual(normalize("ghp_1234567890abcdef"), "redacted")
        self.assertEqual(normalize("\x1b[31mHTTP 429\x1b[0m"), "HTTP 429")
        self.assertIsNone(normalize("a" * 65537))
        self.assertIsNone(normalize("non-ascii ✓"))
        self.assertEqual(tokenize("!!!"), [])
