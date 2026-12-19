#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
capture_dir="$repo_root/apps/mobile/build/streamspace-phone-capture"
input_dir=${CAPTURE_INPUT_DIR:-apps/mobile/build/streamspace-phone-inputs}
case "$input_dir" in
  /*) ;;
  *) input_dir="$repo_root/$input_dir" ;;
esac
app_apk="$input_dir/streamspace-debug.apk"
test_apk="$input_dir/streamspace-debug-androidTest.apk"
device_video=/sdcard/streamspace-phone-playback.mp4
device_recorder_log=/data/local/tmp/streamspace-screenrecord.log

aapt=
for candidate in "$ANDROID_HOME"/build-tools/*/aapt; do
  if [ -x "$candidate" ]; then
    aapt=$candidate
  fi
done
if [ -z "$aapt" ]; then
  echo "No executable aapt was found under $ANDROID_HOME/build-tools" >&2
  exit 1
fi
for apk in "$app_apk" "$test_apk"; do
  if [ ! -s "$apk" ]; then
    echo "Required phone capture APK is missing or empty: $apk" >&2
    exit 1
  fi
done

app_badging=$($aapt dump badging "$app_apk")
test_badging=$($aapt dump badging "$test_apk")
app_package=$(printf '%s\n' "$app_badging" | sed -n "s/^package: name='\\([^']*\\)'.*/\\1/p" | head -n 1)
test_package=$(printf '%s\n' "$test_badging" | sed -n "s/^package: name='\\([^']*\\)'.*/\\1/p" | head -n 1)
instrumentation_line=$(printf '%s\n' "$test_badging" | sed -n 's/^instrumentation: //p' | head -n 1)
runner_class=$(printf '%s\n' "$instrumentation_line" | sed -n "s/.*name='\\([^']*\\)'.*/\\1/p")
target_package=$(printf '%s\n' "$instrumentation_line" | sed -n "s/.*targetPackage='\\([^']*\\)'.*/\\1/p")
if [ -z "$app_package" ] || [ -z "$test_package" ] || [ -z "$runner_class" ] || [ -z "$target_package" ]; then
  echo "Unable to read app/test package and instrumentation runner from APK metadata" >&2
  exit 1
fi
if [ "$app_package" != "$target_package" ]; then
  echo "Instrumentation target package does not match app package" >&2
  exit 1
fi

mkdir -p "$capture_dir"
adb wait-for-device
adb install -r "$app_apk"
adb install -r "$test_apk"
if ! adb shell "pm path $app_package" >/dev/null; then
  echo "App APK was not installed under its metadata package" >&2
  exit 1
fi
if ! adb shell "pm path $test_package" >/dev/null; then
  echo "Instrumentation APK was not installed under its metadata package" >&2
  exit 1
fi
adb shell "rm -f $device_video $device_recorder_log"

test_status=0
instrumentation_class=media.conduit.mobile.P2pPlaybackTest#media3PlaysAndSeeksSyntheticFixture
recorder_pid=$(adb shell "screenrecord --bit-rate 2500000 --time-limit 30 $device_video >$device_recorder_log 2>&1 & echo \$!" | tr -d '\r')
case "$recorder_pid" in
  ''|*[!0-9]*) echo "Android screenrecord did not return a process ID" >&2; exit 1 ;;
esac
sleep 1
if ! adb shell "kill -0 $recorder_pid" >/dev/null 2>&1; then
  adb pull "$device_recorder_log" "$capture_dir/screenrecord.log" || true
  echo "Android screenrecord exited before the test started" >&2
  exit 1
fi

adb shell am instrument -w -r -e class "$instrumentation_class" \
  "$test_package/$runner_class" > "$capture_dir/instrumentation.txt" 2>&1 || test_status=$?
cat "$capture_dir/instrumentation.txt"

adb shell kill -2 "$recorder_pid" >/dev/null 2>&1 || true
sleep 1
adb pull "$device_video" "$capture_dir/streamspace-phone-playback.mp4" || true
adb pull "$device_recorder_log" "$capture_dir/screenrecord.log" || true
screenshot_status=0
adb exec-out run-as "$app_package" cat "/sdcard/Android/data/$app_package/files/streamspace-phone-player.png" \
  > "$capture_dir/streamspace-phone-player.png" || screenshot_status=$?

cat > "$capture_dir/README.txt" <<'EOF'
Streamspace phone capture

Captured on a GitHub-hosted Android API 35 x86_64 Google APIs phone emulator.
The player test uses only the checked-in generated H.264/AAC MP4 fixture
and a temporary loopback HTTP range server. It exercises the native
Media3 player component, actual decode, progress, seek, and pause. It
does not sign in to a server, use an add-on, or prove physical-device
or production playback.
EOF

if [ "$test_status" -eq 0 ]; then
  test -s "$capture_dir/streamspace-phone-playback.mp4"
  test -s "$capture_dir/streamspace-phone-player.png"
  test "$screenshot_status" -eq 0
  python3 - "$capture_dir/streamspace-phone-player.png" "$capture_dir/streamspace-phone-playback.mp4" <<'PY'
import json
import subprocess
import sys
from pathlib import Path

png_path, mp4_path = map(Path, sys.argv[1:])
if png_path.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
    raise SystemExit("Player screenshot is not a PNG image")
probe = subprocess.run(
    ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
     "stream=codec_name,width,height", "-show_entries", "format=duration", "-of", "json", str(mp4_path)],
    check=True, capture_output=True, text=True,
)
data = json.loads(probe.stdout)
video = data.get("streams", [{}])[0]
duration = float(data.get("format", {}).get("duration", 0))
if video.get("codec_name") != "h264" or not video.get("width") or not video.get("height"):
    raise SystemExit("Phone screen recording has no valid H.264 video stream")
if not 1 <= duration <= 30.5:
    raise SystemExit(f"Unexpected screen recording duration: {duration:.2f}s")
print(f"Verified emulator capture: {video['width']}x{video['height']} H.264, {duration:.1f}s")
PY
fi
if [ "$test_status" -ne 0 ]; then
  exit "$test_status"
fi
exit "$screenshot_status"
