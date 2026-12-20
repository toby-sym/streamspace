#!/usr/bin/env python3
"""Verify disposable Seerr setup and per-user denial without metadata access."""

from __future__ import annotations

import json
import os
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any


JELLYFIN_IMAGE = "jellyfin/jellyfin@sha256:aefb67e6a7ff1debdd154a78a7bbb780fd0c873d8639210a7f6a2016ad2b35db"
SEERR_IMAGE = "ghcr.io/seerr-team/seerr@sha256:aadee014b40e28cf9aa4928bc9d1183a6eb08f8c44d543cddc9efdcb16549be2"
JELLYFIN_PORT = 8096
SEERR_PORT = 5055


def docker(*args: str) -> str:
    result = subprocess.run(
        ["docker", *args], capture_output=True, check=True, text=True
    )
    return result.stdout.strip()


def container_ip(container: str, network: str) -> str:
    ip = docker(
        "inspect",
        "--format",
        f'{{{{(index .NetworkSettings.Networks "{network}").IPAddress}}}}',
        container,
    )
    if not ip or ip == "<no value>":
        raise RuntimeError("Disposable service did not join its private network")
    return ip


def loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def open_local(
    url: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    cookie: str | None = None,
    extra_headers: dict[str, str] | None = None,
    timeout: float = 5,
) -> tuple[int, bytes, list[str]]:
    headers = {"Accept": "application/json"}
    data = json.dumps(body).encode() if body is not None else None
    if body is not None:
        headers["Content-Type"] = "application/json"
    if cookie:
        headers["Cookie"] = cookie
    if extra_headers:
        headers.update(extra_headers)
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            return response.status, response.read(1_048_577), response.headers.get_all("Set-Cookie") or []
    except urllib.error.HTTPError as error:
        return error.code, error.read(4096), error.headers.get_all("Set-Cookie") or []


def json_request(
    base_url: str,
    path: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    cookie: str | None = None,
    extra_headers: dict[str, str] | None = None,
) -> tuple[int, Any, list[str]]:
    status, raw, set_cookies = open_local(
        f"{base_url}{path}",
        method=method,
        body=body,
        cookie=cookie,
        extra_headers=extra_headers,
    )
    if len(raw) > 1_048_576:
        raise RuntimeError("Disposable service response exceeded its size limit")
    try:
        return status, json.loads(raw) if raw else None, set_cookies
    except json.JSONDecodeError:
        return status, None, set_cookies


def session_cookie(set_cookies: list[str]) -> str:
    for value in set_cookies:
        pair = value.split(";", 1)[0]
        if pair.startswith("connect.sid="):
            return pair
    raise RuntimeError("Seerr sign-in did not return a session cookie")


def wait_for(base_url: str, path: str, label: str, timeout: int = 120) -> None:
    deadline = time.monotonic() + timeout
    last_status: int | None = None
    while time.monotonic() < deadline:
        try:
            status, _, _ = open_local(f"{base_url}{path}", timeout=2)
            last_status = status
            if status == 200:
                return
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(2)
    detail = f"last HTTP status {last_status}" if last_status is not None else "no HTTP response"
    raise RuntimeError(f"Disposable {label} did not become ready ({detail})")


def api_cookie(
    base_url: str,
    path: str,
    cookie: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    expected_status: int = 200,
) -> Any:
    status, payload, _ = json_request(
        base_url, path, method=method, body=body, cookie=cookie
    )
    if status != expected_status:
        raise RuntimeError(f"Seerr API {method} {path.split('?')[0]} returned HTTP {status}")
    return payload


def start_jellyfin(container: str, bridge: str, root: Path) -> str:
    config_dir = root / "jellyfin-config"
    cache_dir = root / "jellyfin-cache"
    config_dir.mkdir()
    cache_dir.mkdir()
    docker(
        "run",
        "--detach",
        "--name",
        container,
        "--network",
        bridge,
        "--network-alias",
        "jellyfin",
        "--user",
        f"{os.getuid()}:{os.getgid()}",
        "--volume",
        f"{config_dir}:/config",
        "--volume",
        f"{cache_dir}:/cache",
        JELLYFIN_IMAGE,
    )
    return f"http://{container_ip(container, bridge)}:{JELLYFIN_PORT}"


