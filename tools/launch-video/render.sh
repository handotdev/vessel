#!/bin/bash
# Export a fresh 38-second movie or inspect selected zero-based frame numbers.
set -eo pipefail
cd "$(dirname "$0")"
usage() {
  echo "Usage: bash render.sh wide|tall|square [frame numbers from 0, max 2279 or 1139 for square]" >&2
  echo "       bash render.sh all  (render all formats with comparison and rehearsal players)" >&2
  exit 2
}
case "${1:-}" in
  wide|tall|square) mode=$1 ;;
  all) [[ $# == 1 ]] || usage; mode=all ;;
  *) usage ;;
esac
shift
count=2280
if [[ "$mode" == square ]]; then count=1140; fi
frames=()
for frame in "$@"; do
  if ! [[ "$frame" =~ ^[0-9]{1,4}$ ]] || (( 10#$frame >= count )); then
    usage
  fi
  frames+=("$((10#$frame))")
done
mix=${MIX:-edit/Mix.wav}
under=${UNDER:-edit/Under-narration.wav}
if (( $# == 0 )) && { [[ ! -f "$mix" ]] || [[ "$mode" == all && ! -f "$under" ]]; }; then
  echo "The movie needs a stereo mix. Unzip the full project and run render.sh there." >&2
  echo "https://github.com/handotdev/vessel/releases/download/launch-video-v1/Vessel-Launch-Project.zip" >&2
  echo "To preview a frame without audio, try bash render.sh square 72" >&2
  exit 1
fi

mkdir -p out
out=$(mktemp -d "$PWD/out/$mode-XXXXXX")
export RIVER_OUT="$out"
echo "Writing $mode to $out" >&2
opts=(-std=c++20 -mcpu=native -ffast-math -O3 -framework CoreGraphics -framework ImageIO -framework CoreFoundation)
clang++ src/film.cpp "${opts[@]}" -framework CoreText -o "$out/film"
if (( $# )); then
  "$out/film" "$mode" "${frames[@]}"
  exit 0
fi

swiftc -O -suppress-warnings src/encode.swift -o "$out/encode"
export_film() {
  local aspect=$1 movie="$out/Vessel-$2.mp4"
  "$out/film" "$aspect" movie | "$out/encode" --aspect "$aspect" --audio "$mix" --out "$movie"
  "$out/encode" --probe "$movie"
}

if [[ $mode == all ]]; then
  export_film square Square
  export_film wide Landscape
  export_film tall Vertical
  cp "$under" "$out/Under-narration.wav"
  mkdir "$out/assets"
  cp media/type/{Sora500,Mono}.ttf media/artwork/vessel-logo.svg \
    media/type/{sora,paper-mono}-LICENSE.txt "$out/assets/"
  cp src/Compare.html "$out/"
  # The bundled player only offers the square master. Enable all three here.
  sed -e 's/hidden data-formats/data-formats/g' -e 's|\.\./media/type/|assets/|g' \
    -e 's|\.\./media/artwork/|assets/|g' edit/Rehearse.html > "$out/Rehearse.html"
  echo "Open $out/Compare.html or $out/Rehearse.html"
else
  case "$mode" in
    square) export_film square Square ;;
    wide)   export_film wide Landscape ;;
    tall)   export_film tall Vertical ;;
  esac
fi
