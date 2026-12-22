#!/bin/sh
# Build Jarvis as an AppImage (PREVIEW: not yet run). Run on Linux x86_64 with Node 24+ and appimagetool on PATH.
#
#   sh packaging/linux/build-appimage.sh [version]
#
# Steps: bundle (esbuild), make the single-executable blob, copy node and inject the blob (postject), then lay out
# the AppDir with the tray app, the AT-SPI reader and the fonts, and run appimagetool. Unsigned.
set -eu
VERSION="${1:-0.1.0}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BUILD="$ROOT/.build/linux"; APPDIR="$BUILD/Jarvis.AppDir"
rm -rf "$APPDIR"; mkdir -p "$APPDIR/usr/bin/resources" "$ROOT/dist"
npx esbuild "$ROOT/src/main.ts" --bundle --platform=node --format=cjs --target=node24 --outfile="$BUILD/jarvis.cjs" --define:process.env.JARVIS_BUILD_VERSION="\"$VERSION\"" --log-override:empty-import-meta=silent
printf '{"main":"%s","output":"%s","disableExperimentalSEAWarning":true}\n' "$BUILD/jarvis.cjs" "$BUILD/sea.blob" > "$BUILD/sea-config.json"
node --experimental-sea-config "$BUILD/sea-config.json"
cp "$(command -v node)" "$APPDIR/usr/bin/jarvis"
npx postject "$APPDIR/usr/bin/jarvis" NODE_SEA_BLOB "$BUILD/sea.blob" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
cp "$ROOT/tray/linux/jarvis-tray.py" "$ROOT/native/linux/atspi.py" "$APPDIR/usr/bin/"
cp -R "$ROOT/assets/fonts" "$APPDIR/usr/bin/resources/"
cp "$ROOT/packaging/linux/AppRun" "$APPDIR/AppRun"; chmod +x "$APPDIR/AppRun"
cp "$ROOT/packaging/linux/jarvis.desktop" "$APPDIR/jarvis.desktop"
cp "$ROOT/packaging/linux/jarvis.svg" "$APPDIR/jarvis.svg"
ARCH=x86_64 appimagetool "$APPDIR" "$ROOT/dist/Jarvis-$VERSION-x86_64.AppImage"
( cd "$ROOT/dist" && sha256sum "Jarvis-$VERSION-x86_64.AppImage" >> SHA256SUMS.txt )
echo "Built dist/Jarvis-$VERSION-x86_64.AppImage (unsigned)."
