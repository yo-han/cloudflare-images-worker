from pathlib import Path
import runpy
import subprocess
import unittest
from unittest.mock import patch


curl_request = runpy.run_path(
    str(Path(__file__).resolve().parents[1] / "cache-warmer.py")
)["curl_request"]
IMAGE_URL = "https://images.example/ridge.png"


class CurlRequestTest(unittest.TestCase):
    def test_followed_http_response_is_reported_as_a_status(self):
        with patch("subprocess.run", return_value=subprocess.CompletedProcess(
            args=[], returncode=0, stdout="404", stderr=""
        )) as run:
            self.assertEqual(curl_request(IMAGE_URL), "Status Code: 404")

        args = run.call_args.args[0]
        self.assertIn("-L", args)
        self.assertEqual(args[args.index("--connect-timeout") + 1], "5")
        self.assertEqual(args[args.index("--max-time") + 1], "30")
        self.assertEqual(args[-2:], ["--", IMAGE_URL])
        self.assertTrue(run.call_args.kwargs["check"])

    def test_nonzero_curl_exit_is_reported_as_a_failure(self):
        def finish(args, **options):
            result = subprocess.CompletedProcess(args, 28, "000", "Operation timed out\n")
            if options.get("check"):
                result.check_returncode()
            return result

        with patch("subprocess.run", side_effect=finish):
            self.assertEqual(curl_request(IMAGE_URL), "Curl Error: Operation timed out")

    def test_failure_without_stderr_reports_the_exit_code(self):
        error = subprocess.CalledProcessError(6, ["curl"], output="000", stderr="")
        with patch("subprocess.run", side_effect=error):
            self.assertEqual(curl_request(IMAGE_URL), "Curl Error: exit code 6")
