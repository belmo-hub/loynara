#!/bin/sh
# Renders every variant in both formats into $OUT (default: ./out). MP4s stay out of git.
# Optional argument: only compositions whose id contains it, e.g. `sh render.sh pizzeria` or `sh render.sh 9x16`.
set -e
OUT="${OUT:-out}"
mkdir -p "$OUT"
for id in $(npx remotion compositions src/index.ts -q); do
  case "$id" in Snowball-*"${1:-}"*) npx remotion render src/index.ts "$id" "$OUT/loynara-snowball-${id#Snowball-}.mp4" ;; esac
done
