import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from collect_logs import api, collect, main, pages

class CollectionTest(unittest.TestCase):
    def test_allowlist(self):
        with self.assertRaises(ValueError):
            list(collect("other/repo", 1))

    @patch("collect_logs.subprocess.check_output", return_value='{"ok": true}')
    def test_api_parses_json(self, check_output):
        self.assertEqual(api("repos/cdsap/ProjectGenerator"), {"ok": True})
        check_output.assert_called_once()

    @patch("collect_logs.api")
    def test_pagination(self, api_mock):
        api_mock.side_effect = [{"jobs": list(range(100))}, {"jobs": [100]}]
        self.assertEqual(list(pages("jobs", "jobs")), list(range(101)))

    @patch("collect_logs.api", return_value={"jobs": list(range(100))})
    def test_pagination_limit_error(self, _api_mock):
        with self.assertRaises(RuntimeError):
            list(pages("jobs?status=failure", "jobs"))

    @patch("collect_logs.pages")
    def test_failed_only(self, pages_mock):
        pages_mock.side_effect = [[{"id": 1, "run_attempt": 2, "created_at": "date"}, {"id": 2, "run_attempt": 1, "created_at": "date"}],
                                  [{"id": 3, "conclusion": "failure"}, {"id": 4, "conclusion": "success"}]]
        result = list(collect("cdsap/ProjectGenerator", 1))
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["attempt"], 2)
        self.assertIsNone(result[0]["label"])

    @patch("collect_logs.pages")
    def test_metro_allowlisted(self, pages_mock):
        pages_mock.side_effect = [[{"id": 10, "run_attempt": 1, "created_at": "date"}],
                                  [{"id": 30, "conclusion": "failure"}]]
        result = list(collect("ZacSweers/metro", 1))
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["repository"], "ZacSweers/metro")

    @patch("collect_logs.pages")
    def test_dependency_analysis_plugin_allowlisted(self, pages_mock):
        pages_mock.side_effect = [[{"id": 20, "run_attempt": 1, "created_at": "date"}],
                                  [{"id": 40, "conclusion": "failure"}]]
        result = list(collect("autonomousapps/dependency-analysis-gradle-plugin", 1))
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["repository"], "autonomousapps/dependency-analysis-gradle-plugin")

    @patch("collect_logs.subprocess.run")
    @patch("collect_logs.collect", return_value=[{"repository": "cdsap/ProjectGenerator", "run_id": 1, "attempt": 1, "job_id": 99, "created_at": "2026-12-28", "label": None}])
    def test_main_with_private_raw_dir_and_insecure_dir_rejected(self, _collect_mock, run_mock):
        with tempfile.TemporaryDirectory() as tmp:
            raw_dir = Path(tmp) / "private_logs"
            with patch("sys.argv", ["collect_logs.py", "--repo", "cdsap/ProjectGenerator", "--limit", "1", "--raw-dir", str(raw_dir)]):
                main()
            self.assertTrue((raw_dir / "99.log").exists())
            run_mock.assert_called_once()

            insecure_dir = Path(tmp) / "public_logs"
            insecure_dir.mkdir(mode=0o755)
            os.chmod(insecure_dir, 0o755)
            with patch("sys.argv", ["collect_logs.py", "--repo", "cdsap/ProjectGenerator", "--limit", "1", "--raw-dir", str(insecure_dir)]):
                with self.assertRaises(ValueError):
                    main()
