#!/bin/bash
# Installs the Bullet R1 fw 668 serial driver into a COPY of Firescope on macOS.
# The original /Applications/Firescope.app is not touched. Needs Node.js (npx).
#   ./install-firescope-shim-mac.sh            create or update "~/Applications/Firescope R1.app"
#   ./install-firescope-shim-mac.sh --undo     delete that copy
# Optional env: SRC (original app), DST (copy), FORCE=1 (skip the version check)
set -euo pipefail

SRC="${SRC:-/Applications/Firescope.app}"
DST="${DST:-$HOME/Applications/Firescope R1.app}"
TESTED_VERSION="1.0.3"
HERE="$(cd "$(dirname "$0")" && pwd)"
DRIVER="$HERE/bullet-r1.driver.js"
TARGET="out-tsc/app/driver/drivers/bullet-r1.driver.js"
RES="$DST/Contents/Resources"

if [ "${1:-}" = "--undo" ]; then
    if pgrep -f "$DST/Contents/MacOS" >/dev/null; then echo "Close Firescope R1 first." >&2; exit 1; fi
    rm -rf "$DST"
    echo "Removed $DST. The original Firescope is unchanged."
    exit 0
fi

[ -d "$SRC" ] || { echo "Original not found: $SRC (set SRC=...)" >&2; exit 1; }
[ -f "$DRIVER" ] || { echo "bullet-r1.driver.js must be next to this script ($HERE)" >&2; exit 1; }
command -v npx >/dev/null || { echo "Node.js (npx) is required: https://nodejs.org" >&2; exit 1; }
if pgrep -f "$DST/Contents/MacOS" >/dev/null; then echo "Firescope R1 is running. Close it first (not during a roast)." >&2; exit 1; fi

version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$SRC/Contents/Info.plist")"
if [ "$version" != "$TESTED_VERSION" ] && [ "${FORCE:-}" != "1" ]; then
    echo "This is Firescope $version, the driver was only tested with $TESTED_VERSION. Nothing was changed. Run with FORCE=1 to install anyway." >&2
    exit 1
fi

mkdir -p "$(dirname "$DST")"
WORK="$(mktemp -d "$(dirname "$DST")/.firescope-shim.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
NEW="$WORK/Firescope R1.app"

echo "Copying $SRC ..."
ditto "$SRC" "$NEW"

echo "Unpacking app.asar ..."
npx --yes @electron/asar extract "$NEW/Contents/Resources/app.asar" "$NEW/Contents/Resources/app"
[ -f "$NEW/Contents/Resources/app/$TARGET" ] || { echo "Bullet R1 driver not found in app.asar. Nothing was changed." >&2; exit 1; }
cp "$DRIVER" "$NEW/Contents/Resources/app/$TARGET"
mv "$NEW/Contents/Resources/app.asar" "$NEW/Contents/Resources/app.asar.bak"

echo "Re-signing (ad hoc, same entitlements) ..."
codesign -d --entitlements :- "$SRC" > "$WORK/ent.plist" 2>/dev/null || true
if [ -s "$WORK/ent.plist" ]; then
    codesign --force --deep --sign - --entitlements "$WORK/ent.plist" "$NEW"
else
    codesign --force --deep --sign - "$NEW"
fi
xattr -cr "$NEW"

rm -rf "$DST"
mv "$NEW" "$DST"
echo "Done: $DST"
echo "Quit RoasTime first (it holds the Bullet), plug in the Bullet, then open 'Firescope R1' and pick the Bullet R1 machine."
echo "Undo: ./install-firescope-shim-mac.sh --undo"
