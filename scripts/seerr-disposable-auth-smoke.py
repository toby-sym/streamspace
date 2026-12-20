#!/usr/bin/env python3
"""Verify disposable Seerr setup and per-user denial without metadata access."""

from __future__ import annotations

import json
import os
import re
import secrets
import shutil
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
SEERR_URL = f"http://seerr:{SEERR_PORT}"
PROBE_TIMEOUT_SECONDS = 90

NODE_PROBE_REQUEST = r"""
(async () => {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const request = JSON.parse(input);
  try {
    const response = await fetch(`http://seerr:5055${request.path}`, {
      method: request.method,
      headers: {
        accept: "application/json",
        ...(request.body ? { "content-type": "application/json" } : {}),
        ...(request.cookie ? { cookie: request.cookie } : {}),
        ...(request.extraHeaders || {}),
      },
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
      signal: AbortSignal.timeout(1800),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 1048576) throw new Error("response too large");
    let payload = null;
    try { payload = bytes.length ? JSON.parse(bytes.toString("utf8")) : null; } catch {}
    const setCookie = response.headers.get("set-cookie");
    process.stdout.write(JSON.stringify({ status: response.status, payload, setCookies: setCookie ? [setCookie] : [] }));
  } catch {
    process.stdout.write(JSON.stringify({ transportError: true }));
    process.exitCode = 2;
  }
})().catch(() => {
  process.stdout.write(JSON.stringify({ transportError: true }));
  process.exitCode = 2;
});
"""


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
    probe_container: str | None = None,
) -> tuple[int, Any, list[str]]:
    if probe_container:
        request = {
            "path": path,
            "method": method,
            "body": body,
            "cookie": cookie,
            "extraHeaders": extra_headers or {},
        }
        try:
            result = subprocess.run(
                ["docker", "exec", "-i", probe_container, "node", "-e", NODE_PROBE_REQUEST],
                input=json.dumps(request),
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            raise RuntimeError("Disposable network probe did not return") from None
        if result.returncode not in (0, 2):
            raise RuntimeError("Disposable network probe could not reach Seerr")
        try:
            payload = json.loads(result.stdout)
        except json.JSONDecodeError:
            raise RuntimeError("Disposable network probe returned invalid data") from None
        if not isinstance(payload, dict):
            raise RuntimeError("Disposable network probe returned invalid data")
        if payload.get("transportError"):
            raise ConnectionError("Disposable network probe got no HTTP response")
        return payload["status"], payload.get("payload"), payload.get("setCookies", [])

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


def wait_for_seerr(probe_container: str, timeout: int = PROBE_TIMEOUT_SECONDS) -> None:
    deadline = time.monotonic() + timeout
    last_status: int | None = None
    while time.monotonic() < deadline:
        try:
            status, payload, _ = json_request(
                SEERR_URL,
                "/api/v1/status?checkUpdateAvailable=false",
                probe_container=probe_container,
            )
            last_status = status
            if (
                status == 200
                and isinstance(payload, dict)
                and isinstance(payload.get("version"), str)
                and isinstance(payload.get("commitTag"), str)
            ):
                return
        except (ConnectionError, RuntimeError):
            pass
        time.sleep(2)
    detail = f"last HTTP status {last_status}" if last_status is not None else "no HTTP response"
    raise RuntimeError(f"Disposable Seerr did not become ready from its internal probe ({detail})")


def sanitized_startup_diagnostics(container: str) -> None:
    state_result = subprocess.run(
        [
            "docker",
            "inspect",
            "--format",
            "{{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} error={{.State.Error}}",
            container,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    state = state_result.stdout.strip()[:500] if state_result.returncode == 0 else "unavailable"
    print(f"Sanitized disposable container state ({container}): {state}")

    logs = subprocess.run(
        ["docker", "logs", "--tail", "25", container],
        capture_output=True,
        text=True,
        check=False,
    )
    if logs.returncode != 0:
        print(f"Sanitized disposable startup log tail ({container}): unavailable")
        return
    lines = (logs.stdout + logs.stderr).splitlines()[-25:]
    sensitive = re.compile(
        r"(?i)(authorization|cookie|access[_ -]?token|api[_ -]?key|password|secret)"
    )
    safe_lines = []
    for line in lines:
        if sensitive.search(line):
            safe_lines.append("[redacted sensitive startup log line]")
        else:
            safe_lines.append(re.sub(r"https?://[^\s\"']+", "[URL redacted]", line)[:300])
    print(f"Sanitized disposable startup log tail ({container}):")
    for line in safe_lines:
        print(line)


def api_cookie(
    base_url: str,
    path: str,
    cookie: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    expected_status: int = 200,
    probe_container: str | None = None,
) -> Any:
    status, payload, _ = json_request(
        base_url,
        path,
        method=method,
        body=body,
        cookie=cookie,
        probe_container=probe_container,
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
    seerr_url: str,
    probe_container: str,
    owner_cookie: str,
    email: str,
    username: str,
    permissions: int,
) -> tuple[int, str]:
    password = secrets.token_urlsafe(24)
    user = api_cookie(
        seerr_url,
        "/api/v1/user",
        owner_cookie,
        method="POST",
        body={"email": email, "username": username, "password": password},
        expected_status=201,
        probe_container=probe_container,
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
        probe_container=probe_container,
    )
    status, signed_in, set_cookies = json_request(
        seerr_url,
        "/api/v1/auth/local",
        method="POST",
        body={"email": email, "password": password},
        probe_container=probe_container,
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
    probe = f"streamspace-seerr-probe-{run_id}"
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
        docker(
            "run",
            "--detach",
            "--name",
            seerr,
            "--network",
            internal,
            "--network-alias",
            "seerr",
            "--env",
            "TZ=Etc/UTC",
            "--volume",
            f"{seerr_config}:/app/config",
            SEERR_IMAGE,
        )
        bindings = docker("inspect", "--format", "{{json .HostConfig.PortBindings}}", seerr)
        if bindings not in ("null", "{}"):
            raise RuntimeError("Disposable Seerr unexpectedly has host port bindings")
        containers.append(probe)
        docker(
            "run",
            "--detach",
            "--name",
            probe,
            "--network",
            internal,
            "--entrypoint",
            "node",
            SEERR_IMAGE,
            "-e",
            "setInterval(() => {}, 60000)",
        )
        wait_for_seerr(probe)

        # Use the supported Seerr/Jellyfin owner sign-in, not an API key.
        status, owner, set_cookies = json_request(
            SEERR_URL,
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
            probe_container=probe,
        )
        if status != 200 or not isinstance(owner, dict) or owner.get("permissions") != 2:
            raise RuntimeError("Seerr did not create the disposable Jellyfin owner")
        owner_cookie = session_cookie(set_cookies)

        # The real Seerr container is isolated from the public network, and no
        # search or permitted request is sent. Only the permission-denied POST
        # below is allowed to reach Seerr's request route.
        unauthed, _, _ = json_request(
            SEERR_URL, "/api/v1/user", probe_container=probe
        )
        if unauthed not in (401, 403):
            raise RuntimeError("Seerr did not deny an unauthenticated user-list request")

        denied_id, denied_cookie = create_local_user(
            SEERR_URL,
            probe,
            owner_cookie,
            "profile-denied@example.test",
            "streamspace-profile-denied",
            permissions=0,
        )
        request_id, request_cookie = create_local_user(
            SEERR_URL,
            probe,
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
            me = api_cookie(
                SEERR_URL, "/api/v1/auth/me", cookie, probe_container=probe
            )
            if me.get("id") != seerr_user_id or me.get("permissions") != expected_permissions:
                raise RuntimeError("Seerr profile mapping returned the wrong user or permissions")
            own_requests = api_cookie(
                SEERR_URL,
                "/api/v1/request?take=10&skip=0&filter=all",
                cookie,
                probe_container=probe,
            )
            if not isinstance(own_requests, dict) or not isinstance(own_requests.get("results"), list):
                raise RuntimeError("Seerr did not return the mapped user's request list")

        cross_status, _, _ = json_request(
            SEERR_URL,
            f"/api/v1/request?requestedBy={request_id}&take=10&skip=0",
            cookie=denied_cookie,
            probe_container=probe,
        )
        if cross_status != 403:
            raise RuntimeError("Seerr did not deny cross-user request-list access")

        denied_status, _, _ = json_request(
            SEERR_URL,
            "/api/v1/request",
            method="POST",
            body={"mediaType": "movie", "mediaId": 1, "is4k": False},
            cookie=denied_cookie,
            probe_container=probe,
        )
        if denied_status != 403:
            raise RuntimeError("Seerr did not deny the no-permission request before metadata lookup")

        for container in (seerr, probe):
            attached_networks = set(
                docker(
                    "inspect",
                    "--format",
                    "{{range $name, $network := .NetworkSettings.Networks}}{{$name}} {{end}}",
                    container,
                ).split()
            )
            if attached_networks != {internal}:
                raise RuntimeError("Disposable Seerr or its probe was attached to a non-private network")
            bindings = docker(
                "inspect", "--format", "{{json .HostConfig.PortBindings}}", container
            )
            if bindings not in ("null", "{}"):
                raise RuntimeError("Disposable Seerr or its probe unexpectedly has host port bindings")

        docker("stop", seerr)
        try:
            json_request(
                SEERR_URL,
                "/api/v1/status?checkUpdateAvailable=false",
                probe_container=probe,
            )
        except ConnectionError:
            print("Seerr unavailable check passed without printing session data.")
        else:
            raise RuntimeError("Seerr remained reachable after its disposable container stopped")

        print(
            "Seerr smoke passed: supported Jellyfin owner setup, two profile-mapped local sessions, correct per-user permissions, own request lists, cross-user denial, request-permission denial before metadata lookup, and private unavailable behavior."
        )
    except Exception:
        for container in (seerr, probe):
            if container in containers:
                sanitized_startup_diagnostics(container)
        raise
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
