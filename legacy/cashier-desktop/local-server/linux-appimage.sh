#!/usr/bin/env bash
# Linux AppImage of the offline till. The server is compiled into the binary
# (src-tauri/server.tar.gz), so a plain AppImage bundle is enough.
# Run from the repo root after `node legacy/cashier-desktop/local-server/build.mjs`.
set -euo pipefail
APP="$(pwd)/legacy/cashier-desktop"
OUT="${1:-$APP/src-tauri/target/IkkiDost-Kassa.AppImage}"
test -f "$APP/src-tauri/server.tar.gz" || { echo "avval build.mjs ni ishga tushiring"; exit 1; }
rm -rf "$APP/src-tauri/target/release/bundle"
(cd "$APP" && npx tauri build --bundles appimage)
cp "$(ls "$APP"/src-tauri/target/release/bundle/appimage/*.AppImage | head -1)" "$OUT"
echo "✅ $OUT"
