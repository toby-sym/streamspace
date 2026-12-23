#!/usr/bin/env python3
"""Verify disposable Seerr setup and per-user denial without metadata access."""

from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any


JELLYFIN_IMAGE = "jellyfin/jellyfin@sha256:aefb67e6a7ff1debdd154a78a7bbb780fd0c873d8639210a7f6a2016ad2b35db"
SEERR_IMAGE = "ghcr.io/seerr-team/seerr@sha256:aadee014b40e28cf9aa4928bc9d1183a6eb08f8c44d543cddc9efdcb16549be2"
JELLYFIN_PORT = 8096
SEERR_PORT = 5055
SEERR_URL = f"http://seerr:{SEERR_PORT}"
PROBE_TIMEOUT_SECONDS = 90
ARR_SERVICES = (
    {"name": "Sonarr", "alias": "sonarr", "port": 8989, "slug": "sonarr", "image": "lscr.io/linuxserver/sonarr@sha256:cc6192b35a9e29b784f7ea5f5d0aed048efbecc31289283c502814c51cb56ec7"},
    {"name": "Radarr", "alias": "radarr", "port": 7878, "slug": "radarr", "image": "lscr.io/linuxserver/radarr@sha256:07d984c203ea7f124d7382cf8155b3a84737f2d7877447259c9d20b69702d994"},
)

NODE_PROBE_REQUEST = r"""
(async () => {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const request = JSON.parse(input);
  try {
    const response = await fetch(new URL(request.path, request.baseUrl || "http://seerr:5055"), {
      method: request.method,
      headers: {
        accept: "application/json",
        ...(request.body ? { "content-type": "application/json" } : {}),
        ...(request.cookie ? { cookie: request.cookie } : {}),
        ...(request.extraHeaders || {}),
      },
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
      signal: AbortSignal.timeout(request.timeoutMs || 1800),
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
    timeout: float = 8,
) -> tuple[int, Any, list[str]]:
    if os.environ.get("STREAMSPACE_SEERR_PERSISTED_READ_ONLY") == "1" and method.upper() != "GET":
        normalized_path = path.split("?", 1)[0]
        quota_fixture_write = (
            os.environ.get("STREAMSPACE_SEERR_QUOTA_FIXTURE_SMOKE") == "1"
            and method.upper() == "POST"
            and isinstance(body, dict)
            and body.get("mediaType") == "movie"
            and body.get("mediaId") in (731579, 731580)
            and set(body).issubset({"mediaType", "mediaId"})
        )
        import_fixture_setup_write = (
            os.environ.get("STREAMSPACE_SEERR_ARR_IMPORT_SMOKE") == "1"
            and method.upper() == "POST"
            and normalized_path in ("/api/v1/settings/radarr", "/api/v1/settings/radarr/test", "/api/v1/settings/sonarr", "/api/v1/settings/sonarr/test")
        )
        guarded_request_write = normalized_path == "/api/v1/request" and not quota_fixture_write
        guarded_settings_write = normalized_path in (
            "/api/v1/settings/radarr", "/api/v1/settings/radarr/test",
            "/api/v1/settings/sonarr", "/api/v1/settings/sonarr/test",
        ) and not import_fixture_setup_write
        if guarded_request_write or guarded_settings_write:
            raise RuntimeError("Read-only Seerr smoke refuses content-request writes")
    if probe_container:
        request = {
            "path": path,
            "baseUrl": base_url,
            "method": method,
            "body": body,
            "cookie": cookie,
            "extraHeaders": extra_headers or {},
            "timeoutMs": max(1000, int(timeout * 1000) - 1000),
        }
        try:
            result = subprocess.run(
                ["docker", "exec", "-i", probe_container, "node", "-e", NODE_PROBE_REQUEST],
                input=json.dumps(request),
                capture_output=True,
                text=True,
                timeout=timeout + 2,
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
        ["docker", "logs", "--tail", "120", container],
        capture_output=True,
        text=True,
        check=False,
    )
    if logs.returncode != 0:
        print(f"Sanitized disposable startup log tail ({container}): unavailable")
        return
    lines = (logs.stdout + logs.stderr).splitlines()
    # Keep failure output useful without dumping routine request bodies or
    # credentials. Only diagnostic-level lines are emitted from service logs.
    lines = [
        line
        for line in lines
        if re.search(r"(?i)\b(warn|warning|error|exception|failed|failure)\b|tmdb|metadata|movie lookup", line)
    ][-30:]
    sensitive = re.compile(
        r"(?i)(authorization|cookie|access[_ -]?token|api[_ -]?key|password|secret)"
    )
    safe_lines = []
    for line in lines:
        if sensitive.search(line):
            safe_lines.append("[redacted sensitive startup log line]")
        else:
            safe_lines.append(re.sub(r"https?://[^\s\"']+", "[URL redacted]", line)[:300])
    print(f"Sanitized disposable diagnostic log lines ({container}):")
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


def start_jellyfin(container: str, network: str, root: Path) -> str:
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
        network,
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
    return f"http://{container_ip(container, network)}:{JELLYFIN_PORT}"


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
) -> tuple[int, str, str]:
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
    return user["id"], session_cookie(set_cookies), password


def verify_disposable_movie_quota(
    probe: str,
    owner_cookie: str,
) -> None:
    """Exercise Seerr's real non-admin quota with only two fixed local titles."""
    user_id, cookie, _password = create_local_user(
        SEERR_URL,
        probe,
        owner_cookie,
        "quota-profile@example.test",
        "streamspace-quota-profile",
        permissions=32,
    )
    api_cookie(
        SEERR_URL,
        f"/api/v1/user/{user_id}/settings/main",
        owner_cookie,
        method="POST",
        body={"movieQuotaLimit": 1, "movieQuotaDays": 30},
        probe_container=probe,
    )
    first_status, _, _ = json_request(
        SEERR_URL,
        "/api/v1/request",
        method="POST",
        body={"mediaType": "movie", "mediaId": 731579},
        cookie=cookie,
        probe_container=probe,
    )
    if first_status not in (200, 201):
        raise RuntimeError(f"Disposable Seerr rejected the first within-quota synthetic request (HTTP {first_status})")
    second_status, _, _ = json_request(
        SEERR_URL,
        "/api/v1/request",
        method="POST",
        body={"mediaType": "movie", "mediaId": 731580},
        cookie=cookie,
        probe_container=probe,
    )
    if second_status != 403:
        raise RuntimeError("Disposable Seerr did not enforce the synthetic user's movie request quota")
    print("PASS: real disposable Seerr accepted one synthetic movie request within a per-user quota and denied the next; only fixed local metadata IDs were used.")


