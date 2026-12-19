#!/usr/bin/env bash
set -euo pipefail

apk="${1:?Usage: verify-android-apk.sh <apk> [output-file]}"
output_file="${2:-}"
sdk_root="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
aapt="${AAPT:-$sdk_root/build-tools/36.0.0/aapt}"
apksigner="${APKSIGNER:-$sdk_root/build-tools/36.0.0/apksigner}"

[[ -f "$apk" ]] || { echo "APK not found: $apk" >&2; exit 1; }
[[ -x "$aapt" ]] || { echo 'Android aapt from Build Tools 36.0.0 is required.' >&2; exit 1; }
[[ -x "$apksigner" ]] || { echo 'Android apksigner from Build Tools 36.0.0 is required.' >&2; exit 1; }

badging="$($aapt dump badging "$apk")"
manifest="$($aapt dump xmltree "$apk" AndroidManifest.xml)"
grep -Fq "package: name='uk.co.tobysym.streamspace'" <<<"$badging"
grep -Fq "application-label:'Streamspace'" <<<"$badging"
grep -Fq "sdkVersion:'26'" <<<"$badging"
grep -Fq 'android.intent.category.LEANBACK_LAUNCHER' <<<"$manifest"
grep -Fq 'android.intent.category.LAUNCHER' <<<"$manifest"
grep -Fq 'android.software.leanback' <<<"$manifest"
grep -Fq 'android.hardware.touchscreen' <<<"$manifest"

apk_members="$(unzip -Z1 "$apk")"
for abi in arm64-v8a armeabi-v7a x86_64; do
  grep -Eq "^lib/${abi}/libconduit_mobile\.so$" <<<"$apk_members" || {
    echo "The APK is missing the $abi mobile bridge." >&2
    exit 1
  }
done
"$apksigner" verify --verbose "$apk" >/dev/null

report="Streamspace Android APK verification\nPackage: uk.co.tobysym.streamspace\nLabel: Streamspace\nMinimum Android SDK: 26\nLauncher: phone and Leanback TV\nNative ABIs: arm64-v8a, armeabi-v7a, x86_64\nAPK signature: cryptographically verified\n"
if [[ -n "$output_file" ]]; then
  printf '%b' "$report" > "$output_file"
else
  printf '%b' "$report"
fi
