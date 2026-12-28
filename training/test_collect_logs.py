import unittest
from unittest.mock import patch
from collect_logs import collect, pages

class CollectionTest(unittest.TestCase):
    def test_allowlist(self):
        with self.assertRaises(ValueError):
            list(collect("other/repo", 1))

    @patch("collect_logs.api")
    def test_pagination(self, api):
        api.side_effect = [{"jobs": list(range(100))}, {"jobs": [100]}]
        self.assertEqual(list(pages("jobs", "jobs")), list(range(101)))

    @patch("collect_logs.pages")
    def test_failed_only(self, pages):
        pages.side_effect = [[{"id": 1, "run_attempt": 2, "created_at": "date"}],
                             [{"id": 3, "conclusion": "failure"}, {"id": 4, "conclusion": "success"}]]
        result = list(collect("cdsap/ProjectGenerator", 1))
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["attempt"], 2)
        self.assertIsNone(result[0]["label"])

    @patch("collect_logs.pages")
    def test_metro_allowlisted(self, pages):
        pages.side_effect = [[{"id": 10, "run_attempt": 1, "created_at": "date"}],
                             [{"id": 30, "conclusion": "failure"}]]
        result = list(collect("ZacSweers/metro", 1))
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["repository"], "ZacSweers/metro")

    @patch("collect_logs.pages")
    def test_dependency_analysis_plugin_allowlisted(self, pages):
        pages.side_effect = [[{"id": 20, "run_attempt": 1, "created_at": "date"}],
                             [{"id": 40, "conclusion": "failure"}]]
        result = list(collect("autonomousapps/dependency-analysis-gradle-plugin", 1))
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["repository"], "autonomousapps/dependency-analysis-gradle-plugin")
