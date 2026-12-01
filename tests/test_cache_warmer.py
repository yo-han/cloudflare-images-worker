from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import runpy
import subprocess
import unittest
from unittest.mock import mock_open, patch


cache_warmer = runpy.run_path(
    str(Path(__file__).resolve().parents[1] / "cache-warmer.py")
)
curl_request = cache_warmer["curl_request"]
main = cache_warmer["main"]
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

    def test_batch_continues_after_non_string_urls(self):
        source = mock_open(read_data=json.dumps([None, 42, IMAGE_URL]))

        def finish(args, **_):
            if not isinstance(args[-1], str):
                raise TypeError("expected a string argument")
            return subprocess.CompletedProcess(args, 0, "200", "")

        output = StringIO()
        with (
            patch("builtins.open", source),
            patch("subprocess.run", side_effect=finish) as run,
            patch("time.sleep"),
            redirect_stdout(output),
        ):
            main()

        report = output.getvalue()
        self.assertEqual(report.count("Error: expected a URL string"), 2)
        self.assertIn("Response: Status Code: 200", report)
        self.assertIn("All requests completed.", report)
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.args[0][-1], IMAGE_URL)
