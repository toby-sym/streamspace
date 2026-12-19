#!/usr/bin/env python3
"""Resolve an immutable Android release version for an exact source commit."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

VERSION_RE = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
SOURCE_RE = re.compile(r"(?m)^Source commit: ([0-9a-f]{40})$")
VERSION_BODY_RE = re.compile(r"(?m)^Version name: ([0-9]+\.[0-9]+\.[0-9]+)$")
CODE_BODY_RE = re.compile(r"(?m)^Android version code: ([0-9]+)$")
RUN_BODY_RE = re.compile(r"(?m)^Workflow run ID: ([0-9]+)$")


def parse_version(value: str) -> tuple[int, int, int]:
    match = VERSION_RE.fullmatch(value)
    if not match:
        raise ValueError(f"Invalid Android release version: {value!r}; expected X.Y.Z")
    return tuple(int(part) for part in match.groups())


def resolve_release_version(
    releases: list[dict], tag_refs: list[str | dict], source_sha: str, requested_version: str, run_number: int
) -> dict:
    if not re.fullmatch(r"[0-9a-f]{40}", source_sha):
        raise ValueError("Source commit must be a full lowercase Git SHA.")
    if run_number < 1:
        raise ValueError("GitHub Actions run number must be positive.")

    existing = []
    for release in releases:
        body = release.get("body") or ""
        source = SOURCE_RE.search(body)
        if source and source.group(1) == source_sha:
            existing.append(release)
    if len(existing) > 1:
        raise ValueError("More than one Android release already references this source commit.")
    if existing:
        release = existing[0]
        tag = release.get("tag_name", "")
        match = re.fullmatch(r"android/v([0-9]+\.[0-9]+\.[0-9]+)", tag)
        body_version = VERSION_BODY_RE.search(release.get("body") or "")
        body_code = CODE_BODY_RE.search(release.get("body") or "")
        body_run = RUN_BODY_RE.search(release.get("body") or "")
        if not match or not body_version or not body_code or match.group(1) != body_version.group(1):
            raise ValueError("Existing release metadata for this source commit is incomplete or inconsistent.")
        if release.get("draft") and not body_run:
            raise ValueError("Existing draft release cannot be safely resumed without its workflow run ID.")
        version = match.group(1)
        if requested_version and requested_version != version:
            raise ValueError("This exact source commit already has a different immutable release version.")
        parse_version(version)
        return {
            "version": version,
            "tag": tag,
            "version_code": int(body_code.group(1)),
            "already_published": not bool(release.get("draft")),
            "resume_draft": bool(release.get("draft")),
            "source_run_id": int(body_run.group(1)) if body_run else None,
        }

    android_versions: set[tuple[int, int, int]] = set()
    for tag_ref in tag_refs:
        if isinstance(tag_ref, str):
            ref = tag_ref
        elif isinstance(tag_ref, dict) and isinstance(tag_ref.get("ref"), str):
            ref = tag_ref["ref"]
        else:
            raise ValueError("GitHub returned a tag ref with an unsupported shape.")
        name = ref.removeprefix("refs/tags/")
        match = re.fullmatch(r"android/v([0-9]+\.[0-9]+\.[0-9]+)", name)
        if match:
            android_versions.add(parse_version(match.group(1)))
    for release in releases:
        match = re.fullmatch(r"android/v([0-9]+\.[0-9]+\.[0-9]+)", release.get("tag_name", ""))
        if match:
            android_versions.add(parse_version(match.group(1)))

    latest = max(android_versions, default=(0, 1, 0))
    if requested_version:
        version_tuple = parse_version(requested_version)
        if version_tuple <= latest:
            raise ValueError("A new source commit must use a semantic version greater than every existing Android tag.")
    else:
        version_tuple = (latest[0], latest[1], latest[2] + 1)
    version = ".".join(str(part) for part in version_tuple)
    tag = f"android/v{version}"

    # The release workflow retains its run-number history. The original v0.1.0
    # used run number 1, so every new successful run gets a greater Android code.
    version_code = 1_000_000 + run_number
    if version_code <= 1_000_001 or version_code > 2_100_000_000:
        raise ValueError("Android version code is not a valid monotonic code for this workflow run.")
    return {
        "version": version,
        "tag": tag,
        "version_code": version_code,
        "already_published": False,
        "resume_draft": False,
        "source_run_id": None,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--releases", required=True, type=Path)
    parser.add_argument("--tag-refs", required=True, type=Path)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--requested-version", default="")
    parser.add_argument("--run-number", required=True, type=int)
    args = parser.parse_args()
    try:
        result = resolve_release_version(
            json.loads(args.releases.read_text()),
            json.loads(args.tag_refs.read_text()),
            args.source_sha,
            args.requested_version,
            args.run_number,
        )
    except (OSError, json.JSONDecodeError, ValueError) as error:
        print(f"::error::{error}", file=sys.stderr)
        return 1
    print(json.dumps(result, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
