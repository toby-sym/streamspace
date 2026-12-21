#!/usr/bin/env python3
"""Validate the opt-in media Compose file without pulling or starting images."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TRIAL = ROOT / "compose.coolify.media-trial.yaml"
EXPECTED_MEDIA = {
    "jellyfin": "docker.io/jellyfin/jellyfin:12.4@sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771",
    "seerr": "ghcr.io/seerr-team/seerr:v3.5.2@sha256:aadee014b40e28cf9aa4928bc9d1183a6eb08f8c44d543cddc9efdcb16549be2",
    "sonarr": "lscr.io/linuxserver/sonarr:version-4.0.20.3014@sha256:cc6192b35a9e29b784f7ea5f5d0aed048efbecc31289283c502814c51cb56ec7",
    "radarr": "lscr.io/linuxserver/radarr:version-7.0.3.10918@sha256:07d984c203ea7f124d7382cf8155b3a84737f2d7877447259c9d20b69702d994",
}
CORE_SERVICES = {"postgres", "server", "web"}


def compose_config(path: Path | str) -> dict:
    # Disposable values exist only in this child process and parsed output.
    environment = os.environ.copy()
    environment.update(
        {
            "POSTGRES_PASSWORD": "compose-test-not-a-secret",
            "BETTER_AUTH_SECRET": "compose-test-not-a-secret",
            "ADDON_ENCRYPTION_KEY": "compose-test-not-a-secret",
            "CONDUIT_URL": "https://streamspace.example.invalid",
            "CONDUIT_BOOTSTRAP_MODE": "manual",
            "STREAMSPACE_MEDIA_ROOT": "/tmp/streamspace-media-fixture",
            "STREAMSPACE_MEDIA_UID": "1000",
            "STREAMSPACE_MEDIA_GID": "1000",
        }
    )
    is_stdin = isinstance(path, str)
    result = subprocess.run(
        ["docker", "compose", "--env-file", "/dev/null", "-f", "-" if is_stdin else str(path), "config", "--format", "json"],
        cwd=ROOT,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
        input=path if is_stdin else None,
    )
    return json.loads(result.stdout)


class CoolifyMediaTrialComposeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="streamspace-compose-test-")
        cls.media_root = Path(cls.temp.name) / "media"
        cls.media_root.mkdir()
        cls.trial = compose_config(TRIAL)
        cls.default = compose_config(ROOT / "compose.coolify.yaml")

        # Compare the application/database services with the exact release file
        # without modifying or checking out any repository refs.
        release_yaml = subprocess.run(
            ["git", "show", "origin/release:compose.yaml"],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        ).stdout
        cls.release = compose_config(release_yaml)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_core_app_database_services_match_release_compose(self):
        for service in CORE_SERVICES:
            with self.subTest(service=service):
                self.assertEqual(self.trial["services"][service], self.release["services"][service])
        self.assertEqual(self.trial["volumes"]["streamspace-postgres"], self.release["volumes"]["streamspace-postgres"])

    def test_default_development_compose_does_not_start_media_services(self):
        self.assertEqual(set(self.default["services"]), CORE_SERVICES)
        for service in CORE_SERVICES:
            with self.subTest(service=service):
                self.assertEqual(self.default["services"][service], self.trial["services"][service])

    def test_optional_service_images_are_exact_digest_pins(self):
        for service, image in EXPECTED_MEDIA.items():
            with self.subTest(service=service):
                self.assertEqual(self.trial["services"][service]["image"], image)

    def test_no_service_publishes_a_host_port(self):
        for name, service in self.trial["services"].items():
            with self.subTest(service=name):
                self.assertFalse(service.get("ports"), f"{name} must not publish a host port")

    def test_app_startup_does_not_depend_on_optional_media_services(self):
        self.assertEqual(self.trial["services"]["server"]["depends_on"]["postgres"]["condition"], "service_healthy")
        self.assertEqual(self.trial["services"]["web"]["depends_on"]["server"]["condition"], "service_healthy")
        for name in EXPECTED_MEDIA:
            self.assertNotIn("depends_on", self.trial["services"][name])

    def test_media_storage_is_separate_and_read_only(self):
        expected_volumes = {
            "streamspace-jellyfin-config",
            "streamspace-jellyfin-cache",
            "streamspace-seerr-config",
            "streamspace-sonarr-config",
            "streamspace-radarr-config",
        }
        self.assertTrue(expected_volumes.issubset(self.trial["volumes"]))
        for name in ("jellyfin", "sonarr", "radarr"):
            media_mount = next(m for m in self.trial["services"][name]["volumes"] if m["target"] == "/media")
            self.assertEqual(media_mount["type"], "bind")
            self.assertTrue(media_mount["read_only"])
            # Compose normalizes the explicit false to its zero value in JSON.
            # Keep the source declaration checked so a missing mount cannot be
            # silently converted back to Compose's default create-host-path.
            self.assertEqual(TRIAL.read_text().count("        create_host_path: false"), 3)
        self.assertNotIn("streamspace-postgres", expected_volumes)


if __name__ == "__main__":
    unittest.main(verbosity=2)