def configure_jellyfin(base_url: str) -> str:
    wait_for(base_url, "/Startup/User", "Jellyfin")
    password = secrets.token_urlsafe(24)
    status, _, _ = json_request(
        base_url,
        "/Startup/User",
        method="POST",
        body={"Name": "streamspace-smoke-owner", "Password": password},
    )
    if status not in (200, 204):
        raise RuntimeError(f"Jellyfin owner setup returned HTTP {status}")
    status, _, _ = json_request(base_url, "/Startup/Complete", method="POST", body={})
    if status not in (200, 204):
        raise RuntimeError(f"Jellyfin setup completion returned HTTP {status}")
    status, owner, _ = json_request(
        base_url,
        "/Users/AuthenticateByName",
        method="POST",
        body={"Username": "streamspace-smoke-owner", "Pw": password},
        extra_headers={
            "Authorization": 'MediaBrowser Client="Streamspace Smoke", '
            'Device="CI", DeviceId="streamspace-seerr-smoke", Version="1"'
        },
    )
    if status != 200 or not isinstance(owner, dict) or not owner.get("AccessToken"):
        raise RuntimeError("Disposable Jellyfin owner authentication failed")
    return password


def create_local_user(
    seerr_url: str, owner_cookie: str, email: str, username: str, permissions: int
) -> tuple[int, str]:
    password = secrets.token_urlsafe(24)
    user = api_cookie(
        seerr_url,
        "/api/v1/user",
        owner_cookie,
        method="POST",
        body={"email": email, "username": username, "password": password},
        expected_status=201,
    )
    if not isinstance(user, dict) or not isinstance(user.get("id"), int):
        raise RuntimeError("Seerr did not create the disposable local user")
    api_cookie(
        seerr_url,
        f"/api/v1/user/{user['id']}/settings/permissions",
        owner_cookie,
        method="POST",
        body={"permissions": permissions},
        expected_status=200,
    )
    status, signed_in, set_cookies = json_request(
        seerr_url,
        "/api/v1/auth/local",
        method="POST",
        body={"email": email, "password": password},
    )
    if status != 200 or not isinstance(signed_in, dict) or signed_in.get("id") != user["id"]:
        raise RuntimeError("Disposable Seerr local user sign-in failed")
    return user["id"], session_cookie(set_cookies)


