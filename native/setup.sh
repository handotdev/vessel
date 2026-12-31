#!/bin/sh
# Fetch the immutable release into the project, with no global links or installer.
set -eu
cd "$(dirname "$0")"
version=$(cat blood.version)
work="$(cd .. && pwd)/.work/blood"
case "${1:-$(uname -sm)}" in
  "Darwin arm64"|macos-arm64) target=macos-arm64; hash=67037f4b13d6e8eacfd9f320dac2a02f9f6fe393263bed06d02ba281db2d9ee1 ;;
  "Linux aarch64"|linux-arm64) target=linux-arm64; hash=657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce ;;
  "Linux x86_64"|linux-x86_64) target=linux-x86_64; hash=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b ;;
  *) echo "No pinned Blood toolchain for this host" >&2; exit 1 ;;
esac
mkdir -p "$work/home"
file="blood-$version-$target.tar.gz"
verify_archive() {
  if command -v sha256sum >/dev/null; then
    echo "$hash  $1" | sha256sum -c -
  else
    echo "$hash  $1" | shasum -a 256 -c -
  fi
}
cd "$work"
if [ ! -f "$file" ]; then
  curl -q -fsSL --retry 2 "https://github.com/anomalyco/blood/releases/download/v$version/$file" -o "$file.partial"
  verify_archive "$file.partial"
  mv "$file.partial" "$file"
else
  verify_archive "$file"
fi
if [ "${2:-}" = "--archive-only" ]; then exit 0; fi
# Keep old compilers usable for archived builds without ever selecting them for this pin.
mkdir -p "$version"
target="$version/$target"
if [ ! -f "$target/std-store/sysroot.k2" ] || [ ! -x "$target/blood" ]; then
  stage=$(mktemp -d "$target.XXXXXX")
  tar -xzf "$file" -C "$stage"
  test -x "$stage/blood"
  test -f "$stage/std-store/sysroot.k2"
  if [ -e "$target" ]; then
    echo "Incomplete $target toolchain. Move it aside and retry." >&2
    exit 1
  fi
  mv "$stage" "$target"
fi
banner=$(HOME="$work/home" BLOOD_CALLS=0 "$work/$target/blood" --version)
case "$banner" in
  "blood $version "*) printf '%s\n' "$banner" ;;
  *) echo "Expected Blood $version, got: $banner" >&2; exit 1 ;;
esac
