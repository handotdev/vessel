#!/bin/sh
# Fetch the immutable release into the project, with no global links or installer.
set -eu
cd "$(dirname "$0")"
version=$(cat blood.version)
work="$(cd .. && pwd)/.work/blood"
case "${1:-$(uname -sm)}" in
  "Darwin arm64"|macos-arm64) target=macos-arm64; hash=d057a989731a975d68da322a5cee546b72dff5a0553ae9a7df0bf3cdbe2bf028 ;;
  "Linux aarch64"|linux-arm64) target=linux-arm64; hash=5dfb7513c951b806aa32caf6c2bfedefd07e509571634624f5f27062ad219870 ;;
  "Linux x86_64"|linux-x86_64) target=linux-x86_64; hash=48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6 ;;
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
