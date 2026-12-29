#!/usr/bin/env bash
#
# scripts/fetch-onnxruntime.sh
#
# Download the pinned static ONNX Runtime, verify its SHA-256 and wrap it as
# freekoko-sidecar/Vendor/onnxruntime.xcframework (git-ignored). Package.swift
# references that path, so run this once on a fresh clone before any
# `swift build` / `make sidecar`. No-op when the pinned build is already there.
#
# Why not a SwiftPM url: binaryTarget — see freekoko-sidecar/NOTES.md §7.
#
# Exit codes: 0 success, 1 download/packaging failure, 3 checksum mismatch.

set -euo pipefail

NAME="onnxruntime-osx-arm64-static_lib-1.32.0"
URL="https://github.com/csukuangfj/onnxruntime-libs/releases/download/v1.32.0/$NAME.zip"
SHA256="29a8e32619a9b2b227d4e19429d0c2a50dafa3f1b624b125a63fcab3d162ba7a"

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/freekoko-sidecar/Vendor"
FRAMEWORK="$VENDOR_DIR/onnxruntime.xcframework"

say() { printf '[fetch-onnxruntime] %s\n' "$*"; }

if [[ "$(cat "$FRAMEWORK/.source-sha256" 2>/dev/null)" == "$SHA256" ]]; then
  say "already present: $FRAMEWORK"
  exit 0
fi

mkdir -p "$VENDOR_DIR"
# Inside Vendor/ so the final mv is a same-volume rename.
TMP="$(mktemp -d "$VENDOR_DIR/.fetch.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

say "downloading $URL"
curl -fSL --retry 3 --progress-bar -o "$TMP/ort.zip" "$URL"
actual=$(shasum -a 256 "$TMP/ort.zip" | awk '{print $1}')
if [[ "$actual" != "$SHA256" ]]; then
  say "ERROR: checksum mismatch: expected $SHA256, got $actual" >&2
  exit 3
fi
unzip -q "$TMP/ort.zip" -d "$TMP"

# Only the C API: the archive's other headers are C++ and would break the
# Swift module import.
mkdir "$TMP/include"
cp "$TMP/$NAME"/include/onnxruntime_{c_api,ep_c_api,error_code}.h "$TMP/include/"
cat > "$TMP/include/module.modulemap" <<'MAP'
module onnxruntime {
    header "onnxruntime_c_api.h"
    link "c++"
    export *
}
MAP

xcodebuild -create-xcframework \
  -library "$TMP/$NAME/lib/libonnxruntime.a" -headers "$TMP/include" \
  -output "$TMP/onnxruntime.xcframework" >/dev/null
echo "$SHA256" > "$TMP/onnxruntime.xcframework/.source-sha256"
rm -rf "$FRAMEWORK"
mv "$TMP/onnxruntime.xcframework" "$FRAMEWORK"
say "ready: $FRAMEWORK"
