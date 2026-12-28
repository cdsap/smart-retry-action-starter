import json
import tempfile
import unittest
from pathlib import Path
import numpy as np
from sklearn.pipeline import Pipeline
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from export_model import artifact, export

class ExportTest(unittest.TestCase):
    def _pipeline(self):
        p = Pipeline([("tfidf",TfidfVectorizer(token_pattern=r"[a-z0-9_]+",ngram_range=(1,2),sublinear_tf=True)),("classifier",LogisticRegression())])
        p.fit(["network timeout","compile error"],[1,0])
        return p

    def test_export(self):
        p = self._pipeline()
        a = artifact(p,.9,"test")
        self.assertEqual(len(a["idf"]),len(a["weights"]))
        self.assertEqual(a["positive_class"],1)
        with self.assertRaises(ValueError):
            artifact(p,.1,"test")

    def test_export_writes_json_and_validates_errors(self):
        p = self._pipeline()
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "model.json"
            export(p, 0.9, "v0.1.0", out)
            loaded = json.loads(out.read_text())
            self.assertEqual(loaded["model_version"], "v0.1.0")
            with self.assertRaises(ValueError):
                export(p, 0.9, "x" * 250_000, Path(tmp) / "huge.json")

        p_bad_class = self._pipeline()
        p_bad_class.named_steps["classifier"].classes_ = np.array([1, 2])
        with self.assertRaises(ValueError):
            artifact(p_bad_class, 0.9, "v1")

        p_bad_num = self._pipeline()
        p_bad_num.named_steps["classifier"].intercept_ = np.array([float("nan")])
        with self.assertRaises(ValueError):
            artifact(p_bad_num, 0.9, "v1")

    def test_deterministic_export_and_metadata(self):
        p = self._pipeline()
        meta_a = {
            "feature_count": 4,
            "class_weight": "balanced",
            "git_sha": "abc123",
            "ratio": 0.95,
            "tags": ["maven", "429"],
            "nested": {"z": True, "y": None},
        }
        meta_b = {
            "nested": {"y": None, "z": True},
            "tags": ["maven", "429"],
            "ratio": 0.95,
            "git_sha": "abc123",
            "class_weight": "balanced",
            "feature_count": 4,
        }
        with tempfile.TemporaryDirectory() as tmp:
            out1 = Path(tmp) / "model1.json"
            out2 = Path(tmp) / "model2.json"
            export(p, 0.9, "v0.1.0", out1, metadata=meta_a)
            export(p, 0.9, "v0.1.0", out2, metadata=meta_b)
            self.assertEqual(out1.read_bytes(), out2.read_bytes())

            loaded = json.loads(out1.read_text(encoding="utf-8"))
            self.assertEqual(loaded["schema_version"], 1)
            self.assertEqual(loaded["preprocessing_version"], 1)
            self.assertEqual(loaded["positive_class"], 1)
            self.assertEqual(loaded["ngram_range"], [1, 2])
            self.assertTrue(loaded["sublinear_tf"])
            self.assertEqual(loaded["norm"], "l2")
            self.assertEqual(list(loaded["metadata"].keys()), sorted(meta_a.keys()))
            self.assertEqual(loaded["metadata"]["nested"], {"y": None, "z": True})

            # Omitting metadata keeps backward-compatible payload without metadata key
            no_meta = artifact(p, 0.9, "v0.1.0")
            self.assertNotIn("metadata", no_meta)

    def test_metadata_validation_and_size_budget(self):
        p = self._pipeline()
        with self.assertRaises(ValueError):
            artifact(p, 0.9, "v1", metadata=["not", "a", "dict"])
        with self.assertRaises(ValueError):
            artifact(p, 0.9, "v1", metadata={"": "empty_key"})
        with self.assertRaises(ValueError):
            artifact(p, 0.9, "v1", metadata={123: "int_key"})
        with self.assertRaises(ValueError):
            artifact(p, 0.9, "v1", metadata={"score": float("nan")})
        with self.assertRaises(ValueError):
            artifact(p, 0.9, "v1", metadata={"score": float("inf")})
        with self.assertRaises(ValueError):
            artifact(p, 0.9, "v1", metadata={"bad": {1, 2}})

        with tempfile.TemporaryDirectory() as tmp:
            oversized = Path(tmp) / "oversized.json"
            with self.assertRaises(ValueError):
                export(p, 0.9, "v1", oversized, metadata={"blob": "a" * 250_000})
            self.assertFalse(oversized.exists())
