#!/usr/bin/env bash
# Prepares the Mac runner for hardware checks, or checks that it's ready.
#
#   browser/scripts/hardware/prepare-mac.sh           # once, by a person at the Mac
#   browser/scripts/hardware/prepare-mac.sh --check   # every run (hardware.yml)
#
# Some settings only a person can grant (macOS won't let software give itself
# Accessibility or Screen Recording); this script says which and opens the
# right pane. Everything else it sets. See docs/architecture/hardware-runner.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
CHECK=false
[[ "${1:-}" == "--check" ]] && CHECK=true
problems=()

need() { problems+=("$1"); }

# Tools: Xcode Command Line Tools for swiftc (lima-ax), Python 3.
command -v swiftc >/dev/null || need "Install the Xcode Command Line Tools: xcode-select --install"
command -v python3 >/dev/null || need "Install Python 3"
command -v gh >/dev/null || need "Install the GitHub CLI (brew install gh); the workflow downloads the signed build with it"

# The runner must be a signed-in GUI session, not a launch daemon: the
# checks need the window server.
if ! launchctl print "gui/$(id -u)" >/dev/null 2>&1; then
  need "Run the GitHub runner as a LaunchAgent in a signed-in user session (./svc.sh install as that user), not as a daemon"
fi

# Accessibility and Screen Recording for the process that runs the checks.
mkdir -p "$ROOT/build/hardware"
if swiftc -O -o "$ROOT/build/hardware/lima-ax" "$ROOT/browser/tests/hardware/lima-ax.swift" 2>/dev/null; then
  if ! "$ROOT/build/hardware/lima-ax" trust >/dev/null; then
    need "Grant Accessibility to the runner (System Settings → Privacy & Security → Accessibility → add Runner.Listener and its Runner.Worker)"
    $CHECK || open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
  fi
fi
if ! screencapture -x -t png "$ROOT/build/hardware/screen-probe.png" 2>/dev/null || [[ ! -s "$ROOT/build/hardware/screen-probe.png" ]]; then
  need "Grant Screen Recording to the runner (System Settings → Privacy & Security → Screen & System Audio Recording)"
  $CHECK || open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
fi
rm -f "$ROOT/build/hardware/screen-probe.png"

# ⌘Space belongs to Lima on this Mac: Spotlight moves off it (hotkey 64).
spotlight="$(defaults read com.apple.symbolichotkeys AppleSymbolicHotKeys 2>/dev/null | awk '/^ *64 = /{f=1} f&&/enabled/{print $3; exit}' | tr -d ';')"
if [[ "$spotlight" != "0" ]]; then
  if $CHECK; then
    need "Move Spotlight off ⌘Space (run this script without --check)"
  else
    defaults write com.apple.symbolichotkeys AppleSymbolicHotKeys -dict-add 64 \
      "<dict><key>enabled</key><false/><key>value</key><dict><key>parameters</key><array><integer>32</integer><integer>49</integer><integer>1048576</integer></array><key>type</key><string>standard</string></dict></dict>"
    /System/Library/PrivateFrameworks/SystemAdministration.framework/Resources/activateSettings -u 2>/dev/null || true
  fi
fi

if ! $CHECK; then
  # Never sleep, never lock, no screen saver: the checks drive the screen.
  sudo pmset -a sleep 0 displaysleep 0 disksleep 0 || need "Turn off sleep in System Settings → Energy"
  defaults -currentHost write com.apple.screensaver idleTime 0
  # VoiceOver scripting: macOS 14 and later keep this switch for a person.
  echo "In VoiceOver Utility → General, turn on \"Allow VoiceOver to be controlled with AppleScript\"."
fi

# VoiceOver scripting is optional: without it the voiceover check is skipped.
if [[ "$(defaults read com.apple.VoiceOver4/default SCREnableAppleScript 2>/dev/null || echo 0)" != "1" ]]; then
  echo "note: VoiceOver can't be scripted yet; the voiceover check will be skipped."
fi

if (( ${#problems[@]} )); then
  printf 'Not ready:\n'
  printf '  - %s\n' "${problems[@]}"
  exit 1
fi
echo "This Mac is ready for hardware checks."
