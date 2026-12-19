import unittest

from scripts.android_release_version import resolve_release_version


SHA = "a" * 40
OTHER_SHA = "b" * 40


def release(tag, sha, *, draft=False, version=None, version_code=None, source_run_id=None):
    body = f"Source commit: {sha}\nVersion name: {version}\nAndroid version code: {version_code}\n"
    if source_run_id is not None:
        body += f"Workflow run ID: {source_run_id}\n"
    return {"tag_name": tag, "body": body, "draft": draft}


class AndroidReleaseVersionTests(unittest.TestCase):
    def test_first_new_automatic_release_is_patch_after_existing_release(self):
        result = resolve_release_version(
            [{"tag_name": "android/v0.1.0", "body": "legacy release", "draft": False}],
            ["refs/tags/android/v0.1.0"],
            SHA,
            "",
            2,
        )
        self.assertEqual(result["tag"], "android/v0.1.1")
        self.assertEqual(result["version_code"], 1_000_002)
        self.assertFalse(result["already_published"])

    def test_github_matching_ref_objects_count_toward_next_version(self):
        result = resolve_release_version(
            [],
            [{"ref": "refs/tags/android/v0.1.0", "object": {"type": "commit"}}],
            SHA,
            "",
            2,
        )
        self.assertEqual(result["tag"], "android/v0.1.1")

    def test_unsupported_github_tag_ref_shape_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "unsupported shape"):
            resolve_release_version([], [{"name": "refs/tags/android/v0.1.0"}], SHA, "", 2)

    def test_explicit_version_must_be_valid_and_increase(self):
        existing = [{"tag_name": "android/v0.1.0", "body": "legacy release", "draft": False}]
        result = resolve_release_version(existing, [], SHA, "0.2.0", 3)
        self.assertEqual(result["version"], "0.2.0")
        with self.assertRaisesRegex(ValueError, "greater than"):
            resolve_release_version(existing, [], SHA, "0.1.0", 3)
        with self.assertRaisesRegex(ValueError, "expected X.Y.Z"):
            resolve_release_version(existing, [], SHA, "0.1", 3)

    def test_same_published_sha_is_idempotent(self):
        result = resolve_release_version(
            [release("android/v0.1.1", SHA, version="0.1.1", version_code=1_000_002)],
            [],
            SHA,
            "",
            99,
        )
        self.assertTrue(result["already_published"])
        self.assertFalse(result["resume_draft"])
        self.assertEqual(result["version_code"], 1_000_002)

    def test_same_draft_sha_resumes_existing_immutable_version(self):
        result = resolve_release_version(
            [release("android/v0.1.1", SHA, draft=True, version="0.1.1", version_code=1_000_002, source_run_id=42)],
            [],
            SHA,
            "",
            99,
        )
        self.assertFalse(result["already_published"])
        self.assertTrue(result["resume_draft"])
        self.assertEqual(result["source_run_id"], 42)

    def test_distinct_sha_never_reuses_existing_draft_tag(self):
        draft = release("android/v0.1.1", SHA, draft=True, version="0.1.1", version_code=1_000_002)
        result = resolve_release_version([draft], [], OTHER_SHA, "", 3)
        self.assertEqual(result["tag"], "android/v0.1.2")

    def test_version_code_is_monotonic_and_within_android_limit(self):
        with self.assertRaisesRegex(ValueError, "monotonic"):
            resolve_release_version([], [], SHA, "", 1)
        with self.assertRaisesRegex(ValueError, "monotonic"):
            resolve_release_version([], [], SHA, "", 2_100_000_001)


if __name__ == "__main__":
    unittest.main()
