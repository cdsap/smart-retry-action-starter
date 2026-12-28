import json
from pathlib import Path
import unittest
from preprocessing import PREPROCESSING_VERSION, normalize, tokenize

GOLDEN_PATH = Path(__file__).resolve().parent.parent / "test" / "fixtures" / "preprocessing-golden.json"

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
    def test_golden_fixtures(self):
        fixture = json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))
        self.assertEqual(fixture["preprocessing_version"], PREPROCESSING_VERSION)
        for case in fixture["cases"]:
            with self.subTest(case=case["name"]):
                if "input_repeat" in case:
                    raw = case["input_repeat"]["text"] * case["input_repeat"]["count"]
                else:
                    raw = case["input"]
                normalized = normalize(raw)
                self.assertEqual(normalized, case["expected_normalized"])
                if normalized is None:
                    self.assertIsNone(case["expected_tokens"])
                else:
                    self.assertEqual(tokenize(normalized), case["expected_tokens"])
