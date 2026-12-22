#!/usr/bin/env python3
"""Read-only guard for a Coolify Compose switch that must reuse one Postgres volume."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

DATA_TARGET = "/var/lib/postgresql/data"
PROJECT_LABEL = "com.docker.compose.project"
SERVICE_LABEL = "com.docker.compose.service"


class PreflightError(RuntimeError):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise PreflightError(message)


def postgres_data_volume(container: dict) -> str:
    mounts = [
        mount
        for mount in container.get("Mounts", [])
        if mount.get("Destination") == DATA_TARGET
    ]
    require(
        len(mounts) == 1 and mounts[0].get("Type") == "volume",
        "Current Postgres must have exactly one named volume mounted at its data directory.",
    )
    name = mounts[0].get("Name")
    require(isinstance(name, str) and bool(name), "Current Postgres data volume name is missing.")
    return name


def candidate_data_volume(config: dict, project: str) -> str:
    services = config.get("services", {})
    require(isinstance(services, dict) and isinstance(services.get("postgres"), dict),
            "Candidate Compose must define a postgres service.")
    mounts = [
        mount
        for mount in services["postgres"].get("volumes", [])
        if isinstance(mount, dict) and mount.get("target") == DATA_TARGET
    ]
    require(
        len(mounts) == 1 and mounts[0].get("type", "volume") == "volume",
        "Candidate Postgres must use exactly one named volume at its data directory.",
    )
    source = mounts[0].get("source")
    volumes = config.get("volumes", {})
    require(isinstance(source, str) and bool(source), "Candidate Postgres mount does not identify a named volume.")
    require(isinstance(volumes, dict), "Candidate Postgres volume definition is unresolved.")
    definition = volumes.get(source)
    require(isinstance(definition, dict), "Candidate Postgres volume definition is missing.")
    name = definition.get("name") or f"{project}_{source}"
    require(isinstance(name, str) and bool(name), "Candidate Postgres volume name is unresolved.")
    return name


def validate_handoff(
    container_id: str,
    container: dict,
    project_container_ids: list[str],
    config: dict,
    existing_volume_names: set[str],
) -> None:
    labels = container.get("Config", {}).get("Labels") or {}
    project = labels.get(PROJECT_LABEL)
    require(container.get("State", {}).get("Status") == "running", "Current Postgres container is not running.")
    require(labels.get(SERVICE_LABEL) == "postgres", "Selected container is not the Compose postgres service.")
    require(isinstance(project, str) and bool(project), "Current Postgres has no Compose project label.")
    exact_ids = [item for item in project_container_ids if item]
    full_id = container.get("Id") or container_id
    matching_ids = [
        item for item in exact_ids if full_id.startswith(item) or item.startswith(full_id)
    ]
    require(
        len(exact_ids) == 1 and len(matching_ids) == 1,
        "Postgres container selection is ambiguous; exactly one container must match this Compose project.",
    )
    current_volume = postgres_data_volume(container)
    candidate_volume = candidate_data_volume(config, project)
    require(
        candidate_volume in existing_volume_names,
        "Candidate Postgres volume does not already exist; refusing to create or switch to a new volume.",
    )
    require(
        candidate_volume == current_volume,
        "Candidate Compose resolves to a different Postgres volume; refusing the handoff.",
    )


def docker_json(args: list[str], label: str) -> object:
    result = subprocess.run(["docker", *args], check=False, capture_output=True, text=True)
    if result.returncode != 0:
        raise PreflightError(f"{label} failed; command output is omitted to protect Compose values.")
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise PreflightError(f"{label} returned invalid JSON.") from error


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--current-container", required=True, help="ID of the currently running Compose postgres container")
    parser.add_argument("--candidate", required=True, type=Path, help="Candidate Compose YAML")
    parser.add_argument("--env-file", type=Path, help="Existing Compose interpolation file; its contents are never printed")
    args = parser.parse_args()

    require(args.candidate.is_file(), "Candidate Compose file is not readable.")
    selected = docker_json(["inspect", args.current_container], "Current Postgres inspection")
    require(isinstance(selected, list) and len(selected) == 1, "Current Postgres inspection was ambiguous.")
    container = selected[0]
    labels = container.get("Config", {}).get("Labels") or {}
    project = labels.get(PROJECT_LABEL)
    require(isinstance(project, str) and bool(project), "Current Postgres has no Compose project label.")

    project_containers = subprocess.run(
        [
            "docker",
            "ps",
            "--all",
            "--quiet",
            "--filter",
            f"label={PROJECT_LABEL}={project}",
            "--filter",
            f"label={SERVICE_LABEL}=postgres",
        ],
        check=False,
        capture_output=True,
        text=True,
    )
    if project_containers.returncode != 0:
        raise PreflightError("Postgres project lookup failed; command output is omitted.")

    compose_args = ["compose", "--project-name", project]
    if args.env_file is not None:
        require(args.env_file.is_file(), "Compose interpolation file is not readable.")
        compose_args.extend(["--env-file", str(args.env_file)])
    compose_args.extend(["-f", str(args.candidate), "config", "--format", "json"])
    rendered = docker_json(compose_args, "Candidate Compose validation")
    require(isinstance(rendered, dict), "Candidate Compose output was not an object.")

    candidate_name = candidate_data_volume(rendered, project)
    volume_result = subprocess.run(
        ["docker", "volume", "inspect", candidate_name],
        check=False,
        capture_output=True,
        text=True,
    )
    existing_names: set[str] = set()
    if volume_result.returncode == 0:
        try:
            inspected = json.loads(volume_result.stdout)
            existing_names = {
                item.get("Name")
                for item in inspected
                if isinstance(item, dict) and isinstance(item.get("Name"), str)
            }
        except json.JSONDecodeError:
            raise PreflightError("Candidate volume inspection returned invalid JSON.")

    validate_handoff(
        args.current_container,
        container,
        project_containers.stdout.splitlines(),
        rendered,
        existing_names,
    )
    print("PASS: current and candidate Compose resolve to the same existing Postgres data volume; no resources were changed.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except PreflightError as error:
        print(f"REFUSED: {error}", file=sys.stderr)
        sys.exit(1)
