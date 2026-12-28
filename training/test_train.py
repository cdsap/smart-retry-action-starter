import unittest
from train import fit, metrics, check_split

class TrainTest(unittest.TestCase):
    def test_fit(self):
        rows = [{"excerpt": t, "label": label} for t,label in [
            ("network timeout one","retryable"),("network timeout two","retryable"),
            ("compile error one","non_retryable"),("compile error two","non_retryable")]]
        model = fit(rows)
        self.assertGreater(model.predict_proba(["network timeout"])[0,1],model.predict_proba(["compile error"])[0,1])
    def test_metrics(self):
        self.assertEqual(metrics([0,1],[0,1])["precision"],1)
    def test_empty_split(self):
        with self.assertRaises(ValueError):
            check_split([],[],[])
