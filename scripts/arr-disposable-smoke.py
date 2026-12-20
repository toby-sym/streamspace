#!/usr/bin/env python3
"""Smoke-test disposable, private Sonarr/Radarr APIs without content sources."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any


SERVICES = (
    {
        "name": "Sonarr",
        "container_port": 8989,
        "image": "lscr.io/linuxserver/sonarr@sha256:cc6192b35a9e29b784f7ea5f5d0aed048efbecc31289283c502814c51cb56ec7",
    },
    {
        "name": "Radarr",
        "container_port": 7878,
        "image": "lscr.io/linuxserver/radarr@sha256:07d984c203ea7f124d7382cf8155b3a84737f2d7877447259c9d20b69702d994",
    },
)


def docker(*args: str) -> str:
    result = subprocess.run(
        ["docker", *args], capture_output=True, check=True, text=True
    )
    return result.stdout.strip()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(
        self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str
    ) -> None:
        return None


def http_status(url: str, api_key: str | None = None, timeout: float = 3) -> int:
    headers = {"Accept": "application/json"}
    if api_key:
        headers["X-Api-Key"] = api_key
    request = urllib.request.Request(url, headers=headers)
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}), NoRedirect()
    )
    try:
        with opener.open(request, timeout=timeout) as response:
            response.read(1024)
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def api_json(
    base_url: str,
    path: str,
    api_key: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
) -> Any:
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": "application/json", "X-Api-Key": api_key}
    if body is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(
        f"{base_url}/api/v3/{path}", data=data, headers=headers, method=method
    )
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request, timeout=8) as response:
            payload = response.read(1_048_576 + 1)
            if len(payload) > 1_048_576:
                raise RuntimeError("Arr API response exceeded the smoke size limit")
            return json.loads(payload) if payload else None
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"Arr API returned HTTP {error.code}") from None
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        raise RuntimeError("Arr API request failed") from None


def wait_for_ping(base_url: str, label: str) -> None:
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        try:
            if http_status(f"{base_url}/ping") == 200:
                return
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(2)
    raise RuntimeError(f"{label} did not become ready")


def set_authentication(config_path: Path) -> str:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline and not config_path.is_file():
        time.sleep(1)
    if not config_path.is_file():
        raise RuntimeError("Arr did not create its disposable config")

    tree = ET.parse(config_path)
    root = tree.getroot()
    api_key = root.findtext("ApiKey")
    if not api_key:
        raise RuntimeError("Arr did not generate an API key")
    for key, value in (
        ("AuthenticationMethod", "Forms"),
        ("AuthenticationRequired", "Enabled"),
    ):
        element = root.find(key)
        if element is None:
            element = ET.SubElement(root, key)
        element.text = value
    tree.write(config_path, encoding="utf-8", xml_declaration=True)
    return api_key


def container_ip(container_name: str) -> str:
    ip = docker(
        "inspect",
        "--format",
        "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
        container_name,
    )
    if not ip:
        raise RuntimeError("Arr container has no private network address")
    return ip


def verify_service(
    service: dict[str, Any], root: Path, network: str, container: str
) -> str:
    label = service["name"]
    slug = label.lower()
    config_dir = root / slug / "config"
    library_dir = root / slug / "library"
    config_dir.mkdir(parents=True)
    library_dir.mkdir(parents=True)
    library_dir.chmod(0o777)

    docker(
        "run",
        "--detach",
        "--name",
        container,
        "--network",
        network,
        "--network-alias",
        slug,
        "--env",
        f"PUID={os.getuid()}",
        "--env",
        f"PGID={os.getgid()}",
        "--env",
        "TZ=Etc/UTC",
        "--volume",
        f"{config_dir}:/config",
        "--volume",
        f"{library_dir}:/fixture",
        service["image"],
    )

    base_url = f"http://{container_ip(container)}:{service['container_port']}"
    wait_for_ping(base_url, label)
    docker("stop", container)
    api_key = set_authentication(config_dir / "config.xml")
    docker("start", container)
    wait_for_ping(base_url, label)

    denied = http_status(f"{base_url}/api/v3/system/status")
    if denied not in (302, 401, 403):
        raise RuntimeError(f"{label} did not reject an unauthenticated API request")

    status = api_json(base_url, "system/status", api_key)
    if not isinstance(status, dict) or not isinstance(status.get("version"), str):
        raise RuntimeError(f"{label} authenticated status response was invalid")

    profiles = api_json(base_url, "qualityprofile", api_key)
    if not isinstance(profiles, list) or not profiles:
        raise RuntimeError(f"{label} quality profiles response was invalid")

    indexers = api_json(base_url, "indexer", api_key)
    download_clients = api_json(base_url, "downloadclient", api_key)
    if indexers != [] or download_clients != []:
        raise RuntimeError(f"{label} unexpectedly has content sources configured")

    expected_root = "/fixture/synthetic-empty-library"
    (library_dir / "synthetic-empty-library").mkdir(exist_ok=True)
    folders = api_json(base_url, "rootfolder", api_key)
    if not isinstance(folders, list):
        raise RuntimeError(f"{label} root folders response was invalid")
    if not any(
        folder.get("path") == expected_root
        for folder in folders
        if isinstance(folder, dict)
    ):
        api_json(
            base_url,
            "rootfolder",
            api_key,
            method="POST",
            body={"path": expected_root},
        )
    folders = api_json(base_url, "rootfolder", api_key)
    if not any(
        folder.get("path") == expected_root
        for folder in folders
        if isinstance(folder, dict)
    ):
        raise RuntimeError(f"{label} did not retain the synthetic root folder")

    print(
        f"{label}: authenticated API passed; {len(profiles)} profiles, synthetic root folder present, no indexers/download clients; missing-key request denied."
    )
    return api_key


def verify_unavailable(container: str, base_url: str, label: str, api_key: str) -> None:
    docker("stop", container)
    try:
        try:
            http_status(f"{base_url}/api/v3/system/status", api_key, timeout=2)
        except (urllib.error.URLError, TimeoutError):
            print(f"{label}: stopped-service check failed closed without printing credentials.")
        else:
            raise RuntimeError(f"{label} remained reachable after stop")
    finally:
        docker("start", container)
        wait_for_ping(base_url, label)


def main() -> None:
    run_id = uuid.uuid4().hex[:8]
    network = f"streamspace-arr-net-{run_id}"
    root = Path(tempfile.mkdtemp(prefix="streamspace-arr-smoke-"))
    containers: list[str] = []
    api_keys: list[str] = []
    try:
        docker("network", "create", "--driver", "bridge", "--internal", network)
        for service in SERVICES:
            container = f"streamspace-arr-{run_id}-{service['name'].lower()}"
            containers.append(container)
            api_keys.append(verify_service(service, root, network, container))
        for service, container, api_key in zip(
            SERVICES, containers, api_keys, strict=True
        ):
            base_url = f"http://{container_ip(container)}:{service['container_port']}"
            verify_unavailable(container, base_url, service["name"], api_key)
        print("Disposable Arr smoke passed; services had no published ports or outbound network.")
    finally:
        for container in containers:
            subprocess.run(["docker", "rm", "--force", container], capture_output=True, check=False)
        subprocess.run(["docker", "network", "rm", network], capture_output=True, check=False)
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError, OSError) as error:
        print(f"Disposable Arr smoke failed: {error}")
        raise SystemExit(1)
