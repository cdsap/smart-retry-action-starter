import unittest
from sklearn.pipeline import Pipeline
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from export_model import artifact

class ExportTest(unittest.TestCase):
    def test_export(self):
        p = Pipeline([("tfidf",TfidfVectorizer(token_pattern=r"[a-z0-9_]+",ngram_range=(1,2),sublinear_tf=True)),("classifier",LogisticRegression())])
        p.fit(["network timeout","compile error"],[1,0])
        a = artifact(p,.9,"test")
        self.assertEqual(len(a["idf"]),len(a["weights"]))
        self.assertEqual(a["positive_class"],1)
        with self.assertRaises(ValueError):
            artifact(p,.1,"test")
