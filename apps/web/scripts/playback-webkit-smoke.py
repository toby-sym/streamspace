#!/usr/bin/env python3
"""Run the local synthetic playback smoke through Playwright's desktop WebKit."""

from __future__ import annotations

import os
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright


APP_DIR = Path(__file__).resolve().parent.parent
APP_URL = "https://localhost:3000/playback-smoke.html?tls=1&apiHost=localhost"
MEDIA_ORIGIN = "https://127.0.0.1:3001"
EPISODE_SELECTOR = '[data-video-id="local-playback-smoke-episode"]'
SEARCH_LABEL = "Search or paste a link"


def wait_for_port(port: int, process: subprocess.Popen, label: str) -> None:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"{label} exited before becoming ready (status {process.returncode}).")
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                return
        except OSError:
            time.sleep(0.2)
    raise RuntimeError(f"{label} did not listen on port {port} within 60 seconds.")


def wait_for_playback(page, label: str) -> None:
    page.wait_for_function(
        """() => {
          const video = document.querySelector('video')
          return video && video.readyState >= 2 && !video.paused &&
            video.videoWidth > 0 && video.currentTime > 0.4
        }""",
        timeout=30_000,
    )
    state = page.locator("video").evaluate(
        "video => ({ currentSrc: video.currentSrc, currentTime: video.currentTime, width: video.videoWidth })"
    )
    if state["width"] <= 0 or state["currentTime"] <= 0.4:
        raise RuntimeError(f"{label} did not decode and advance: {state}.")


def seek_to_ten_seconds(page, label: str) -> tuple[float, float]:
    before = page.locator("video").evaluate("video => video.currentTime")
    page.locator('input[aria-label="Seek"]').evaluate(
        """slider => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
          setter.call(slider, '10')
          slider.dispatchEvent(new Event('input', { bubbles: true }))
          slider.dispatchEvent(new Event('change', { bubbles: true }))
        }"""
    )
    page.wait_for_function("document.querySelector('video').currentTime >= 9.5", timeout=10_000)
    after = page.locator("video").evaluate("video => video.currentTime")
    if after < 9.5 or after <= before + 2:
        raise RuntimeError(f"{label} seek did not reach ten seconds: {before:.1f}s -> {after:.1f}s.")
    return before, after


def open_fixture_source(page, source_name: str) -> None:
    page.goto(APP_URL, wait_until="load", timeout=30_000)
    page.get_by_label(SEARCH_LABEL).fill("local playback smoke")
    page.get_by_role("button", name="Open Local Playback Smoke Series details").wait_for(timeout=30_000)
    page.get_by_role("button", name="Open Local Playback Smoke Series details").click()
    page.locator(EPISODE_SELECTOR).wait_for(timeout=30_000)
    page.locator(EPISODE_SELECTOR).click()
    source = page.get_by_role("button", name=f"Play {source_name}")
    source.wait_for(timeout=30_000)
    source.click()


def run_smoke() -> None:
    with tempfile.TemporaryDirectory(prefix="streamspace-webkit-playback-") as temp:
        key_path = Path(temp) / "local.key"
        cert_path = Path(temp) / "local.crt"
        subprocess.run(
            [
                os.environ.get("OPENSSL_BIN", "openssl"),
                "req", "-x509", "-newkey", "rsa:2048", "-keyout", str(key_path),
                "-out", str(cert_path), "-days", "1", "-nodes", "-subj", "/CN=localhost",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        env = os.environ.copy()
        env["STREAMSPACE_PLAYBACK_SMOKE_TLS_KEY"] = str(key_path)
        env["STREAMSPACE_PLAYBACK_SMOKE_TLS_CERT"] = str(cert_path)
        env.pop("STREAMSPACE_PLAYBACK_SMOKE_NAMED_HOSTS", None)

        fixture_lines: list[str] = []
        fixture = subprocess.Popen(
            ["node", "scripts/playback-smoke-servers.mjs"], cwd=APP_DIR, env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
        )

        def collect_fixture_output() -> None:
            assert fixture.stdout is not None
            for line in fixture.stdout:
                fixture_lines.append(line.rstrip())
                print(line, end="", flush=True)

        threading.Thread(target=collect_fixture_output, daemon=True).start()
        vite = None
        try:
            for port, label in [
                (3001, "media fixture"),
                (3002, "add-on fixture"),
                (3003, "API fixture"),
                (3004, "HTTP-only fixture"),
            ]:
                wait_for_port(port, fixture, label)
            vite = subprocess.Popen(
                ["pnpm", "run", "dev", "--host", "127.0.0.1", "--port", "3000", "--strictPort"],
                cwd=APP_DIR,
                env=env,
            )
            wait_for_port(3000, vite, "Vite dev server")

            with sync_playwright() as playwright:
                browser = playwright.webkit.launch(headless=True)
                context = browser.new_context(ignore_https_errors=True)
                page = context.new_page()
                try:
                    open_fixture_source(page, "Generated H.264/AAC HTTPS fixture")
                    wait_for_playback(page, "WebKit MP4 fixture")
                    mp4 = page.locator("video").evaluate("video => video.currentSrc")
                    if not mp4.startswith(f"{MEDIA_ORIGIN}/fixture.mp4"):
                        raise RuntimeError(f"MP4 was not played directly from the media fixture: {mp4}.")
                    mp4_before, mp4_after = seek_to_ten_seconds(page, "WebKit MP4 fixture")
                    print(f"PASS desktop WebKit MP4 decode/play/seek: {mp4_before:.1f}s -> {mp4_after:.1f}s, direct source.")

                    page.goto("about:blank")
                    hls_support = page.evaluate(
                        """() => {
                          const video = document.createElement('video')
                          return {
                            appleMime: video.canPlayType('application/vnd.apple.mpegurl'),
                            xMime: video.canPlayType('application/x-mpegURL'),
                          }
                        }"""
                    )
                    supported = [value for value in hls_support.values() if value in ("maybe", "probably")]
                    print(f"WebKit native HLS canPlayType: {hls_support}.")
                    if not supported:
                        raise RuntimeError(
                            "WebKit reported no native HLS support; native HLS playback was not tested, so this smoke fails explicitly."
                        )

                    open_fixture_source(page, "Generated H.264/AAC HLS HTTPS fixture")
                    wait_for_playback(page, "WebKit HLS fixture")
                    hls_src = page.locator("video").evaluate("video => video.currentSrc")
                    if not hls_src.startswith(f"{MEDIA_ORIGIN}/fixture.m3u8"):
                        raise RuntimeError(f"WebKit did not use the native direct HLS playlist path: {hls_src}.")
                    hls_before, hls_after = seek_to_ten_seconds(page, "WebKit HLS fixture")
                    saw_playlist = any(
                        "[media] GET fixture.m3u8" in line for line in fixture_lines
                    )
                    saw_segment_log = any("[media] GET segment" in line for line in fixture_lines)
                    if not saw_playlist or not saw_segment_log:
                        raise RuntimeError(
                            "The native HLS source played, but the fixture server did not confirm both playlist and segment requests."
                        )
                    print(
                        f"PASS desktop WebKit native HLS decode/play/seek: {hls_before:.1f}s -> {hls_after:.1f}s; "
                        "direct playlist and segment requests observed."
                    )
                finally:
                    context.close()
                    browser.close()
        finally:
            for process in (vite, fixture):
                if process is None or process.poll() is not None:
                    continue
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


if __name__ == "__main__":
    try:
        run_smoke()
    except Exception as error:
        raise SystemExit(f"FAIL desktop WebKit playback smoke: {error}") from error
