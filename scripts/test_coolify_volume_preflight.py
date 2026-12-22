#!/usr/bin/env python3
"""Unit tests for the read-only Coolify Postgres volume preflight."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from preflight_coolify_volume_handoff import PreflightError, validate_handoff

PROJECT = "streamspace-disposable"
VOLUME = f"{PROJECT}_streamspace-postgres"
CONTAINER_ID = "container-current"
TARGET = "/var/lib/postgresql/data"


def current_container(volume: str = VOLUME) -> dict:
    return {
        "State": {"Status": "running"},
        "Config": {
            "Labels": {
                "com.docker.compose.project": PROJECT,
                "com.docker.compose.service": "postgres",
            }
        },
        "Mounts": [{"Type": "volume", "Name": volume, "Destination": TARGET}],
    }


def compose_config(volume_key: str = "streamspace-postgres", volume_name: str | None = VOLUME) -> dict:
    definition = {} if volume_name is None else {"name": volume_name}
    return {
        "services": {
            "postgres": {
                "volumes": [{"type": "volume", "source": volume_key, "target": TARGET}]
            }
        },
        "volumes": {volume_key: definition},
    }


class CoolifyVolumePreflightTests(unittest.TestCase):
    def validate(self, *, container=None, ids=None, config=None, existing=None):
        validate_handoff(
            CONTAINER_ID,
            current_container() if container is None else container,
            [CONTAINER_ID] if ids is None else ids,
            compose_config() if config is None else config,
            {VOLUME} if existing is None else existing,
        )

    def test_same_existing_volume_is_accepted(self):
        self.validate()

    def test_docker_short_id_matches_inspected_full_id(self):
        container = current_container()
        container["Id"] = "container-current-full"
        self.validate(container=container)

    def test_different_candidate_volume_is_refused(self):
        other_volume = f"{PROJECT}_streamspace-postgres-new"
        with self.assertRaisesRegex(PreflightError, "different Postgres volume"):
            self.validate(
                config=compose_config(volume_name=other_volume),
                existing={VOLUME, other_volume},
            )

    def test_new_candidate_volume_is_refused(self):
        with self.assertRaisesRegex(PreflightError, "does not already exist"):
            self.validate(
                config=compose_config(volume_name=f"{PROJECT}_streamspace-postgres-new"),
                existing={VOLUME},
            )

    def test_ambiguous_postgres_containers_are_refused(self):
        with self.assertRaisesRegex(PreflightError, "ambiguous"):
            self.validate(ids=[CONTAINER_ID, "container-stale"])

    def test_anonymous_candidate_volume_is_refused(self):
        with self.assertRaisesRegex(PreflightError, "named volume"):
            self.validate(config={
                "services": {"postgres": {"volumes": [{"type": "volume", "target": TARGET}]}},
                "volumes": {},
            })

    def test_bind_mount_is_refused(self):
        config = compose_config()
        config["services"]["postgres"]["volumes"][0]["type"] = "bind"
        with self.assertRaisesRegex(PreflightError, "named volume"):
            self.validate(config=config)

    def test_stopped_current_postgres_is_refused(self):
        stopped = current_container()
        stopped["State"]["Status"] = "exited"
        with self.assertRaisesRegex(PreflightError, "not running"):
            self.validate(container=stopped)


if __name__ == "__main__":
    unittest.main(verbosity=2)
