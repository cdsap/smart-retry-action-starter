import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from collect_logs import api, collect, main, pages, redact_excerpt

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

    @patch("collect_logs.subprocess.check_output")
    def test_api_retries_rate_limit_with_bounded_backoff(self, check_output):
        err429 = subprocess.CalledProcessError(1, "gh", output="HTTP 429 Too Many Requests")
        err_secondary = subprocess.CalledProcessError(1, "gh", stderr="You have exceeded a secondary rate limit")
        check_output.side_effect = [err429, err_secondary, '{"ok": true}']
        delays = []
        result = api("repos/cdsap/ProjectGenerator", max_retries=3, base_delay=2.0, max_delay=3.0, sleep=delays.append)
        self.assertEqual(result, {"ok": True})
        self.assertEqual(delays, [2.0, 3.0])
        self.assertEqual(check_output.call_count, 3)

    @patch("collect_logs.subprocess.check_output")
    def test_api_raises_after_rate_limit_retries_exhausted(self, check_output):
        err = subprocess.CalledProcessError(1, "gh", stderr="API rate limit exceeded")
        check_output.side_effect = [err, err]
        delays = []
        with self.assertRaises(subprocess.CalledProcessError):
            api("repos/cdsap/ProjectGenerator", max_retries=1, base_delay=1.0, sleep=delays.append)
        self.assertEqual(delays, [1.0])

    @patch("collect_logs.subprocess.check_output")
    def test_api_does_not_retry_non_rate_limit_error(self, check_output):
        check_output.side_effect = subprocess.CalledProcessError(1, "gh", stderr="HTTP 404 Not Found")
        delays = []
        with self.assertRaises(subprocess.CalledProcessError):
            api("repos/cdsap/ProjectGenerator", max_retries=3, sleep=delays.append)
        self.assertEqual(delays, [])

    @patch("collect_logs.pages")
    def test_collect_records_provenance_metadata(self, pages_mock):
        pages_mock.side_effect = [
            [{"id": 101, "run_attempt": 1, "created_at": "2026-12-28T00:00:00Z",
              "workflow_id": 555, "name": "CI", "head_sha": "abc123def"}],
            [{"id": 202, "conclusion": "failure", "name": "build"}],
        ]
        result = list(collect("cdsap/ProjectGenerator", 1))
        self.assertEqual(len(result), 1)
        rec = result[0]
        self.assertEqual(rec["workflow_id"], 555)
        self.assertEqual(rec["workflow_name"], "CI")
        self.assertEqual(rec["head_sha"], "abc123def")
        self.assertEqual(rec["job_name"], "build")
        self.assertTrue(rec["collected_at"].endswith("Z"))

    def test_redact_excerpt(self):
        self.assertEqual(
            redact_excerpt("2026-12-28T00:00:00Z \x1b[31mtoken=secret123\x1b[0m\nHTTP 429"),
            "redacted\nHTTP 429",
        )
        self.assertIsNone(redact_excerpt("non-ascii ✓"))