def main() -> None:
    run_id = uuid.uuid4().hex[:8]
    bridge = f"streamspace-seerr-bridge-{run_id}"
    internal = f"streamspace-seerr-internal-{run_id}"
    jellyfin = f"streamspace-seerr-jellyfin-{run_id}"
    seerr = f"streamspace-seerr-{run_id}"
    root = Path(tempfile.mkdtemp(prefix="streamspace-seerr-smoke-"))
    containers: list[str] = []
    networks: list[str] = []
    try:
        docker("network", "create", bridge)
        networks.append(bridge)
        docker("network", "create", "--internal", internal)
        networks.append(internal)
        containers.append(jellyfin)
        jellyfin_url = start_jellyfin(jellyfin, bridge, root)
        # Jellyfin's normal first boot checks its plugin manifest. Seerr is
        # attached only to the internal network so its metadata client cannot
        # reach TMDB during this auth/permission-only smoke.
        docker("network", "connect", "--alias", "jellyfin", internal, jellyfin)
        jellyfin_owner_password = configure_jellyfin(jellyfin_url)

        seerr_config = root / "seerr-config"
        seerr_config.mkdir()
        subprocess.run(
            ["sudo", "-n", "chown", "-R", "1000:1000", str(seerr_config)],
            capture_output=True,
            check=True,
        )
        containers.append(seerr)
        seerr_host_port = loopback_port()
        docker(
            "run",
            "--detach",
            "--name",
            seerr,
            "--network",
            internal,
            "--network-alias",
            "seerr",
            "--publish",
            f"127.0.0.1:{seerr_host_port}:{SEERR_PORT}",
            "--env",
            "TZ=Etc/UTC",
            "--volume",
            f"{seerr_config}:/app/config",
            SEERR_IMAGE,
        )
        bindings = json.loads(
            docker("inspect", "--format", "{{json .HostConfig.PortBindings}}", seerr)
        )
        service_bindings = bindings.get(f"{SEERR_PORT}/tcp", []) if isinstance(bindings, dict) else []
        if service_bindings != [{"HostIp": "127.0.0.1", "HostPort": str(seerr_host_port)}]:
            raise RuntimeError("Disposable Seerr did not bind only to runner loopback")
        seerr_url = f"http://127.0.0.1:{seerr_host_port}"
        wait_for(seerr_url, "/api/v1/status", "Seerr")

        # Use the supported Seerr/Jellyfin owner sign-in, not an API key.
        status, owner, set_cookies = json_request(
            seerr_url,
            "/api/v1/auth/jellyfin",
            method="POST",
            body={
                "username": "streamspace-smoke-owner",
                "password": jellyfin_owner_password,
                "hostname": "jellyfin",
                "port": JELLYFIN_PORT,
                "urlBase": "",
                "useSsl": False,
                "email": "streamspace-owner@example.test",
                "serverType": 2,
            },
        )
        if status != 200 or not isinstance(owner, dict) or owner.get("permissions") != 2:
            raise RuntimeError("Seerr did not create the disposable Jellyfin owner")
        owner_cookie = session_cookie(set_cookies)

        # The real Seerr container is isolated from the public network, and no
        # search or permitted request is sent. Only the permission-denied POST
        # below is allowed to reach Seerr's request route.
        unauthed, _, _ = json_request(seerr_url, "/api/v1/user")
        if unauthed not in (401, 403):
            raise RuntimeError("Seerr did not deny an unauthenticated user-list request")

        denied_id, denied_cookie = create_local_user(
            seerr_url,
            owner_cookie,
            "profile-denied@example.test",
            "streamspace-profile-denied",
            permissions=0,
        )
        request_id, request_cookie = create_local_user(
            seerr_url,
            owner_cookie,
            "profile-request@example.test",
            "streamspace-profile-request",
            permissions=32,
        )
        profile_to_seerr = {
            "fixture-profile-denied": (denied_id, denied_cookie),
            "fixture-profile-request": (request_id, request_cookie),
        }

        for profile_id, expected_permissions in (
            ("fixture-profile-denied", 0),
            ("fixture-profile-request", 32),
        ):
            seerr_user_id, cookie = profile_to_seerr[profile_id]
            me = api_cookie(seerr_url, "/api/v1/auth/me", cookie)
            if me.get("id") != seerr_user_id or me.get("permissions") != expected_permissions:
                raise RuntimeError("Seerr profile mapping returned the wrong user or permissions")
            own_requests = api_cookie(
                seerr_url,
                "/api/v1/request?take=10&skip=0&filter=all",
                cookie,
            )
            if not isinstance(own_requests, dict) or not isinstance(own_requests.get("results"), list):
                raise RuntimeError("Seerr did not return the mapped user's request list")

        cross_status, _, _ = json_request(
            seerr_url,
            f"/api/v1/request?requestedBy={request_id}&take=10&skip=0",
            cookie=denied_cookie,
        )
        if cross_status != 403:
            raise RuntimeError("Seerr did not deny cross-user request-list access")

        denied_status, _, _ = json_request(
            seerr_url,
            "/api/v1/request",
            method="POST",
            body={"mediaType": "movie", "mediaId": 1, "is4k": False},
            cookie=denied_cookie,
        )
        if denied_status != 403:
            raise RuntimeError("Seerr did not deny the no-permission request before metadata lookup")

        attached_networks = docker(
            "inspect",
            "--format",
            "{{range $name, $network := .NetworkSettings.Networks}}{{$name}} {{end}}",
            seerr,
        ).split()
        if attached_networks != [internal]:
            raise RuntimeError("Disposable Seerr was attached to a non-private network")

        docker("stop", seerr)
        try:
            open_local(f"{seerr_url}/api/v1/status", timeout=2)
        except urllib.error.URLError:
            print("Seerr unavailable check passed without printing session data.")
        else:
            raise RuntimeError("Seerr remained reachable after its disposable container stopped")

        print(
            "Seerr smoke passed: supported Jellyfin owner setup, two profile-mapped local sessions, correct per-user permissions, own request lists, cross-user denial, request-permission denial before metadata lookup, and private unavailable behavior."
        )
    finally:
        for container in containers:
            subprocess.run(["docker", "rm", "--force", container], capture_output=True, check=False)
        for network in networks:
            subprocess.run(["docker", "network", "rm", network], capture_output=True, check=False)
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError, OSError) as error:
        print(f"Disposable Seerr auth smoke failed: {error}")
        raise SystemExit(1)
