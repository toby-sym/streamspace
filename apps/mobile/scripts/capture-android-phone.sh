#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
capture_dir="$repo_root/apps/mobile/build/streamspace-phone-capture"
device_video=/sdcard/streamspace-phone-playback.mp4

mkdir -p "$capture_dir"
adb wait-for-device
recorder_pid=$(adb shell 'screenrecord --bit-rate 2500000 --time-limit 60 /sdcard/streamspace-phone-playback.mp4 >/dev/null 2>&1 & echo $!' | tr -d '\r')
sleep 1

test_status=0
(
  cd "$repo_root/apps/mobile"
  CONDUIT_P2P=1 ./gradlew --no-daemon :composeApp:connectedDebugAndroidTest \
    -Pandroid.testInstrumentationRunnerArguments.class=media.conduit.mobile.P2pPlaybackTest#media3PlaysAndSeeksSyntheticFixture \
    -Pandroid.testInstrumentationRunnerArguments.captureScreenshot=true
) || test_status=$?

adb shell kill -2 "$recorder_pid" >/dev/null 2>&1 || true
sleep 1
adb pull "$device_video" "$capture_dir/streamspace-phone-playback.mp4" || true
adb pull "/sdcard/Android/data/$CONDUIT_APPLICATION_ID/files/streamspace-phone-player.png" "$capture_dir/streamspace-phone-player.png" || true

cat > "$capture_dir/README.txt" <<'EOF'
Streamspace phone capture

Captured on a GitHub-hosted Android API 35 x86_64 Google APIs emulator.
The player test uses only the checked-in generated H.264/AAC MP4 fixture
and a temporary loopback HTTP range server. It exercises the native
Media3 player component, actual decode, progress, seek, and pause. It
does not sign in to a server, use an add-on, or prove physical-device
or production playback.
EOF

if [ "$test_status" -eq 0 ]; then
  test -s "$capture_dir/streamspace-phone-playback.mp4"
  test -s "$capture_dir/streamspace-phone-player.png"
fi
exit "$test_status"
