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
