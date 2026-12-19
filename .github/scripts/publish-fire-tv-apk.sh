#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 7 ]]; then
  echo "usage: publish-fire-tv-apk.sh (--dry-run|--publish) ARTIFACT_DIR TAG SOURCE_SHA REPOSITORY CERT_SHA256 APK_SHA256" >&2
  exit 2
fi

mode=$1
artifact_dir=$2
release_tag=$3
source_sha=$4
repository=$5
signing_cert_sha256=$6
apk_sha256=$7

[[ "$mode" == "--dry-run" || "$mode" == "--publish" ]]
[[ "$artifact_dir" == /* && -d "$artifact_dir" ]]
artifact_dir=$(cd -- "$artifact_dir" && pwd -P)
[[ "$release_tag" == "android/v0.1.0" ]]
[[ "$source_sha" == "de8ad3156b1d36e9924c113d11ce0945cd1425cc" ]]
[[ "$repository" == "toby-sym/streamspace" ]]
[[ "$signing_cert_sha256" == "2C561A3C999188C46FECEBF2A761D55F72C72B62A79622A660AFC78F62C0558C" ]]
[[ "$apk_sha256" == "00b0a685dbbc58430772257b87afc38a6d9102a5038fa9926938a59c4bf7feee" ]]

apk="$artifact_dir/Streamspace-Android-TV.apk"
checksum="$artifact_dir/Streamspace-Android-TV.apk.sha256"
verification="$artifact_dir/verification.txt"
certificate="$artifact_dir/certificate-sha256.txt"
for asset in "$apk" "$checksum" "$verification" "$certificate"; do
  [[ -s "$asset" ]]
  [[ "$(realpath -e -- "$asset")" == "$artifact_dir/"* ]]
done
extra_directory=$(find "$artifact_dir" -mindepth 1 -maxdepth 1 -type d -print -quit)
[[ -z "$extra_directory" ]]

(cd "$artifact_dir" && sha256sum --check Streamspace-Android-TV.apk.sha256)
actual_apk_sha256=$(sha256sum "$apk" | awk '{print $1}')
[[ "$actual_apk_sha256" == "$apk_sha256" ]]
grep -Fq 'Package: uk.co.tobysym.streamspace' "$verification"
grep -Fq 'Launcher: phone and Leanback TV' "$verification"
grep -Fq 'APK signature: cryptographically verified' "$verification"
grep -Fq "APK certificate SHA-256: $signing_cert_sha256" "$verification"
grep -Fxq "APK certificate SHA-256: $signing_cert_sha256" "$certificate"

gh_args=(
  release create "$release_tag"
  "$apk" "$checksum" "$verification" "$certificate"
  --repo "$repository"
  --target "$source_sha"
  --title 'Streamspace Android TV v0.1.0'
  --notes 'Signed Streamspace Android TV APK built from the release branch. Source and signing verification are included alongside the APK.'
)

if [[ "$mode" == "--dry-run" ]]; then
  printf 'Verified publication command: gh'
  printf ' %q' "${gh_args[@]}"
  printf '\n'
  exit 0
fi

[[ -n "${GH_TOKEN:-}" ]]
gh "${gh_args[@]}"
