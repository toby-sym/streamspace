#!/bin/sh
set -eu

mode=${1:?Usage: capture-android-tv.sh navigation|playback}
case "$mode" in
  navigation)
    test_class=media.conduit.mobile.OfflineExperienceTest#televisionRemoteCanNavigateFromHomeToLibrary
    visual_test_class=media.conduit.mobile.OfflineExperienceTest#televisionLibraryCanBeCapturedWhileVisible
    screenshot_name=streamspace-tv-navigation.png
    output_name=streamspace-tv-navigation.mp4
    ;;
  playback)
    test_class=media.conduit.mobile.P2pPlaybackTest#media3PlaysAndSeeksSyntheticFixture
    visual_test_class=
    screenshot_name=streamspace-tv-player.png
    output_name=streamspace-tv-playback.mp4
    ;;
  *) echo "Unknown TV capture mode: $mode" >&2; exit 2 ;;
esac

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
capture_dir="$repo_root/apps/mobile/build/streamspace-tv-capture/$mode"
input_dir=${CAPTURE_INPUT_DIR:-apps/mobile/build/streamspace-tv-inputs}
case "$input_dir" in
  /*) ;;
  *) input_dir="$repo_root/$input_dir" ;;
esac
app_apk="$input_dir/streamspace-debug.apk"
test_apk="$input_dir/streamspace-debug-androidTest.apk"
device_video="/sdcard/$output_name"
device_recorder_log="/data/local/tmp/streamspace-tv-screenrecord.log"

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
    echo "Required Android TV capture APK is missing or empty: $apk" >&2
    exit 1
  fi
done

app_badging=$($aapt dump badging "$app_apk")
test_badging=$($aapt dump badging "$test_apk")
app_package=$(printf '%s\n' "$app_badging" | sed -n "s/^package: name='\\([^']*\\)'.*/\\1/p" | head -n 1)
test_package=$(printf '%s\n' "$test_badging" | sed -n "s/^package: name='\\([^']*\\)'.*/\\1/p" | head -n 1)
runner_class=androidx.test.runner.AndroidJUnitRunner
if [ -z "$app_package" ] || [ -z "$test_package" ]; then
  echo "Unable to read app/test package from APK metadata:" >&2
  printf '%s\n' "$app_badging" "$test_badging" | sed -n '/^package:/p' >&2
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

capture_device_state() {
  label=$1
  bounded_adb() {
    timeout 8s adb "$@" 2>&1 || true
  }
  {
    printf '\n=== Android TV device state: %s ===\n' "$label"
    printf '%s\n' '-- adb devices --'
    bounded_adb devices -l
    printf '%s\n' '-- boot state --'
    bounded_adb shell getprop sys.boot_completed
    printf '%s\n' '-- resumed activity --'
    bounded_adb shell dumpsys activity activities \
      | grep -E 'mResumedActivity|topResumedActivity|Resumed:|mFocusedApp' | tail -n 20 || true
    printf '%s\n' '-- focused window --'
    bounded_adb shell dumpsys window windows \
      | grep -E 'mCurrentFocus|mFocusedApp|mFocusedWindow|Window #[0-9]+' | tail -n 30 || true
    printf '%s\n' '-- focused input target --'
    bounded_adb shell dumpsys input \
      | grep -E 'FocusedApplications|FocusedWindows|mFocusedApplication|mFocusedWindow' | head -n 30 || true
    printf '%s\n' '-- lifecycle and input errors --'
    bounded_adb logcat -d -t 1200 -s ActivityTaskManager:I WindowManager:I InputDispatcher:E AndroidRuntime:E \
      | tail -n 100 || true
  } >> "$capture_dir/device-diagnostics.txt"
}

capture_device_state before-instrumentation
timeout 8s adb exec-out screencap -p > "$capture_dir/screen-before-instrumentation.png" 2>/dev/null || true

test_status=0
recorder_pid=$(adb shell "screenrecord --bit-rate 4000000 --time-limit 60 $device_video >$device_recorder_log 2>&1 & echo \$!" | tr -d '\r')
case "$recorder_pid" in
  ''|*[!0-9]*) echo "Android TV screenrecord did not return a process ID" >&2; exit 1 ;;
esac
sleep 1
if ! adb shell "kill -0 $recorder_pid" >/dev/null 2>&1; then
  adb pull "$device_recorder_log" "$capture_dir/screenrecord.log" || true
  echo "Android TV screenrecord exited before the test started" >&2
  exit 1
fi

run_instrumentation() {
  class_name=$1
  {
    printf '\n=== %s ===\n' "$class_name"
    adb shell am instrument -w -r -e class "$class_name" -e captureDevice tv \
      "$test_package/$runner_class"
  } >> "$capture_dir/instrumentation.txt" 2>&1 || test_status=$?
}
run_instrumentation "$test_class"
if [ -n "$visual_test_class" ]; then
  run_instrumentation "$visual_test_class"
fi
cat "$capture_dir/instrumentation.txt"

adb shell kill -2 "$recorder_pid" >/dev/null 2>&1 || true
sleep 1
adb pull "$device_video" "$capture_dir/$output_name" || true
adb pull "$device_recorder_log" "$capture_dir/screenrecord.log" || true
capture_device_state after-instrumentation
timeout 8s adb exec-out screencap -p > "$capture_dir/screen-after-instrumentation.png" 2>/dev/null || true
screenshot_status=0
adb exec-out run-as "$app_package" cat "files/$screenshot_name" \
  > "$capture_dir/$screenshot_name" || screenshot_status=$?

cat > "$capture_dir/README.txt" <<EOF
Streamspace Android TV $mode capture

Captured on a GitHub-hosted Android API 36 x86_64 Android TV emulator.
This run uses the checked-in synthetic test account and generated local
H.264/AAC media only. It does not use a production server or add-on and
does not prove behavior on a physical television device.

Navigation mode sends D-pad keys and verifies that the selected Library rail
control also owns input focus before capturing the screen. Playback mode checks
local fixture decode and seek, then records the player screen.
EOF

if [ -s "$capture_dir/$screenshot_name" ]; then
  python3 - "$capture_dir/$screenshot_name" <<'PY'
import sys
from pathlib import Path

png_path = Path(sys.argv[1])
if png_path.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
    raise SystemExit("Android TV screenshot is not a PNG image")
print(f"Verified Android TV screenshot PNG ({png_path.stat().st_size} bytes)")
PY
fi

if [ "$test_status" -eq 0 ]; then
  test -s "$capture_dir/$output_name"
  test -s "$capture_dir/$screenshot_name"
  test "$screenshot_status" -eq 0
  python3 - "$capture_dir/$output_name" <<'PY'
import sys
from pathlib import Path

mp4_path = Path(sys.argv[1])
recording = mp4_path.read_bytes()
if len(recording) < 1_000 or recording[4:8] != b"ftyp":
    raise SystemExit("Android TV screen recording is not a valid MP4 container")
if any(box not in recording for box in (b"moov", b"mdat", b"avc1")):
    raise SystemExit("Android TV MP4 is missing movie, media, or H.264 video data")
print(f"Verified Android TV H.264 MP4 container ({len(recording)} bytes)")
PY
fi
if [ "$test_status" -ne 0 ]; then
  exit "$test_status"
fi
exit "$screenshot_status"
