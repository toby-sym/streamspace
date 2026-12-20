#!/usr/bin/env python3
"""Check local Seerr readiness without authentication or media requests."""

from __future__ import annotations

import argparse
import ipaddress
import json
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass


DEFAULT_BASE_URL = "http://127.0.0.1:5055"
STATUS_QUERY = "checkUpdateAvailable=false"
MAX_RESPONSE_BYTES = 64 * 1024


@dataclass(frozen=True)
class Readiness:
    ready: bool
    message: str


def local_status_url(base_url: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(base_url)
        hostname = parsed.hostname
        if (
            parsed.scheme not in {"http", "https"}
            or not hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError
        if hostname.lower() != "localhost" and not ipaddress.ip_address(hostname).is_loopback:
            raise ValueError
        if parsed.port is not None and not 1 <= parsed.port <= 65535:
            raise ValueError
    except (ValueError, TypeError):
        raise ValueError("Use an HTTP(S) loopback base URL without credentials or query parameters") from None

    prefix = parsed.path.rstrip("/")
    return urllib.parse.urlunsplit(
        (parsed.scheme, parsed.netloc, f"{prefix}/api/v1/status", STATUS_QUERY, "")
    )


def check_readiness(base_url: str, timeout: float = 3.0) -> Readiness:
    try:
        status_url = local_status_url(base_url)
    except ValueError as error:
        return Readiness(False, str(error))

    request = urllib.request.Request(
        status_url,
        headers={"Accept": "application/json"},
        method="GET",
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            if response.status != 200:
                return Readiness(False, f"status endpoint returned HTTP {response.status}")
            body = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as error:
        return Readiness(False, f"status endpoint returned HTTP {error.code}")
    except (urllib.error.URLError, TimeoutError, OSError):
        return Readiness(False, "status endpoint gave no HTTP response")

    if len(body) > MAX_RESPONSE_BYTES:
        return Readiness(False, "status response exceeded the size limit")
    try:
        payload = json.loads(body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return Readiness(False, "status endpoint returned invalid JSON")
    if (
        not isinstance(payload, dict)
        or not isinstance(payload.get("version"), str)
        or not isinstance(payload.get("commitTag"), str)
        or not isinstance(payload.get("restartRequired"), bool)
    ):
        return Readiness(False, "status endpoint did not return Seerr readiness fields")
    return Readiness(True, "status endpoint returned Seerr readiness fields")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--base-url",
        default=DEFAULT_BASE_URL,
        help="local Seerr URL (loopback only; default: http://127.0.0.1:5055)",
    )
    args = parser.parse_args()
    result = check_readiness(args.base_url)
    print(f"Seerr {'ready' if result.ready else 'not ready'}: {result.message}.")
    return 0 if result.ready else 1


if __name__ == "__main__":
    raise SystemExit(main())
