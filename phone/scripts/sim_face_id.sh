#!/bin/sh
# Enrolls Face ID in a booted Simulator and keeps answering its prompts with a
# matching face for a while, so a UI test can open a locked note.
# Usage: sim_face_id.sh <device name or udid> [seconds]
set -eu
device="$1"; seconds="${2:-300}"
xcrun simctl spawn "$device" notifyutil -s com.apple.BiometricKit.enrollmentChanged 1
xcrun simctl spawn "$device" notifyutil -p com.apple.BiometricKit.enrollmentChanged
end=$(( $(date +%s) + seconds ))
while [ "$(date +%s)" -lt "$end" ]; do
  xcrun simctl spawn "$device" notifyutil -p com.apple.BiometricKit_Sim.pearl.match >/dev/null 2>&1 || true
  sleep 2
done
