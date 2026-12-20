import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.android_release_history import fetch_release_history


class AndroidReleaseHistoryTests(unittest.TestCase):
    def test_uses_authenticated_gh_api_for_releases_and_android_tags(self):
        releases = [{"tag_name": "android/v0.1.2", "draft": False}]
        tag_refs = [{"ref": "refs/tags/android/v0.1.2"}]
        responses = iter(
            [
                subprocess.CompletedProcess([], 0, json.dumps(releases)),
                subprocess.CompletedProcess([], 0, json.dumps(tag_refs)),
            ]
        )
        calls = []

        def runner(command, **kwargs):
            calls.append((command, kwargs))
            self.assertEqual(os.environ.get("GH_TOKEN"), "test-only-token")
            return next(responses)

        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"GH_TOKEN": "test-only-token"}):
            release_path = Path(temp) / "releases.json"
            tags_path = Path(temp) / "tags.json"
            fetch_release_history("toby-sym/streamspace", release_path, tags_path, runner)

            self.assertEqual(json.loads(release_path.read_text()), releases)
            self.assertEqual(json.loads(tags_path.read_text()), tag_refs)
            self.assertEqual(
                [call[0] for call in calls],
                [
                    ["gh", "api", "repos/toby-sym/streamspace/releases?per_page=100"],
                    ["gh", "api", "repos/toby-sym/streamspace/git/matching-refs/tags/android/"],
                ],
            )
            self.assertTrue(all(call[1]["check"] is False for call in calls))

    def test_missing_token_fails_before_any_api_request(self):
        runner = unittest.mock.Mock()
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "GH_TOKEN is required"):
                fetch_release_history(
                    "toby-sym/streamspace", Path(temp) / "releases.json", Path(temp) / "tags.json", runner
                )
        runner.assert_not_called()

    def test_api_error_fails_without_writing_partial_history(self):
        runner = unittest.mock.Mock(return_value=subprocess.CompletedProcess([], 22, "", "HTTP 403"))
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"GH_TOKEN": "test-only-token"}):
            release_path = Path(temp) / "releases.json"
            tags_path = Path(temp) / "tags.json"
            with self.assertRaisesRegex(RuntimeError, "gh exit 22"):
                fetch_release_history("toby-sym/streamspace", release_path, tags_path, runner)
            self.assertFalse(release_path.exists())
            self.assertFalse(tags_path.exists())

    def test_tag_api_error_fails_without_writing_release_history(self):
        responses = iter(
            [
                subprocess.CompletedProcess([], 0, "[]", ""),
                subprocess.CompletedProcess([], 22, "", "HTTP 403"),
            ]
        )
        runner = unittest.mock.Mock(side_effect=lambda *args, **kwargs: next(responses))
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"GH_TOKEN": "test-only-token"}):
            release_path = Path(temp) / "releases.json"
            tags_path = Path(temp) / "tags.json"
            with self.assertRaisesRegex(RuntimeError, "matching-refs/tags/android.*gh exit 22"):
                fetch_release_history("toby-sym/streamspace", release_path, tags_path, runner)
            self.assertFalse(release_path.exists())
            self.assertFalse(tags_path.exists())

    def test_malformed_or_non_list_api_response_fails_closed(self):
        for payload in ["not json", '{"message":"ok"}']:
            with self.subTest(payload=payload):
                runner = unittest.mock.Mock(
                    return_value=subprocess.CompletedProcess([], 0, payload, "")
                )
                with tempfile.TemporaryDirectory() as temp, patch.dict(
                    os.environ, {"GH_TOKEN": "test-only-token"}
                ):
                    with self.assertRaises(RuntimeError):
                        fetch_release_history(
                            "toby-sym/streamspace",
                            Path(temp) / "releases.json",
                            Path(temp) / "tags.json",
                            runner,
                        )


if __name__ == "__main__":
    unittest.main()
