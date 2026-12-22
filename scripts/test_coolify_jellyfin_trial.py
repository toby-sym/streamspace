#!/usr/bin/env python3
"""Validate the opt-in release-based Jellyfin browse Compose without starting containers."""
import json
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = ROOT / "compose.coolify.jellyfin-trial.yaml"
FAKE = {
    "POSTGRES_PASSWORD": "compose-test-postgres",
    "BETTER_AUTH_SECRET": "compose-test-auth-secret",
    "ADDON_ENCRYPTION_KEY": "0" * 64,
    "CONDUIT_URL": "https://streamspace.example.test",
    "STREAMSPACE_MEDIA_ROOT": "/tmp/streamspace-media-fixture",
}

def render(extra=None):
    env = os.environ.copy()
    env.update(FAKE)
    if extra:
        env.update(extra)
    result = subprocess.run(
        ["docker", "compose", "-f", str(COMPOSE), "config", "--format", "json"],
        cwd=ROOT, env=env, check=True, capture_output=True, text=True,
    )
    return json.loads(result.stdout)

def main():
    disabled = render()
    assert set(disabled["services"]) == {"postgres", "server", "web", "jellyfin"}
    assert disabled["services"]["postgres"]["volumes"][0]["source"] == "streamspace-postgres"
    assert disabled["services"]["server"]["environment"]["STREAMSPACE_JELLYFIN_URL"] == ""
    assert disabled["services"]["server"]["environment"]["STREAMSPACE_JELLYFIN_LIBRARY_ID"] == ""
    assert disabled["services"]["server"]["environment"]["STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON"] == ""
    assert disabled["services"]["server"]["environment"]["STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP"] == "false"

    fake_grants = '{"00000000-0000-4000-8000-000000000001":{"userId":"fixture-user","accessToken":"synthetic-token-value-12345"}}'
    enabled = render({
        "STREAMSPACE_JELLYFIN_URL": "http://jellyfin:8096",
        "STREAMSPACE_JELLYFIN_LIBRARY_ID": "synthetic-library",
        "STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON": fake_grants,
        "STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP": "true",
    })
    for key in (
        "STREAMSPACE_JELLYFIN_URL",
        "STREAMSPACE_JELLYFIN_LIBRARY_ID",
        "STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON",
        "STREAMSPACE_JELLYFIN_ALLOW_PRIVATE_COMPOSE_HTTP",
    ):
        assert key in enabled["services"]["server"]["environment"]
        assert key not in enabled["services"]["web"].get("environment", {})
        assert key not in enabled["services"]["jellyfin"].get("environment", {})
        assert key not in enabled["services"]["postgres"].get("environment", {})
    assert enabled["services"]["server"]["environment"]["STREAMSPACE_JELLYFIN_PROFILE_GRANTS_JSON"] == fake_grants
    assert "ports" not in enabled["services"]["jellyfin"]
    assert enabled["services"]["web"]["expose"] == ["8080"]
    print("Jellyfin-only Compose renders disabled and enabled server-only settings; no images started.")

if __name__ == "__main__":
    main()
