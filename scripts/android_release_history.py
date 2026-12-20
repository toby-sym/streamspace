#!/usr/bin/env python3
"""Read Android release metadata with the workflow's authenticated gh client."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Callable


def api_list(repo: str, endpoint: str, runner: Callable = subprocess.run) -> list:
    if not os.environ.get("GH_TOKEN"):
        raise RuntimeError("GH_TOKEN is required for authenticated GitHub API reads.")

    result = runner(
        ["gh", "api", f"repos/{repo}/{endpoint}"],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
    )
    if result.returncode:
        raise RuntimeError(f"GitHub API request failed for {endpoint} (gh exit {result.returncode}).")
    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise RuntimeError(f"GitHub API returned invalid JSON for {endpoint}.") from error
    if not isinstance(data, list):
        raise RuntimeError(f"GitHub API returned an unexpected response for {endpoint}.")
    return data


def fetch_release_history(
    repo: str,
    releases_path: Path,
    tag_refs_path: Path,
    runner: Callable = subprocess.run,
) -> None:
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
        raise ValueError("Repository must be in owner/name form.")

    releases = api_list(repo, "releases?per_page=100", runner)
    tag_refs = api_list(repo, "git/matching-refs/tags/android/", runner)
    releases_path.write_text(json.dumps(releases, separators=(",", ":")) + "\n")
    tag_refs_path.write_text(json.dumps(tag_refs, separators=(",", ":")) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    parser.add_argument("--releases", required=True, type=Path)
    parser.add_argument("--tag-refs", required=True, type=Path)
    args = parser.parse_args()
    try:
        fetch_release_history(args.repo, args.releases, args.tag_refs)
    except (OSError, RuntimeError, ValueError) as error:
        print(f"::error::{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
