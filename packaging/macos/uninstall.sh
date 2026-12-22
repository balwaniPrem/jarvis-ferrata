#!/bin/sh
# Remove Jarvis. Your activity record and settings stay in ~/Library/Application Support/Jarvis until you delete
# that folder yourself; API keys stay in your keychain until you remove them (jarvis model forget <provider>).
set -e
pkill -x Jarvis 2>/dev/null || true
sudo rm -rf /Applications/Jarvis.app
sudo rm -f /usr/local/bin/jarvis
sudo pkgutil --forget ai.ferratalabs.jarvis >/dev/null 2>&1 || true
echo "Jarvis is removed. Your record is still in ~/Library/Application Support/Jarvis; delete it if you want it gone."
