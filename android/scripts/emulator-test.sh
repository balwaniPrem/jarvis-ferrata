#!/usr/bin/env bash
# Runs the instrumented test on the booted emulator and keeps what it saw: screenshots taken during the test, a short
# screen recording, the test's own log of every look and model answer, and the reports. Exits with the test's status.
set -u
out=emulator-artifacts
mkdir -p "$out"
adb wait-for-device
adb shell input keyevent 82 || true
adb shell settings put global window_animation_scale 0 || true
adb logcat -c || true
adb shell screenrecord --time-limit 180 --bit-rate 4000000 /data/local/tmp/jarvis-run.mp4 &
rec=$!
./gradlew --no-daemon connectedDebugAndroidTest
status=$?
kill -INT "$rec" 2>/dev/null || true
sleep 3
for f in jarvis-settings-network.png jarvis-gate-waiting.png jarvis-run.mp4; do adb pull "/data/local/tmp/$f" "$out/$f" || true; done
adb logcat -d -s JarvisTest:I > "$out/model-dialog.txt" || true
adb logcat -d > "$out/logcat.txt" || true
exit $status
