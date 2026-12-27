#!/usr/bin/env python3
"""Validate the default Coolify media-stack Compose without starting images."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROOT_COMPOSE = ROOT / "compose.yaml"
MEDIA_STACK = ROOT / "compose.coolify.media-trial.yaml"
BASELINE = ROOT / "compose.coolify.yaml"
EXPECTED_MEDIA = {
    "jellyfin": "docker.io/jellyfin/jellyfin:12.4@sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771",
    "seerr": "ghcr.io/seerr-team/seerr:v3.5.2@sha256:aadee014b40e28cf9aa4928bc9d1183a6eb08f8c44d543cddc9efdcb16549be2",
    "sonarr": "lscr.io/linuxserver/sonarr:version-4.0.20.3014@sha256:cc6192b35a9e29b784f7ea5f5d0aed048efbecc31289283c502814c51cb56ec7",
    "radarr": "lscr.io/linuxserver/radarr:version-7.0.3.10918@sha256:07d984c203ea7f124d7382cf8155b3a84737f2d7877447259c9d20b69702d994",
}
CORE_SERVICES = {"postgres", "server", "web"}


JELLYFIN_SETTINGS = (
    "STREAMSPACE_JELLYFIN_URL",
    "STREAMSPACE_JELLYFIN_LIBRARY_ID",
    "STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON",
    "STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP",
)
SEERR_SETTINGS = (
    "STREAMSPACE_SEERR_URL",
    "STREAMSPACE_SEERR_REQUESTS_ENABLED",
    "STREAMSPACE_SEERR_ALLOW_PRIVATE_COMPOSE_HTTP",
)

PRIVATE_INGRESS_SETTINGS = (
    "STREAMSPACE_PRIVATE_INGRESS_HOST",
    "STREAMSPACE_PRIVATE_INGRESS_PORT",
)


def compose_config(path: Path | str, overrides: dict[str, str] | None = None) -> dict:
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
            "STREAMSPACE_JELLYFIN_URL": "",
            "STREAMSPACE_JELLYFIN_LIBRARY_ID": "",
            "STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON": "",
            "STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP": "false",
            "STREAMSPACE_SEERR_URL": "",
            "STREAMSPACE_SEERR_REQUESTS_ENABLED": "false",
            "STREAMSPACE_SEERR_ALLOW_PRIVATE_COMPOSE_HTTP": "false",
        }
    )
    if overrides:
        environment.update(overrides)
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
        cls.trial = compose_config(ROOT_COMPOSE)
        # The alternate file keeps a configurable source for disposable use;
        # normalize it to the Coolify host's literal path for comparison.
        cls.media_stack = compose_config(MEDIA_STACK, {"STREAMSPACE_MEDIA_ROOT": "/srv/streamspace-media"})
        cls.default = compose_config(BASELINE)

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

    def app_service_without_jellyfin_passthrough(self, services: dict, name: str) -> dict:
        service = dict(services[name])
        environment = dict(service.get("environment", {}))
        for key in (*JELLYFIN_SETTINGS, *SEERR_SETTINGS, *PRIVATE_INGRESS_SETTINGS):
            environment.pop(key, None)
        service["environment"] = environment
        if name == "web":
            service["build"] = dict(service["build"])
            build_args = dict(service["build"].get("args", {}))
            build_args.pop("STREAMSPACE_PRIVATE_JELLYFIN_PLAYBACK", None)
            service["build"]["args"] = build_args
        if name == "server":
            service["expose"] = [port for port in service.get("expose", []) if port != "3101"]
        return service

    def test_core_app_database_services_preserve_release_compose(self):
        for service in CORE_SERVICES:
            with self.subTest(service=service):
                self.assertEqual(
                    self.app_service_without_jellyfin_passthrough(self.trial["services"], service),
                    self.app_service_without_jellyfin_passthrough(self.release["services"], service),
                )
        self.assertEqual(self.trial["volumes"]["streamspace-postgres"], self.release["volumes"]["streamspace-postgres"])

    def test_root_compose_matches_reviewed_stack_with_safe_literal_bind_source(self):
        self.assertEqual(self.trial, self.media_stack)
        root_source_lines = [
            line.strip()
            for line in ROOT_COMPOSE.read_text().splitlines()
            if line.strip().startswith("source:")
        ]
        self.assertEqual(root_source_lines, ["source: /srv/streamspace-media"] * 3)
        self.assertNotIn("${", "\n".join(root_source_lines))
        portable_source_lines = [
            line.strip()
            for line in MEDIA_STACK.read_text().splitlines()
            if line.strip().startswith("source:")
        ]
        self.assertEqual(len(portable_source_lines), 3)
        self.assertTrue(all("${STREAMSPACE_MEDIA_ROOT:" in line for line in portable_source_lines))

    def test_default_development_compose_does_not_start_media_services(self):
        self.assertEqual(set(self.default["services"]), CORE_SERVICES)
        for service in CORE_SERVICES:
            with self.subTest(service=service):
                self.assertEqual(
                    self.app_service_without_jellyfin_passthrough(self.default["services"], service),
                    self.app_service_without_jellyfin_passthrough(self.trial["services"], service),
                )

    def test_jellyfin_settings_are_empty_and_disabled_by_default(self):
        server_environment = self.trial["services"]["server"]["environment"]
        self.assertEqual(server_environment["STREAMSPACE_JELLYFIN_URL"], "")
        self.assertEqual(server_environment["STREAMSPACE_JELLYFIN_LIBRARY_ID"], "")
        self.assertEqual(server_environment["STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON"], "")
        self.assertEqual(server_environment["STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP"], "false")

    def test_seerr_account_links_and_requests_are_off_by_default(self):
        server_environment = self.trial["services"]["server"]["environment"]
        self.assertEqual(server_environment["STREAMSPACE_SEERR_URL"], "")
        self.assertEqual(server_environment["STREAMSPACE_SEERR_REQUESTS_ENABLED"], "false")
        self.assertEqual(server_environment["STREAMSPACE_SEERR_ALLOW_PRIVATE_COMPOSE_HTTP"], "false")

    def test_seerr_placeholders_reach_only_the_server_when_explicitly_enabled(self):
        placeholders = {
            "STREAMSPACE_SEERR_URL": "http://seerr:5055",
            "STREAMSPACE_SEERR_REQUESTS_ENABLED": "true",
            "STREAMSPACE_SEERR_ALLOW_PRIVATE_COMPOSE_HTTP": "true",
        }
        rendered = compose_config(ROOT_COMPOSE, placeholders)
        server_environment = rendered["services"]["server"]["environment"]
        for key, value in placeholders.items():
            self.assertEqual(server_environment[key], value)
        for name, service in rendered["services"].items():
            if name != "server":
                for key in SEERR_SETTINGS:
                    self.assertNotIn(key, service.get("environment", {}))

    def test_private_playback_is_off_by_default_and_private_bind_is_server_only(self):
        server_environment = self.trial["services"]["server"]["environment"]
        self.assertEqual(server_environment["STREAMSPACE_PRIVATE_INGRESS_HOST"], "")
        self.assertEqual(server_environment["STREAMSPACE_PRIVATE_INGRESS_PORT"], "")
        self.assertIn("3101", self.trial["services"]["server"]["expose"])
        self.assertEqual(
            self.trial["services"]["web"]["build"]["args"]["STREAMSPACE_PRIVATE_JELLYFIN_PLAYBACK"],
            "false",
        )
        for name, service in self.trial["services"].items():
            if name == "server":
                continue
            environment = service.get("environment", {})
            for key in PRIVATE_INGRESS_SETTINGS:
                self.assertNotIn(key, environment)

    def test_private_listener_and_ui_opt_in_are_explicit_and_scoped(self):
        overrides = {
            "STREAMSPACE_PRIVATE_INGRESS_HOST": "0.0.0.0",
            "STREAMSPACE_PRIVATE_INGRESS_PORT": "3101",
            "STREAMSPACE_PRIVATE_JELLYFIN_PLAYBACK": "true",
        }
        rendered = compose_config(ROOT_COMPOSE, overrides)
        server_environment = rendered["services"]["server"]["environment"]
        self.assertEqual(server_environment["STREAMSPACE_PRIVATE_INGRESS_HOST"], "0.0.0.0")
        self.assertEqual(server_environment["STREAMSPACE_PRIVATE_INGRESS_PORT"], "3101")
        self.assertEqual(
            rendered["services"]["web"]["build"]["args"]["STREAMSPACE_PRIVATE_JELLYFIN_PLAYBACK"],
            "true",
        )
        self.assertFalse(rendered["services"]["server"].get("ports"))
        for name, service in rendered["services"].items():
            if name != "server":
                environment = service.get("environment", {})
                for key in PRIVATE_INGRESS_SETTINGS:
                    self.assertNotIn(key, environment)

    def test_jellyfin_placeholders_reach_server_only(self):
        placeholders = {
            "STREAMSPACE_JELLYFIN_URL": "http://jellyfin:8096",
            "STREAMSPACE_JELLYFIN_LIBRARY_ID": "library-placeholder",
            "STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON": (
                '{"00000000-0000-4000-8000-000000000001":'
                '{"userId":"user-placeholder","accessToken":"fixture-token-placeholder-only"} }'
            ),
            "STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP": "true",
        }
        rendered = compose_config(ROOT_COMPOSE, placeholders)
        server_environment = rendered["services"]["server"]["environment"]
        for key, value in placeholders.items():
            with self.subTest(setting=key):
                self.assertEqual(server_environment[key], value)
        for name, service in rendered["services"].items():
            if name == "server":
                continue
            service_environment = service.get("environment", {})
            for key in JELLYFIN_SETTINGS:
                with self.subTest(service=name, setting=key):
                    self.assertNotIn(key, service_environment)
            self.assertNotIn(
                placeholders["STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON"],
                json.dumps(service),
            )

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
            self.assertEqual(media_mount["source"], "/srv/streamspace-media")
            self.assertTrue(media_mount["read_only"])
            # Compose normalizes the explicit false to its zero value in JSON.
            # Keep the source declaration checked so a missing mount cannot be
            # silently converted back to Compose's default create-host-path.
            self.assertEqual(ROOT_COMPOSE.read_text().count("        create_host_path: false"), 3)
        self.assertNotIn("streamspace-postgres", expected_volumes)


if __name__ == "__main__":
    unittest.main(verbosity=2)
