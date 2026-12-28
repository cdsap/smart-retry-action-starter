import unittest
from train import fit, metrics, check_split, select_model

class TrainTest(unittest.TestCase):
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
    def test_metrics(self):
        self.assertEqual(metrics([0,1],[0,1])["precision"],1)
    def test_empty_split(self):
        with self.assertRaises(ValueError):
            check_split([],[],[])
