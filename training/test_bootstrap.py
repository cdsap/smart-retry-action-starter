import unittest
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

class BootstrapTest(unittest.TestCase):
    def test_training_dependencies(self):
        x = TfidfVectorizer().fit_transform(['network timeout', 'compile error'])
        model = LogisticRegression().fit(x, [1, 0])
        self.assertEqual(model.predict(x).tolist(), [1, 0])
