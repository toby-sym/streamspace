#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
version="${1:-}"
build_number="${2:-}"
output_dir="${3:-$repo_root/target/release/bundle/ios}"
bundle_identifier="${STREAMSPACE_IOS_BUNDLE_ID:-uk.co.tobysym.streamspace}"

if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "Usage: $0 <semantic-version> <numeric-build-number> [output-directory]" >&2
  exit 1
fi

if [[ ! "$build_number" =~ ^[0-9]+$ ]]; then
  echo "The iOS build number must be numeric." >&2
  exit 1
fi

[[ "$(uname -s)" == "Darwin" ]] || {
  echo "The iOS IPA must be built on macOS with Xcode installed." >&2
  exit 1
}

command -v xcodegen >/dev/null || {
  echo "XcodeGen is required to generate the iOS project." >&2
  exit 1
}

marketing_version="${version%%-*}"
derived_data="$(mktemp -d "${TMPDIR:-/tmp}/streamspace-ios-package.XXXXXX")"
trap 'rm -rf "$derived_data"' EXIT

(
  cd "$repo_root/apps/mobile/iosApp"
  xcodegen generate
  xcodebuild \
    -project ConduitMobileSpike.xcodeproj \
    -scheme ConduitMobileSpike \
    -configuration Release \
    -sdk iphoneos \
    -destination "generic/platform=iOS" \
    -derivedDataPath "$derived_data" \
    CODE_SIGNING_ALLOWED=NO \
    CODE_SIGNING_REQUIRED=NO \
    MARKETING_VERSION="$marketing_version" \
    CURRENT_PROJECT_VERSION="$build_number" \
    PRODUCT_BUNDLE_IDENTIFIER="$bundle_identifier" \
    PRODUCT_NAME=Streamspace \
    build
)

app="$derived_data/Build/Products/Release-iphoneos/Streamspace.app"
info_plist="$app/Info.plist"
executable="$app/Streamspace"

test -d "$app"
test -f "$info_plist"
test -x "$executable"
test "$(plutil -extract CFBundleIdentifier raw "$info_plist")" = "$bundle_identifier"
test "$(plutil -extract CFBundleDisplayName raw "$info_plist")" = "Streamspace"
test "$(plutil -extract CFBundleExecutable raw "$info_plist")" = "Streamspace"
test "$(plutil -extract CFBundleShortVersionString raw "$info_plist")" = "$marketing_version"
test "$(plutil -extract CFBundleVersion raw "$info_plist")" = "$build_number"
sdk_name="$(plutil -extract DTSDKName raw "$info_plist")"
case "$sdk_name" in
  iphoneos2[6-9].*|iphoneos[3-9][0-9].*) ;;
  *)
    echo "The packaged iOS application used legacy SDK $sdk_name; iOS 26 or newer is required." >&2
    exit 1
    ;;
esac

archs="$(lipo -archs "$executable")"
test "$archs" = "arm64" || {
  echo "The packaged iOS device application must contain only arm64 (found: $archs)." >&2
  exit 1
}

payload="$derived_data/ipa/Payload"
mkdir -p "$payload" "$output_dir"
ditto "$app" "$payload/Streamspace.app"

ipa="$output_dir/Streamspace-${version}-ios-arm64-unsigned.ipa"
checksum="$ipa.sha256"
rm -f "$ipa" "$checksum"
ditto -c -k --norsrc --noextattr --noqtn --noacl --keepParent "$payload" "$ipa"
ipa_members="$(unzip -Z1 "$ipa")"
grep -Fq 'Payload/Streamspace.app/Info.plist' <<<"$ipa_members"
grep -Fq 'Payload/Streamspace.app/Streamspace' <<<"$ipa_members"

(
  cd "$output_dir"
  shasum -a 256 "$(basename "$ipa")" > "$(basename "$checksum")"
)

ls -lh "$ipa" "$checksum"
