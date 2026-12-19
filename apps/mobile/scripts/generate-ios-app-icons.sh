#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source_svg="$repo_root/apps/web/public/streamspace-mark.svg"
icon_set="$repo_root/apps/mobile/iosApp/ConduitMobileSpike/Assets.xcassets/AppIcon.appiconset"

command -v inkscape >/dev/null || {
  echo 'Inkscape is required to render the tracked Streamspace mark into iOS app-icon sizes.' >&2
  exit 1
}
command -v magick >/dev/null || {
  echo 'ImageMagick is required to resize the rendered iOS app icon.' >&2
  exit 1
}
[[ -f "$source_svg" ]] || { echo "Brand mark not found: $source_svg" >&2; exit 1; }
inkscape_profile="$(mktemp -d "${TMPDIR:-/tmp}/streamspace-inkscape.XXXXXX")"
icon_temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/streamspace-icons.XXXXXX")"
master_icon="$icon_temp_dir/master.png"
trap 'rm -rf "$inkscape_profile" "$icon_temp_dir"' EXIT
mkdir -p "$inkscape_profile/cache"
XDG_CACHE_HOME="$inkscape_profile/cache" XDG_CONFIG_HOME="$inkscape_profile" inkscape "$source_svg" \
  --export-filename="$master_icon" \
  --export-width=1024 \
  --export-height=1024 \
  --export-background='#0B1220' \
  --export-background-opacity=1

render_icon() {
  local filename="$1"
  local pixels="$2"
  magick "$master_icon" -filter Lanczos -resize "${pixels}x${pixels}!" "$icon_set/$filename"
}

render_icon AppIcon-20x20@2x.png 40
render_icon AppIcon-20x20@3x.png 60
render_icon AppIcon-29x29@2x.png 58
render_icon AppIcon-29x29@3x.png 87
render_icon AppIcon-40x40@2x.png 80
render_icon AppIcon-40x40@3x.png 120
render_icon AppIcon-60x60@2x.png 120
render_icon AppIcon-60x60@3x.png 180
render_icon AppIcon-76x76@1x.png 76
render_icon AppIcon-76x76@2x.png 152
render_icon AppIcon-83.5x83.5@2x.png 167
render_icon AppIcon-1024x1024@1x.png 1024
