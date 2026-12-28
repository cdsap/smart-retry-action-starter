import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from train import (
    baseline_predict,
    check_split,
    evaluate_baseline,
    fit,
    load,
    main,
    metrics,
    per_family_metrics,
    select_model,
    wilson_ci,
)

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
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    main()
            abstain_report = json.loads(buf.getvalue())
            self.assertEqual(abstain_report["decision"], "abstain")
            self.assertIn("baseline", abstain_report)
            self.assertIn("comparison", abstain_report)

            # Export case (>= 10 validation positives)
            tr2 = [self._row(100 + i, f"https://repo.maven.apache.org/maven2 http 429 too many requests train {i}") for i in range(12)] + [
                self._row(200 + i, f"kotlin compile error unresolved reference train {i}", "non_retryable") for i in range(60)]
            va2 = [self._row(300 + i, f"https://repo.maven.apache.org/maven2 http 429 too many requests val {i}") for i in range(10)] + [
                self._row(400 + i, f"kotlin compile error unresolved reference val {i}", "non_retryable") for i in range(20)]
            te2 = [self._row(500 + i, f"https://repo.maven.apache.org/maven2 http 429 too many requests test {i}") for i in range(10)] + [
                self._row(600 + i, f"kotlin compile error unresolved reference test {i}", "non_retryable") for i in range(20)]
            for name, rows in (("tr2", tr2), ("va2", va2), ("te2", te2)):
                (p / f"{name}.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n")
            export_path = p / "exported" / "model.json"
            with patch("sys.argv", ["train.py", str(p / "tr2.jsonl"), str(p / "va2.jsonl"), str(p / "te2.jsonl"), "--export-out", str(export_path), "--model-version", "v-test"]):
                buf2 = io.StringIO()
                with contextlib.redirect_stdout(buf2):
                    main()
            self.assertTrue(export_path.exists())
            report = json.loads(buf2.getvalue())
            self.assertIn("baseline", report)
            self.assertIn("per_family", report)
            self.assertIn("precision_ci_95", report)
            self.assertFalse(report["auto_retry_approved"])
            self.assertEqual(report["baseline"]["precision"], 1.0)
            self.assertEqual(report["baseline"]["recall"], 1.0)
            self.assertIn("dependency_http_429", report["per_family"])
            self.assertIn("compilation_error", report["per_family"])
            self.assertGreater(report["precision_ci_95"]["low"], 0.7)
            self.assertAlmostEqual(report["precision_ci_95"]["high"], 1.0, places=12)
            exported = json.loads(export_path.read_text(encoding="utf-8"))
            self.assertEqual(exported["schema_version"], 1)
            self.assertEqual(exported["metadata"]["class_weight"], "balanced")
            self.assertGreater(exported["metadata"]["feature_count"], 0)

    def test_baseline_predict_and_evaluate(self):
        self.assertTrue(baseline_predict("Could not GET 'https://repo.maven.apache.org/maven2/a'. Received status code 429 from server: Too Many Requests"))
        self.assertTrue(baseline_predict("Failed downloading from plugins.gradle.org: HTTP/1.1 429 Too Many Requests"))
        self.assertTrue(baseline_predict("dl.google.com returned HTTP 429"))
        self.assertTrue(baseline_predict("repo1.maven.org response code: 429"))
        self.assertTrue(baseline_predict("services.gradle.org 429 Too Many Requests"))

        # Strict host and status checks
        self.assertFalse(baseline_predict("HTTP 429 from internal.example.com"))
        self.assertFalse(baseline_predict("HTTP 429 from evil-repo.maven.apache.org"))
        self.assertFalse(baseline_predict("HTTP 429 from repo.maven.apache.org.evil.com"))
        self.assertFalse(baseline_predict("Could not GET https://repo.maven.apache.org/maven2/a HTTP 404"))
        self.assertFalse(baseline_predict("repo.maven.apache.org failed at line 429"))
        self.assertFalse(baseline_predict("   "))

        rows = [
            self._row(1, "https://repo.maven.apache.org/maven2/a status code 429", "retryable"),
            self._row(2, "https://plugins.gradle.org/m2 HTTP 404", "non_retryable"),
            self._row(3, "HTTP 429 from private.corp.local", "non_retryable"),
        ]
        res = evaluate_baseline(rows)
        self.assertEqual(res["precision"], 1.0)
        self.assertEqual(res["recall"], 1.0)
        self.assertEqual(res["predicted_positive"], 1)

    def test_per_family_metrics_and_wilson_ci(self):
        rows = [
            self._row(1, "a", "retryable", failure_family="dependency_http_429"),
            self._row(2, "b", "retryable", failure_family="dependency_http_429"),
            self._row(3, "c", "non_retryable", failure_family="compilation_error"),
        ]
        pf = per_family_metrics(rows, [True, False, False])
        self.assertEqual(list(pf.keys()), ["compilation_error", "dependency_http_429"])
        self.assertEqual(pf["dependency_http_429"]["count"], 2)
        self.assertEqual(pf["dependency_http_429"]["recall"], 0.5)
        self.assertEqual(pf["compilation_error"]["count"], 1)
        with self.assertRaises(ValueError):
            per_family_metrics(rows, [True])

        self.assertEqual(wilson_ci(0, 0), {"low": 0.0, "high": 0.0})
        ci_full = wilson_ci(10, 10)
        self.assertAlmostEqual(ci_full["low"], 0.72246, places=4)
        self.assertAlmostEqual(ci_full["high"], 1.0, places=12)
        ci_zero = wilson_ci(0, 10)
        self.assertEqual(ci_zero["low"], 0.0)
        self.assertAlmostEqual(ci_zero["high"], 0.27754, places=4)
        with self.assertRaises(ValueError):
            wilson_ci(-1, 10)
        with self.assertRaises(ValueError):
            wilson_ci(11, 10)

    def test_metrics(self):
        self.assertEqual(metrics([0,1],[0,1])["precision"],1)

    def test_empty_split(self):
        with self.assertRaises(ValueError):
            check_split([],[],[])
