#!/usr/bin/env bash
# Linux AppImage with the offline server inside.
# linuxdeploy cannot scan PostgreSQL's optional plugins, so the AppImage is
# built without the server first, then the server is added and it is repacked.
# Run from the repo root after `node legacy/cashier-desktop/local-server/build.mjs`.
set -euo pipefail
ROOT="$(pwd)"
APP="$ROOT/legacy/cashier-desktop"
OUT="${1:-$APP/src-tauri/target/IkkiDost-Kassa.AppImage}"

rm -rf "$APP/src-tauri/target/release/server" "$APP/src-tauri/target/release/bundle"
(cd "$APP" && npx tauri build --bundles appimage --config '{"bundle":{"resources":null}}')
IMG="$(ls "$APP"/src-tauri/target/release/bundle/appimage/*.AppImage | head -1)"

WORK="$(mktemp -d)"
(cd "$WORK" && "$IMG" --appimage-extract >/dev/null)
PRODUCT="$(python3 -c "import json;print(json.load(open('$APP/src-tauri/tauri.conf.json'))['productName'])")"
DEST="$WORK/squashfs-root/usr/lib/$PRODUCT"
mkdir -p "$DEST"
cp -a "$APP/src-tauri/server" "$DEST/server"

TOOL="$(mktemp -d)"
(cd "$TOOL" && "$HOME/.cache/tauri/linuxdeploy-plugin-appimage.AppImage" --appimage-extract >/dev/null)
ARCH=x86_64 "$TOOL/squashfs-root/appimagetool-prefix/usr/bin/appimagetool" --no-appstream "$WORK/squashfs-root" "$OUT"
rm -rf "$WORK" "$TOOL"
echo "✅ $OUT"