def read_requests_for_profile(
    probe: str,
    profile_id: str,
    profile_sessions: dict[str, tuple[int, str]],
) -> tuple[str, int]:
    """Test-only profile-bound adapter using each user's Seerr session cookie."""
    binding = profile_sessions.get(profile_id)
    if binding is None:
        return "profile-unlinked", 0
    expected_user_id, cookie = binding
    auth_status, user, _ = json_request(
        SEERR_URL,
        "/api/v1/auth/me",
        cookie=cookie,
        probe_container=probe,
    )
    if auth_status in (401, 403):
        return "session-unavailable", 0
    if auth_status != 200 or not isinstance(user, dict) or user.get("id") != expected_user_id:
        return "profile-session-mismatch", 0
    status, result, _ = json_request(
        SEERR_URL,
        "/api/v1/request?take=10&skip=0&filter=all",
        cookie=cookie,
        probe_container=probe,
    )
    if status in (401, 403):
        return "session-unavailable", 0
    if status != 200 or not isinstance(result, dict) or not isinstance(result.get("results"), list):
        return "read-unavailable", 0
    return "ready", len(result["results"])


def available_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def run_session_route_smoke(
    base_url: str,
    container: str,
    probe_container: str,
    profile_grants: list[dict[str, str]],
    request_fixture_media_id: int | None = None,
    browser_request_fixture_media_id: int | None = None,
    link_credentials: list[dict[str, str]] | None = None,
    browser_credentials: list[dict[str, str]] | None = None,
    browser_profile_ids: list[str] | None = None,
) -> None:
    payload = json.dumps({
        "baseUrl": base_url,
        "container": container,
        "probeContainer": probe_container,
        "grants": profile_grants,
        **({"requestFixtureMediaId": request_fixture_media_id} if request_fixture_media_id is not None else {}),
        **({"browserRequestFixtureMediaId": browser_request_fixture_media_id} if browser_request_fixture_media_id is not None else {}),
        **({"linkCredentials": link_credentials} if link_credentials is not None else {}),
        **({"browserCredentials": browser_credentials} if browser_credentials is not None else {}),
        **({"browserProfileIds": browser_profile_ids} if browser_profile_ids is not None else {}),
    })
    result = subprocess.run(
        [
            "pnpm",
            "--filter",
            "@conduit/server",
            "exec",
            "tsx",
            "scripts/seerr-session-route-smoke.ts",
        ],
        input=payload,
        text=True,
        capture_output=True,
        timeout=300,
        check=False,
    )
    if result.returncode != 0:
        # Only the route script's fixed stage marker is safe to surface. Never
        # print process output that could include disposable session material.
        marker = "Disposable Seerr session-route smoke failed at stage: "
        safe_stage = next(
            (line[len(marker):] for line in result.stderr.splitlines() if line.startswith(marker)),
            None,
        )
        detail = f" during {safe_stage}" if safe_stage else ""
        checkpoints = {
            "root-browser-setup-start",
            "root-browser-found",
            "root-browser-launched",
            "root-browser-ready",
            "root-sign-in-form-ready",
            "root-sign-in-submitted",
            "root-sign-in-complete",
            "root-profile-switcher-ready",
            "root-profile-switch-start",
            "root-profile-switch-complete",
            "root-profile-ready",
            "add-to-library-open",
            "profile-one-form-ready",
            "profile-one-link-submitted",
            "profile-one-link",
            "profile-one-search",
            "profile-one-review-opened",
            "profile-one-confirmation-ready",
            "profile-one-submit-clicked",
            "profile-one-request-accepted",
            "profile-one-request-provider-rejected",
            "profile-one-request-duplicate",
            "profile-one-request-not-submitted",
            "profile-one-request-unknown",
            "profile-one-request-unresolved",
            "profile-one-request-accepted",
            "profile-one-explicit-request",
            "profile-one-pending-status",
            "profile-two-form-ready",
            "profile-two-link-submitted",
            "profile-two-isolated-status",
            "profile-two-checks-complete",
            "streaming-after-seerr",
            "signout-menu-ready",
            "root-signout-complete",
        }
        completed = [
            line.removeprefix("SAFE SEERR BROWSER CHECKPOINT: ")
            for line in result.stdout.splitlines()
            if line.startswith("SAFE SEERR BROWSER CHECKPOINT: ")
            and line.removeprefix("SAFE SEERR BROWSER CHECKPOINT: ") in checkpoints
        ]
        if completed:
            print("Sanitized real-browser Seerr checkpoints passed: " + ", ".join(completed))
        raise RuntimeError(f"Disposable Seerr-to-Streamspace session route smoke failed{detail}")
    print(result.stdout.strip())


