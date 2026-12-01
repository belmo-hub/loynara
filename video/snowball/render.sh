#!/bin/sh
# Renders both formats into $OUT (default: ./out). MP4s stay out of git.
set -e
OUT="${OUT:-out}"
mkdir -p "$OUT"
npx remotion render src/index.ts Snowball-9x16 "$OUT/loynara-snowball-9x16.mp4"
npx remotion render src/index.ts Snowball-16x9 "$OUT/loynara-snowball-16x9.mp4"
