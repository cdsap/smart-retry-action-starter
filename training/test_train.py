import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from train import fit, load, main, metrics, check_split, select_model

class TrainTest(unittest.TestCase):
    def _row(self, run_id, excerpt, label="retryable", **kwargs):
        base = {
            "repository": "cdsap/ProjectGenerator",
            "run_id": run_id,
            "attempt": 1,
            "job_id": run_id * 10,
            "created_at": "2026-12-28T00:00:00Z",
            "failure_family": "dependency_http_429" if label == "retryable" else "compilation_error",
            "label": label,
            "excerpt": excerpt,
            "reviewed": True,
            "redaction_reviewed": True,
            "synthetic": False,
        }
        base.update(kwargs)
        return base

    def test_fit(self):
        rows = [{"excerpt": t, "label": label} for t,label in [
            ("network timeout one","retryable"),("network timeout two","retryable"),
            ("compile error one","non_retryable"),("compile error two","non_retryable")]]
        model = fit(rows)
        self.assertGreater(model.predict_proba(["network timeout"])[0,1],model.predict_proba(["compile error"])[0,1])

    def test_fit_balanced(self):
        rows = [{"excerpt": f"http 429 retryable {i}", "label": "retryable"} for i in range(2)] + [
            {"excerpt": f"compile error permanent {i}", "label": "non_retryable"} for i in range(20)]
        unweighted = fit(rows, class_weight=None)
        balanced = fit(rows, class_weight="balanced")
        self.assertGreater(balanced.predict_proba(["http 429 retryable"])[0,1], unweighted.predict_proba(["http 429 retryable"])[0,1])

    def test_select_model_compares_class_weighting(self):
        train = [{"excerpt": f"maven http 429 too many requests {i}", "label": "retryable"} for i in range(12)] + [
            {"excerpt": f"kotlin compile error unresolved reference {i}", "label": "non_retryable"} for i in range(120)]
        val = [{"excerpt": f"maven http 429 too many requests val {i}", "label": "retryable"} for i in range(10)] + [
            {"excerpt": f"kotlin compile error unresolved reference val {i}", "label": "non_retryable"} for i in range(30)]
        model, cw, threshold, val_metrics, comparison = select_model(train, val)
        self.assertIsNotNone(model)
        self.assertIn("unweighted", comparison)
        self.assertIn("balanced", comparison)
        self.assertEqual(cw, "balanced")
        self.assertGreaterEqual(val_metrics["precision"], 0.98)
        self.assertGreaterEqual(val_metrics["predicted_positive"], 10)

    def test_load_and_check_split_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad_review = Path(tmp) / "bad_review.jsonl"
            bad_review.write_text(json.dumps(self._row(1, "http 429", reviewed=False)) + "\n")
            with self.assertRaises(ValueError):
                load(bad_review)

            bad_excerpt = Path(tmp) / "bad_excerpt.jsonl"
            bad_excerpt.write_text(json.dumps(self._row(2, "   ")) + "\n")
            with self.assertRaises(ValueError):
                load(bad_excerpt)

        single_class = [self._row(1, "http 429 a"), self._row(2, "http 429 b")]
        with self.assertRaises(ValueError):
            check_split(single_class, [self._row(3, "c", "non_retryable")], [self._row(4, "d", "non_retryable")])

    def test_main_abstain_and_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            # Abstain case (< 10 validation positives)
            tr = [self._row(1, "http 429 one"), self._row(2, "http 429 two"), self._row(3, "compile err one", "non_retryable"), self._row(4, "compile err two", "non_retryable")]
            va = [self._row(5, "http 429 val"), self._row(6, "compile err val", "non_retryable")]
            te = [self._row(7, "http 429 test"), self._row(8, "compile err test", "non_retryable")]
            for name, rows in (("tr", tr), ("va", va), ("te", te)):
                (p / f"{name}.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n")
            with patch("sys.argv", ["train.py", str(p / "tr.jsonl"), str(p / "va.jsonl"), str(p / "te.jsonl")]):
                main()

            # Export case (>= 10 validation positives)
            tr2 = [self._row(100 + i, f"maven http 429 too many requests train {i}") for i in range(12)] + [
                self._row(200 + i, f"kotlin compile error unresolved reference train {i}", "non_retryable") for i in range(60)]
            va2 = [self._row(300 + i, f"maven http 429 too many requests val {i}") for i in range(10)] + [
                self._row(400 + i, f"kotlin compile error unresolved reference val {i}", "non_retryable") for i in range(20)]
            te2 = [self._row(500 + i, f"maven http 429 too many requests test {i}") for i in range(10)] + [
                self._row(600 + i, f"kotlin compile error unresolved reference test {i}", "non_retryable") for i in range(20)]
            for name, rows in (("tr2", tr2), ("va2", va2), ("te2", te2)):
                (p / f"{name}.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n")
            export_path = p / "exported" / "model.json"
            with patch("sys.argv", ["train.py", str(p / "tr2.jsonl"), str(p / "va2.jsonl"), str(p / "te2.jsonl"), "--export-out", str(export_path), "--model-version", "v-test"]):
                main()
            self.assertTrue(export_path.exists())

    def test_metrics(self):
        self.assertEqual(metrics([0,1],[0,1])["precision"],1)

    def test_empty_split(self):
        with self.assertRaises(ValueError):
            check_split([],[],[])