def make_local_metadata_tls_fixture(root: Path) -> tuple[Path, Path, Path]:
    fixture = root / "metadata-fixture"
    fixture.mkdir()
    cert = fixture / "server.pem"
    key = fixture / "server.key"
    log = fixture / "requests.log"
    log.touch(mode=0o600)
    # A self-signed test CA certificate for the two fixed metadata hostnames
    # used by Seerr and Radarr. Both resolve only to this disposable fixture;
    # TLS verification remains enabled in every service.
    subprocess.run(
        [
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-keyout", str(key), "-out", str(cert), "-subj", "/CN=api.themoviedb.org",
            "-addext", "subjectAltName=DNS:api.themoviedb.org,DNS:api.radarr.video",
            "-addext", "basicConstraints=critical,CA:TRUE",
            "-addext", "keyUsage=critical,digitalSignature,keyCertSign,keyEncipherment",
            "-addext", "extendedKeyUsage=serverAuth",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    # These are one-run fixture credentials, not application credentials. The
    # disposable Node container runs as a different UID and needs read access.
    key.chmod(0o644)
    cert.chmod(0o644)
    log.chmod(0o666)
    return cert, key, log


def start_local_metadata_fixture(probe: str) -> None:
    server = r"""
const fs=require('node:fs');const https=require('node:https');
https.createServer({cert:fs.readFileSync('/run/metadata/server.pem'),key:fs.readFileSync('/run/metadata/server.key')},(req,res)=>{
 const pathname=new URL(req.url||'/', 'https://api.themoviedb.org').pathname;
 fs.appendFileSync('/run/metadata/requests.log',`${req.method} ${pathname}\n`,{mode:0o600});
 if(req.method==='GET'&&/^\/3\/search\/(multi|movie)$/.test(pathname)){
  res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify({page:1,results:[{id:731577,media_type:'movie',title:'Streamspace Disposable Fixture',overview:'Locally generated request-smoke metadata.',release_date:'2026-01-01',adult:false,poster_path:null,backdrop_path:null,genre_ids:[],original_language:'en',popularity:0,vote_average:0,vote_count:0},{id:731578,media_type:'movie',title:'Streamspace Browser Disposable Fixture',overview:'Locally generated browser request-smoke metadata.',release_date:'2026-01-02',adult:false,poster_path:null,backdrop_path:null,genre_ids:[],original_language:'en',popularity:0,vote_average:0,vote_count:0},{id:731579,media_type:'movie',title:'Streamspace Quota First Fixture',overview:'Locally generated quota-smoke metadata.',release_date:'2026-01-03',adult:false,poster_path:null,backdrop_path:null,genre_ids:[],original_language:'en',popularity:0,vote_average:0,vote_count:0},{id:731580,media_type:'movie',title:'Streamspace Quota Second Fixture',overview:'Locally generated quota-smoke metadata.',release_date:'2026-01-04',adult:false,poster_path:null,backdrop_path:null,genre_ids:[],original_language:'en',popularity:0,vote_average:0,vote_count:0}],total_pages:1,total_results:4}));
 } else
 if(req.method==='GET'&&/^\/3\/movie\/(731577|731578|731579|731580)$/.test(pathname)){
  const id=Number(pathname.split('/').pop());const title=({731577:'Streamspace Disposable Fixture',731578:'Streamspace Browser Disposable Fixture',731579:'Streamspace Quota First Fixture',731580:'Streamspace Quota Second Fixture'})[id];
  res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify({id,adult:false,title,original_title:title,overview:'Locally generated request-smoke metadata.',release_date:id===731578?'2026-01-02':'2026-01-01',poster_path:null,backdrop_path:null,genres:[],original_language:'en',popularity:0,budget:0,production_companies:[],production_countries:[],release_dates:{results:[]},revenue:0,spoken_languages:[],status:'Released',video:false,vote_average:0,vote_count:0,credits:{cast:[],crew:[]},external_ids:{tvdb_id:null,imdb_id:null,facebook_id:null,freebase_id:null,freebase_mid:null,instagram_id:null,tvrage_id:null,twitter_id:null},videos:{results:[]},keywords:{keywords:[]}}));
 } else
 if(req.method==='GET'&&pathname==='/v1/movie/731578'){
  res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify({tmdbId:731578,imdbId:'tt9999999',overview:'Locally generated request-smoke metadata.',title:'Streamspace Browser Disposable Fixture',originalTitle:'Streamspace Browser Disposable Fixture',originalLanguage:'en',year:2026,premier:'2026-01-02T00:00:00Z',inCinema:'2026-01-02T00:00:00Z',physicalRelease:'2026-01-03T00:00:00Z',digitalRelease:'2026-01-03T00:00:00Z',runtime:1,popularity:0,alternativeTitles:[],translations:[],credits:{cast:[],crew:[]},certifications:[],movieRatings:null,ratings:[{count:1,value:1}],genres:[],keywords:[],images:[],recommendations:[]}));
 } else {res.writeHead(404,{'content-type':'application/json'});res.end('{}');}
}).listen(443,'0.0.0.0');
"""
    docker(
        "exec", "--detach", probe, "node", "-e", server,
    )
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        result = subprocess.run(
            [
                "docker", "exec", probe, "node", "-e",
                "Promise.all(['https://api.themoviedb.org/3/movie/731577','https://api.radarr.video/v1/movie/731578'].map(url=>fetch(url,{signal:AbortSignal.timeout(1000)}))).then(async rs=>{const codes=rs.map(r=>r.status);process.stdout.write(codes.join(','));if(codes.some(code=>code!==200))process.exitCode=2}).catch(()=>process.exit(2))",
            ],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if result.returncode == 0 and result.stdout.strip() == "200,200":
            return
        time.sleep(0.5)
    raise RuntimeError("Local TLS metadata fixture did not become ready")


def start_arr_service(
    service: dict[str, Any], container: str, root: Path, network: str,
    metadata_cert: Path | None = None,
    metadata_ip: str | None = None,
) -> tuple[str, Path, Path]:
    config_dir = root / service["slug"] / "config"
    library_dir = root / service["slug"] / "library"
    config_dir.mkdir(parents=True)
    library_dir.mkdir(parents=True)
    library_dir.chmod(0o777)
    (library_dir / "synthetic-empty-library").mkdir()
    docker(
        "run",
        "--detach",
        "--name",
        container,
        "--network",
        network,
        "--network-alias",
        service["alias"],
        "--env",
        f"PUID={os.getuid()}",
        "--env",
        f"PGID={os.getgid()}",
        "--env",
        "TZ=Etc/UTC",
        *(["--add-host", f"api.themoviedb.org:{metadata_ip}", "--add-host", f"api.radarr.video:{metadata_ip}"] if metadata_ip else []),
        *(
            [
                "--env",
                "SSL_CERT_FILE=/run/metadata/server.pem",
                "--volume",
                f"{metadata_cert}:/run/metadata/server.pem:ro",
            ]
            if metadata_cert
            else []
        ),
        "--volume",
        f"{config_dir}:/config",
        "--volume",
        f"{library_dir}:/fixture",
        service["image"],
    )
    bindings = docker("inspect", "--format", "{{json .HostConfig.PortBindings}}", container)
    if bindings not in ("null", "{}"):
        raise RuntimeError(f"Disposable {service['name']} unexpectedly has host port bindings")
    return f"http://{service['alias']}:{service['port']}", config_dir, library_dir


def verify_arr_metadata_fixture(container: str) -> None:
    """Prove an Arr container can reach the private HTTPS metadata fixture."""
    result = subprocess.run(
        [
            "docker", "exec", container, "sh", "-lc",
            "curl --silent --show-error --fail --output /dev/null --write-out '%{http_code}' https://api.themoviedb.org/3/movie/731578 && curl --silent --show-error --fail --output /dev/null --write-out '%{http_code}' https://api.radarr.video/v1/movie/731578",
        ],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    if result.returncode != 0 or result.stdout.strip() != "200200":
        raise RuntimeError("Disposable Arr service could not reach the trusted local HTTPS metadata fixture")


def trust_local_metadata_in_arr(container: str) -> None:
    """Trust only this run's local CA inside its disposable Arr container."""
    result = subprocess.run(
        [
            "docker", "exec", "--user", "0", container, "sh", "-lc",
            "install -d /usr/local/share/ca-certificates && cp /run/metadata/server.pem /usr/local/share/ca-certificates/streamspace-smoke.crt && update-ca-certificates",
        ],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError("Pinned disposable Arr image could not trust the local test CA")


def verify_local_radarr_import(
    probe: str,
    service: dict[str, Any],
    base_url: str,
    api_key: str,
    library_dir: Path,
    output_path: Path,
) -> str:
    """Import one locally generated file for the real synthetic Seerr request."""
    import hashlib
    import urllib.parse

    movies: Any = []
    for _attempt in range(45):
        movies = probe_json(probe, base_url, "/api/v3/movie?tmdbId=731578", api_key)
        if isinstance(movies, list) and movies:
            break
        time.sleep(1)
    if not isinstance(movies, list) or len(movies) != 1:
        raise RuntimeError("The real Streamspace Seerr request did not create exactly one disposable Radarr movie")
    movie = movies[0]
    if not isinstance(movie, dict) or not isinstance(movie.get("id"), int) or not isinstance(movie.get("path"), str):
        raise RuntimeError("Disposable Radarr returned an invalid requested movie")
    expected_root = "/fixture/synthetic-empty-library/"
    if not movie["path"].startswith(expected_root):
        raise RuntimeError("Requested Radarr movie escaped the disposable synthetic library")
    host_movie_dir = library_dir / movie["path"].removeprefix("/fixture/")
    host_movie_dir.mkdir(parents=True, exist_ok=True)
    fixture_dir = output_path.parent / "generated-media"
    fixture_dir.mkdir(parents=True, exist_ok=True)
    generated = fixture_dir / "Streamspace Browser Disposable Fixture (2026).mp4"
    subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
            "color=c=black:s=320x240:r=24:d=30", "-f", "lavfi", "-i",
            "sine=frequency=440:sample_rate=48000:duration=30", "-c:v", "libx264",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart",
            "-shortest", str(generated),
        ],
        check=True,
        capture_output=True,
    )
    imported = host_movie_dir / generated.name
    shutil.copyfile(generated, imported)
    query = urllib.parse.urlencode({"folder": movie["path"], "movieId": str(movie["id"]), "filterExistingFiles": "false"})
    candidates = probe_json(probe, base_url, f"/api/v3/manualimport?{query}", api_key)
    if not isinstance(candidates, list):
        raise RuntimeError("Radarr manual import did not return a candidate list")
    candidate = next((value for value in candidates if isinstance(value, dict) and value.get("path") == movie["path"] + "/" + generated.name), None)
    if candidate is None:
        raise RuntimeError("Radarr did not identify the locally generated movie file for manual import")
    manual_file = {
        key: candidate[key]
        for key in ("path", "folderName", "quality", "languages", "releaseGroup", "indexerFlags", "downloadId")
        if key in candidate
    }
    manual_file["movieId"] = movie["id"]
    command = probe_json(
        probe,
        base_url,
        "/api/v3/command",
        api_key,
        method="POST",
        body={"name": "ManualImport", "files": [manual_file], "importMode": "Move"},
        expected_status=201,
    )
    if not isinstance(command, dict) or not isinstance(command.get("id"), int):
        raise RuntimeError("Radarr did not accept the disposable ManualImport command")
    movie_files: Any = []
    for _attempt in range(45):
        movie_files = probe_json(probe, base_url, f"/api/v3/moviefile?movieId={movie['id']}", api_key)
        if isinstance(movie_files, list) and any(isinstance(value, dict) and isinstance(value.get("path"), str) for value in movie_files):
            break
        time.sleep(1)
    imported_file = next(
        (
            value for value in movie_files
            if isinstance(value, dict) and isinstance(value.get("path"), str)
        ),
        None,
    ) if isinstance(movie_files, list) else None
    if not imported_file:
        raise RuntimeError("Radarr ManualImport command completed without recording the synthetic movie file")
    if not imported_file["path"].startswith("/fixture/"):
        raise RuntimeError("Radarr recorded the synthetic movie outside the disposable fixture mount")
    imported_path = library_dir / imported_file["path"].removeprefix("/fixture/")
    if not imported_path.resolve().is_relative_to(library_dir.resolve()) or not imported_path.is_file():
        raise RuntimeError("Radarr recorded a movie file outside the disposable synthetic import directory")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(imported_path, output_path)
    digest = hashlib.sha256(output_path.read_bytes()).hexdigest()
    if digest != hashlib.sha256(generated.read_bytes()).hexdigest():
        raise RuntimeError("Radarr imported bytes differ from the generated synthetic H.264/AAC fixture")
    print(f"PASS real Radarr manual import: requested synthetic title received the generated H.264/AAC file; SHA-256 {digest}.")
    return digest


def probe_json(
    probe: str,
    base_url: str,
    path: str,
    api_key: str | None = None,
    method: str = "GET",
    body: Any = None,
    expected_status: int = 200,
    timeout: float = 8,
) -> Any:
    extra_headers = {"X-Api-Key": api_key} if api_key else None
    try:
        status, payload, _ = json_request(
            base_url,
            path,
            method=method,
            body=body,
            extra_headers=extra_headers,
            probe_container=probe,
            timeout=timeout,
        )
    except ConnectionError:
        service = urllib.parse.urlsplit(base_url).hostname or "disposable service"
        raise ConnectionError(
            f"Disposable {service} API {method} {path.split('?')[0]} got no HTTP response"
        ) from None
    if status != expected_status:
        raise RuntimeError(f"Disposable service API {method} {path.split('?')[0]} returned HTTP {status}")
    return payload


def wait_for_arr(probe: str, base_url: str, label: str) -> None:
    deadline = time.monotonic() + 150
    while time.monotonic() < deadline:
        try:
            status, _, _ = json_request(base_url, "/ping", probe_container=probe)
            if status == 200:
                return
        except (ConnectionError, RuntimeError):
            pass
        time.sleep(2)
    raise RuntimeError(f"Disposable {label} did not become ready on the private service network")


def secure_arr_config(config_path: Path) -> str:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline and not config_path.is_file():
        time.sleep(1)
    if not config_path.is_file():
        raise RuntimeError("Disposable Arr service did not create its config")
    tree = ET.parse(config_path)
    root = tree.getroot()
    api_key = root.findtext("ApiKey")
    if not api_key:
        raise RuntimeError("Disposable Arr service did not generate an API key")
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


def configure_seerr_arr(
    probe: str,
    owner_cookie: str,
    service: dict[str, Any],
    base_url: str,
    api_key: str,
) -> None:
    slug = service["slug"]
    label = service["name"]
    quality_profiles = probe_json(probe, base_url, "/api/v3/qualityprofile", api_key)
    if not isinstance(quality_profiles, list) or not quality_profiles:
        raise RuntimeError(f"Disposable {label} has no quality profile to configure")
    profile = quality_profiles[0]
    if not isinstance(profile, dict) or not isinstance(profile.get("id"), int) or not isinstance(profile.get("name"), str):
        raise RuntimeError(f"Disposable {label} returned an invalid quality profile")

    expected_root = "/fixture/synthetic-empty-library"
    root_folders = probe_json(probe, base_url, "/api/v3/rootfolder", api_key)
    if not isinstance(root_folders, list):
        raise RuntimeError(f"Disposable {label} returned invalid root folders")
    if not any(isinstance(folder, dict) and folder.get("path") == expected_root for folder in root_folders):
        probe_json(
            probe,
            base_url,
            "/api/v3/rootfolder",
            api_key,
            method="POST",
            body={"path": expected_root},
            expected_status=201,
        )
    root_folders = probe_json(probe, base_url, "/api/v3/rootfolder", api_key)
    if not any(isinstance(folder, dict) and folder.get("path") == expected_root for folder in root_folders):
        raise RuntimeError(f"Disposable {label} did not retain the synthetic root folder")

    service_path = f"/api/v1/settings/{slug}"
    connection = {"hostname": service["alias"], "port": service["port"], "apiKey": api_key, "useSsl": False, "baseUrl": ""}
    tested = api_cookie(
        SEERR_URL,
        f"{service_path}/test",
        owner_cookie,
        method="POST",
        body=connection,
        probe_container=probe,
    )
    if not isinstance(tested, dict) or not isinstance(tested.get("profiles"), list):
        raise RuntimeError(f"Seerr did not return {label} profiles from the supported test endpoint")
    if not any(isinstance(item, dict) and item.get("id") == profile["id"] and item.get("name") == profile["name"] for item in tested["profiles"]):
        raise RuntimeError(f"Seerr did not see the configured {label} quality profile")
    if not isinstance(tested.get("rootFolders"), list) or not any(
        isinstance(item, dict) and item.get("path") == expected_root for item in tested["rootFolders"]
    ):
        raise RuntimeError(f"Seerr did not see the configured {label} root folder")

    if slug == "sonarr":
        config = {
            **connection,
            "name": "Disposable Sonarr",
            "activeProfileId": profile["id"],
            "activeProfileName": profile["name"],
            "activeDirectory": expected_root,
            "is4k": False,
            "enableSeasonFolders": False,
            "isDefault": True,
            "syncEnabled": False,
            "preventSearch": True,
        }
    else:
        config = {
            **connection,
            "name": "Disposable Radarr",
            "activeProfileId": profile["id"],
            "activeProfileName": profile["name"],
            "activeDirectory": expected_root,
            "is4k": False,
            "minimumAvailability": "inCinemas",
            "isDefault": True,
            # The fixture enables only this library scan. Search is prevented
            # and no indexers/download clients exist.
            "syncEnabled": True,
            "preventSearch": True,
        }
    created = api_cookie(
        SEERR_URL,
        service_path,
        owner_cookie,
        method="POST",
        body=config,
        expected_status=201,
        probe_container=probe,
    )
    if not isinstance(created, dict) or not isinstance(created.get("id"), int):
        raise RuntimeError(f"Seerr did not save the disposable {label} configuration")
    settings = api_cookie(SEERR_URL, service_path, owner_cookie, probe_container=probe)
    if not isinstance(settings, list):
        raise RuntimeError(f"Seerr did not return its configured {label} instance")
    saved = next((item for item in settings if isinstance(item, dict) and item.get("id") == created["id"]), None)
    if not saved or any(
        saved.get(field) != value
        for field, value in (
            ("hostname", service["alias"]),
            ("port", service["port"]),
            ("activeDirectory", expected_root),
            ("activeProfileId", profile["id"]),
            ("activeProfileName", profile["name"]),
            ("preventSearch", True),
        )
    ):
        raise RuntimeError(f"Seerr did not retain the expected {label} service/root/profile settings")
    print(f"Seerr {label} wiring passed: private service reachable, quality profile and synthetic root visible and saved; search prevention enabled; no request submitted.")


def main() -> None:
    route_only = os.environ.get("STREAMSPACE_SEERR_ROUTE_ONLY") == "1"
    persisted_read_only = os.environ.get("STREAMSPACE_SEERR_PERSISTED_READ_ONLY") == "1"
    local_metadata_write = os.environ.get("STREAMSPACE_SEERR_LOCAL_METADATA_WRITE_SMOKE") == "1"
    if local_metadata_write and not (route_only and persisted_read_only):
        raise RuntimeError("Local-metadata request smoke requires the route-only read-only harness")
    run_id = uuid.uuid4().hex[:8]
    internal = f"streamspace-seerr-internal-{run_id}"
    jellyfin = f"streamspace-seerr-jellyfin-{run_id}"
    seerr = f"streamspace-seerr-{run_id}"
    seerr_host_port = available_loopback_port()
    seerr_host_url = f"http://127.0.0.1:{seerr_host_port}"
    probe = f"streamspace-seerr-probe-{run_id}"
    root = Path(tempfile.mkdtemp(prefix="streamspace-seerr-smoke-"))
    metadata_cert: Path | None = None
    metadata_key: Path | None = None
    metadata_log: Path | None = None
    containers: list[str] = []
    networks: list[str] = []
    arr_services: list[tuple[dict[str, Any], str, str, Path]] = []
    stage = "disposable service setup"
    try:
        docker("network", "create", "--internal", internal)
        networks.append(internal)
        if docker("network", "inspect", "--format", "{{.Internal}}", internal) != "true":
            raise RuntimeError("Disposable request smoke network is not isolated from external networks")
        if local_metadata_write:
            metadata_cert, metadata_key, metadata_log = make_local_metadata_tls_fixture(root)
        containers.append(jellyfin)
        jellyfin_url = start_jellyfin(jellyfin, internal, root)
        # Keep every provider in this smoke on the same Docker-internal-only
        # network. Fixed synthetic metadata names resolve to the local TLS
        # fixture; no provider container has external egress.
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
            "--publish",
            f"127.0.0.1:{seerr_host_port}:{SEERR_PORT}",
            "--env",
            "TZ=Etc/UTC",
            *( ["--env", "NODE_EXTRA_CA_CERTS=/run/metadata/server.pem", "--volume", f"{metadata_cert}:/run/metadata/server.pem:ro"] if local_metadata_write and metadata_cert else [] ),
            "--volume",
            f"{seerr_config}:/app/config",
            SEERR_IMAGE,
        )
        bindings = json.loads(docker("inspect", "--format", "{{json .HostConfig.PortBindings}}", seerr))
        expected_binding = bindings.get(f"{SEERR_PORT}/tcp", []) if isinstance(bindings, dict) else []
        if (
            len(expected_binding) != 1
            or expected_binding[0].get("HostIp") != "127.0.0.1"
            or expected_binding[0].get("HostPort") != str(seerr_host_port)
            or len(bindings) != 1
        ):
            raise RuntimeError("Disposable Seerr must have only its runner-loopback test binding")
        containers.append(probe)
        docker(
            "run",
            "--detach",
            "--name",
            probe,
            "--network",
            internal,
            *( ["--network-alias", "api.themoviedb.org", "--network-alias", "api.radarr.video"] if local_metadata_write else [] ),
            "--user",
            "0:0",
            "--entrypoint",
            "node",
            *( ["--env", "NODE_EXTRA_CA_CERTS=/run/metadata/server.pem", "--volume", f"{metadata_cert}:/run/metadata/server.pem:ro", "--volume", f"{metadata_key}:/run/metadata/server.key:ro", "--volume", f"{metadata_log}:/run/metadata/requests.log"] if local_metadata_write and metadata_cert and metadata_key and metadata_log else [] ),
            SEERR_IMAGE,
            "-e",
            "setInterval(() => {}, 60000)",
        )
        if local_metadata_write and metadata_cert and metadata_key:
            start_local_metadata_fixture(probe)
            assert metadata_log is not None
            metadata_log.write_text("", encoding="utf-8")
        stage = "waiting for Seerr readiness"
        wait_for_seerr(probe)

        # Route-only mode keeps this narrow auth/route check to Seerr + Jellyfin.
        # The separate Arr smoke has already verified service wiring.
        arr_import_mode = os.environ.get("STREAMSPACE_SEERR_ARR_IMPORT_SMOKE") == "1"
        if not route_only or arr_import_mode:
            # Start Arr services on the same internal-only network. Their only
            # configured data path is an empty synthetic directory; no indexers or
            # download clients are added, and Seerr search prevention is enabled.
            for service in ARR_SERVICES:
                container = f"streamspace-seerr-{run_id}-{service['slug']}"
                containers.append(container)
                arr_url, config_dir, library_dir = start_arr_service(
                    service,
                    container,
                    root,
                    internal,
                    metadata_cert if local_metadata_write else None,
                    container_ip(probe, internal) if local_metadata_write else None,
                )
                wait_for_arr(probe, arr_url, service["name"])
                if local_metadata_write:
                    trust_local_metadata_in_arr(container)
                    verify_arr_metadata_fixture(container)
                docker("stop", container)
                api_key = secure_arr_config(config_dir / "config.xml")
                docker("start", container)
                wait_for_arr(probe, arr_url, service["name"])
                arr_services.append((service, arr_url, api_key, library_dir))

        # Use the supported Seerr/Jellyfin owner sign-in, not an API key.
        stage = "Seerr Jellyfin owner sign-in"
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
        stage = "validating Seerr owner session"
        owner_cookie = session_cookie(set_cookies)

        if not route_only or arr_import_mode:
            for service, arr_url, api_key, _library_dir in arr_services:
                stage = f"configuring Seerr {service['name']} connection"
                configure_seerr_arr(probe, owner_cookie, service, arr_url, api_key)
        if arr_import_mode:
            for configured_service, service_url, service_key, _library_dir in arr_services:
                stage = f"checking disposable {configured_service['name']} safety settings"
                indexers = probe_json(probe, service_url, "/api/v3/indexer", service_key)
                download_clients = probe_json(probe, service_url, "/api/v3/downloadclient", service_key)
                if indexers != [] or download_clients != []:
                    raise RuntimeError(f"Disposable {configured_service['name']} unexpectedly has indexers or download clients")
            assert metadata_log is not None
            metadata_log.write_text("", encoding="utf-8")
            radarr = next((entry for entry in arr_services if entry[0]["slug"] == "radarr"), None)
            if not radarr:
                raise RuntimeError("Disposable Seerr import proof has no configured Radarr instance")
            stage = "resolving fixed movie through disposable Radarr"
            lookup = probe_json(
                probe,
                radarr[1],
                "/api/v3/movie/lookup?term=tmdb%3A731578",
                radarr[2],
                timeout=30,
            )
            if not isinstance(lookup, list) or not any(
                isinstance(item, dict) and item.get("tmdbId") == 731578
                for item in lookup
            ):
                raise RuntimeError("Radarr did not resolve the fixed movie through the local metadata fixture")
            initial_movies = probe_json(probe, radarr[1], "/api/v3/movie?tmdbId=731578", radarr[2])
            if not isinstance(initial_movies, list) or initial_movies:
                raise RuntimeError("Disposable Radarr was not empty for the fixed local request before Streamspace submission")

        # The real Seerr container is isolated from the public network. A
        # successful write is only attempted in the opt-in fixed-title mode,
        # against the local synthetic metadata fixture above.
        unauthed, _, _ = json_request(
            SEERR_URL, "/api/v1/user", probe_container=probe
        )
        if unauthed not in (401, 403):
            raise RuntimeError("Seerr did not deny an unauthenticated user-list request")

        stage = "creating disposable non-admin Seerr accounts"
        denied_id, denied_cookie, denied_password = create_local_user(
            SEERR_URL,
            probe,
            owner_cookie,
            "profile-denied@example.test",
            "streamspace-profile-denied",
            permissions=0,
        )
        request_id, request_cookie, request_password = create_local_user(
            SEERR_URL,
            probe,
            owner_cookie,
            "profile-request@example.test",
            "streamspace-profile-request",
            permissions=32,
        )
        second_request_id, second_request_cookie, second_request_password = create_local_user(
            SEERR_URL,
            probe,
            owner_cookie,
            "profile-second@example.test",
            "streamspace-profile-second",
            permissions=32,
        )
        browser_request_id, browser_request_cookie, browser_request_password = create_local_user(
            SEERR_URL,
            probe,
            owner_cookie,
            "browser-profile-request@example.test",
            "streamspace-browser-profile-request",
            permissions=416 if os.environ.get("STREAMSPACE_SEERR_ARR_IMPORT_SMOKE") == "1" else 32,
        )
        browser_second_id, browser_second_cookie, browser_second_password = create_local_user(
            SEERR_URL,
            probe,
            owner_cookie,
            "browser-profile-second@example.test",
            "streamspace-browser-profile-second",
            permissions=32,
        )
        profile_to_seerr = {
            "fixture-profile-first": (request_id, request_cookie),
            "fixture-profile-second": (second_request_id, second_request_cookie),
        }
        route_profile_a = str(uuid.uuid4())
        route_profile_b = str(uuid.uuid4())
        route_profile_mismatch = str(uuid.uuid4())
        route_profile_expired = str(uuid.uuid4())
        route_profile_no_permission = str(uuid.uuid4())
        stage = "Streamspace session route smoke"
        run_session_route_smoke(
            seerr_host_url,
            seerr,
            probe,
            [
                {"profileId": route_profile_a, "userId": str(request_id), "sessionCookie": request_cookie},
                {"profileId": route_profile_b, "userId": str(second_request_id), "sessionCookie": second_request_cookie},
                {"profileId": route_profile_mismatch, "userId": str(request_id), "sessionCookie": second_request_cookie},
                {"profileId": route_profile_expired, "userId": str(second_request_id), "sessionCookie": "connect.sid=invalid-session-fixture"},
            ],
            request_fixture_media_id=731577 if local_metadata_write else None,
            browser_request_fixture_media_id=731578 if local_metadata_write and os.environ.get("STREAMSPACE_SEERR_BUILT_APP_BROWSER_SMOKE") == "1" else None,
            link_credentials=([
                {"profileId": route_profile_a, "email": "profile-request@example.test", "password": request_password},
                {"profileId": route_profile_b, "email": "profile-second@example.test", "password": second_request_password},
                {"profileId": route_profile_no_permission, "email": "profile-denied@example.test", "password": denied_password},
            ] if local_metadata_write else None),
            browser_credentials=([
                {"email": "browser-profile-request@example.test", "password": browser_request_password},
                {"email": "browser-profile-second@example.test", "password": browser_second_password},
            ] if os.environ.get("STREAMSPACE_SEERR_BUILT_APP_BROWSER_SMOKE") == "1" else None),
            browser_profile_ids=(
                [os.environ.get("STREAMSPACE_SEERR_BROWSER_PROFILE_ONE_ID", ""), os.environ.get("STREAMSPACE_SEERR_BROWSER_PROFILE_TWO_ID", "")]
                if os.environ.get("STREAMSPACE_SEERR_ARR_IMPORT_SMOKE") == "1" else None
            ),
        )

        if arr_import_mode:
            radarr = next((entry for entry in arr_services if entry[0]["slug"] == "radarr"), None)
            output = os.environ.get("STREAMSPACE_SEERR_IMPORTED_FIXTURE_OUTPUT")
            if not radarr or not output:
                raise RuntimeError("The disposable import proof requires its configured Radarr and runner-temporary output path")
            verify_local_radarr_import(probe, radarr[0], radarr[1], radarr[2], radarr[3], Path(output))
            # Seerr learns that an asynchronously imported title is available
            # through its normal Servarr scan. Trigger only this disposable
            # provider scan; never run acquisition/search commands.
            api_cookie(
                SEERR_URL,
                "/api/v1/settings/jobs/radarr-scan/run",
                owner_cookie,
                method="POST",
                body={},
                expected_status=200,
                probe_container=probe,
            )
            available = False
            for _attempt in range(60):
                status, requests, _ = json_request(
                    SEERR_URL,
                    f"/api/v1/request?requestedBy={browser_request_id}&take=10&skip=0&filter=all",
                    cookie=browser_request_cookie,
                    probe_container=probe,
                )
                available = status == 200 and isinstance(requests, dict) and any(
                    isinstance(item, dict)
                    and item.get("media", {}).get("tmdbId") == 731578
                    and item.get("media", {}).get("status") == 5
                    for item in requests.get("results", [])
                )
                if available:
                    break
                time.sleep(1)
            if not available:
                raise RuntimeError("Seerr did not report the actual imported Radarr request as available")
            print("PASS real Seerr status: the mapped non-admin profile's imported synthetic title is available.")
            profile_one_id = os.environ.get("STREAMSPACE_SEERR_BROWSER_PROFILE_ONE_ID", "")
            profile_two_id = os.environ.get("STREAMSPACE_SEERR_BROWSER_PROFILE_TWO_ID", "")
            if not profile_one_id or not profile_two_id:
                raise RuntimeError("The same-profile normal-app import verification requires its fixed disposable profile IDs")
            playback_env = {
                **os.environ,
                "STREAMSPACE_PRIVATE_ROOT_APP_SMOKE": "1",
                "STREAMSPACE_JELLYFIN_BROWSER_SMOKE": "1",
                "JELLYFIN_SMOKE_IMPORTED_FIXTURE_PATH": output,
                "JELLYFIN_SMOKE_IMPORTED_TITLE": "Streamspace Browser Disposable Fixture",
                "JELLYFIN_SMOKE_PROFILE_ONE_ID": profile_one_id,
                "JELLYFIN_SMOKE_PROFILE_TWO_ID": profile_two_id,
                "JELLYFIN_SMOKE_SEERR_URL": SEERR_URL,
                "JELLYFIN_SMOKE_SEERR_PROBE_CONTAINER": probe,
                "JELLYFIN_SMOKE_SEERR_PROFILE_ONE_EMAIL": "browser-profile-request@example.test",
                "JELLYFIN_SMOKE_SEERR_PROFILE_ONE_PASSWORD": browser_request_password,
                "JELLYFIN_SMOKE_SEERR_PROFILE_TWO_EMAIL": "browser-profile-second@example.test",
                "JELLYFIN_SMOKE_SEERR_PROFILE_TWO_PASSWORD": browser_second_password,
            }
            playback = subprocess.run(
                ["pnpm", "--filter", "@conduit/server", "exec", "tsx", "scripts/jellyfin-disposable-smoke.ts"],
                env=playback_env,
                capture_output=True,
                text=True,
                timeout=300,
                check=False,
            )
            if playback.returncode != 0:
                safe_tail = " | ".join(playback.stdout.splitlines()[-8:])
                failure_marker = "SAFE ROOT BROWSER FAILURE: "
                safe_failure = next(
                    (line[len(failure_marker):] for line in playback.stderr.splitlines() if line.startswith(failure_marker)),
                    None,
                )
                detail = f" at {safe_failure}" if safe_failure else ""
                safe_link_responses = [
                    line for line in playback.stdout.splitlines()
                    if line.startswith("SAFE SEERR LINK HTTP: ")
                ]
                link_summary = "; ".join(safe_link_responses)
                if link_summary:
                    detail += f"; {link_summary}"
                raise RuntimeError(f"Normal-app playback after local import failed{detail}: {safe_tail or 'no safe stage output'}")
            print(playback.stdout.strip())

        if os.environ.get("STREAMSPACE_SEERR_QUOTA_FIXTURE_SMOKE") == "1":
            if not (route_only and persisted_read_only and local_metadata_write):
                raise RuntimeError("Quota smoke requires the route-only, read-only, fixed-metadata harness")
            stage = "fixed-title per-user quota verification"
            verify_disposable_movie_quota(probe, owner_cookie)

        for profile_id, expected_permissions in (
            ("fixture-profile-first", 32),
            ("fixture-profile-second", 32),
        ):
            seerr_user_id, cookie = profile_to_seerr[profile_id]
            me = api_cookie(
                SEERR_URL, "/api/v1/auth/me", cookie, probe_container=probe
            )
            if me.get("id") != seerr_user_id or me.get("permissions") != expected_permissions:
                raise RuntimeError("Seerr profile mapping returned the wrong user or permissions")
            state, _count = read_requests_for_profile(probe, profile_id, profile_to_seerr)
            if state != "ready":
                raise RuntimeError("Per-profile Seerr session could not read its own request list")

        unlinked, _ = read_requests_for_profile(probe, "fixture-profile-unmapped", profile_to_seerr)
        if unlinked != "profile-unlinked":
            raise RuntimeError("Unmapped Streamspace profile was not rejected locally")
        mismatched, _ = read_requests_for_profile(
            probe,
            "fixture-profile-mismatched",
            {"fixture-profile-mismatched": (request_id, denied_cookie)},
        )
        if mismatched != "profile-session-mismatch":
            raise RuntimeError("Mismatched Seerr session reached the request-list path")
        expired, _ = read_requests_for_profile(
            probe,
            "fixture-profile-expired",
            {"fixture-profile-expired": (request_id, "connect.sid=invalid-session-fixture")},
        )
        if expired != "session-unavailable":
            raise RuntimeError("Invalid/stale Seerr session was not rejected before reading")

        cross_status, _, _ = json_request(
            SEERR_URL,
            f"/api/v1/request?requestedBy={request_id}&take=10&skip=0",
            cookie=denied_cookie,
            probe_container=probe,
        )
        if cross_status != 403:
            raise RuntimeError("Seerr did not deny cross-user request-list access")

        if not persisted_read_only:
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
    
        for container in containers:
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
            if container == seerr:
                mapped = json.loads(bindings)
                expected = mapped.get(f"{SEERR_PORT}/tcp", []) if isinstance(mapped, dict) else []
                if (
                    len(expected) != 1
                    or expected[0].get("HostIp") != "127.0.0.1"
                    or expected[0].get("HostPort") != str(seerr_host_port)
                    or len(mapped) != 1
                ):
                    raise RuntimeError("Disposable Seerr is not restricted to its runner-loopback test binding")
            elif bindings not in ("null", "{}"):
                raise RuntimeError("Disposable Seerr route probe unexpectedly has host port bindings")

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

        if persisted_read_only:
            if local_metadata_write:
                assert metadata_log is not None
                metadata_calls = metadata_log.read_text(encoding="utf-8").splitlines()
                allowed_metadata_calls = {"GET /3/search/multi", "GET /3/movie/731577", "GET /3/movie/731578", "GET /3/movie/731579", "GET /3/movie/731580", "GET /v1/movie/731578"}
                if not metadata_calls or any(
                    call not in allowed_metadata_calls for call in metadata_calls
                ):
                    safe_calls = ",".join(metadata_calls[:10]) or "none"
                    raise RuntimeError(f"Pinned Seerr metadata fixture calls were outside the fixed synthetic title: {safe_calls}")
                if arr_import_mode and metadata_calls.count("GET /3/movie/731578") < 2:
                    raise RuntimeError("The disposable Radarr request did not use the trusted local metadata fixture")
                if arr_import_mode and "GET /v1/movie/731578" not in metadata_calls:
                    raise RuntimeError("Pinned Radarr did not resolve the requested movie through its local metadata fixture")
                print(f"PASS: pinned disposable Seerr used only the trusted local HTTPS metadata fixture ({len(metadata_calls)} fixed-title calls); no external metadata network was available.")
                print("PASS: Seerr accepted one profile-bound request, returned pending status only to that profile, and reported the explicit duplicate without retrying the write.")
            else:
                print("Seerr persisted read-only smoke passed: pinned disposable Seerr, two profile-bound sessions, read-only own-list checks, and no content-request write endpoint call.")
        elif route_only:
            print("Seerr route smoke passed: disposable Jellyfin owner setup, two profile-bound local sessions, cross-user denial, no accepted content request, and private unavailable behavior.")
        else:
            print(
                "Seerr smoke passed: supported Jellyfin owner setup, two profile-bound local sessions reading their own lists, unmapped/mismatched/stale sessions rejected, cross-user list denial, request-permission denial before metadata lookup, Sonarr/Radarr root and quality profiles visible through Seerr, no accepted content request, and private unavailable behavior."
            )
    except Exception:
        print(f"Sanitized Seerr smoke stopped at stage: {stage}")
        for container in containers:
            if container in containers:
                sanitized_startup_diagnostics(container)
        if local_metadata_write and metadata_log and metadata_log.exists():
            # The fixture records method and path only, never query parameters.
            print("Sanitized synthetic metadata paths: " + ",".join(metadata_log.read_text(encoding="utf-8").splitlines()[-20:]))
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
