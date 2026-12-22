#!/bin/sh
# Install Jarvis on macOS from its package, after checking the package against its published SHA-256.
#
#   ./install.sh [Jarvis-<version>.pkg]
#
# SHA256SUMS.txt must sit beside the package. The install stops if the checksum does not match.
# The package is not signed or notarized yet, so macOS asks you to confirm opening Jarvis the first time.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
pkg="${1:-}"
if [ -z "$pkg" ]; then pkg="$(ls "$here"/Jarvis-*.pkg 2>/dev/null | tail -n 1)"; fi
[ -f "$pkg" ] || { echo "No Jarvis package found. Give its path: ./install.sh Jarvis-<version>.pkg"; exit 2; }
sums="$(dirname "$pkg")/SHA256SUMS.txt"
[ -f "$sums" ] || { echo "SHA256SUMS.txt is not beside the package, so it cannot be checked. Not installed."; exit 2; }
name="$(basename "$pkg")"
expected="$(awk -v n="$name" '$2 == n { print $1 }' "$sums")"
[ -n "$expected" ] || { echo "$name is not listed in SHA256SUMS.txt. Not installed."; exit 2; }
actual="$(shasum -a 256 "$pkg" | awk '{ print $1 }')"
if [ "$actual" != "$expected" ]; then
  echo "The package's SHA-256 does not match SHA256SUMS.txt:"
  echo "  expected $expected"
  echo "  found    $actual"
  echo "Not installed."
  exit 1
fi
echo "SHA-256 matches: $actual"
sudo /usr/sbin/installer -pkg "$pkg" -target /
echo "Installed. Open Jarvis from Applications; it lives in the menu bar. In a terminal: jarvis doctor"
