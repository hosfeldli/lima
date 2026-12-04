# The hardware runner

About 40 items in `docs/roadmap/roadmap-status.md` wait for a physical Mac: dark-mode menus, VoiceOver, ⌘Space, focus, Touch ID, camera and microphone prompts, performance on real hardware. A Mac mini registered as a GitHub self-hosted runner checks the ones software can check on every signed build, and records the rest for a person. Everything here is ready; it waits for the Mac mini.

| Piece | What it does |
|---|---|
| [`.github/workflows/hardware.yml`](../../.github/workflows/hardware.yml) | Runs after every successful Release run (and on demand with a tag) on `runs-on: [self-hosted, macOS, lima-hardware]`. Downloads the signed `Lima-<version>.zip` from the release, verifies its signature, checks the Mac is ready, resets Lima's privacy permissions, runs the automatic checks, records the checklist, resets again, and uploads the results. |
| [`browser/scripts/hardware/prepare-mac.sh`](../../browser/scripts/hardware/prepare-mac.sh) | Once, by a person: sets what software can (no sleep, no screen saver, Spotlight off ⌘Space) and opens the panes for what only a person can grant. `--check` runs at the start of every job and fails with a list of what's missing. |
| [`browser/scripts/hardware/tcc-reset.sh`](../../browser/scripts/hardware/tcc-reset.sh) | `tccutil reset` for Camera, Microphone, ScreenCapture, Location, Calendar, Reminders, AddressBook, AppleEvents, Photos, Downloads and media for Lima, its helper and its Share extension, so each run starts as a new install. Never touches the runner's own grants. |
| [`browser/tests/hardware/lima-ax.swift`](../../browser/tests/hardware/lima-ax.swift) | A small tool (compiled each run with `swiftc`) that reads Lima's accessibility tree, opens a tab's native menu through `AXShowMenu` and screenshots that menu window with `screencapture -l`, switches light and dark, watches which app is in front, and presses keys. |
| [`browser/tests/hardware_auto.py`](../../browser/tests/hardware_auto.py) | The automatic checks, against the signed app in a disposable profile with a real window. |
| [`browser/tests/hardware_session.py`](../../browser/tests/hardware_session.py) `--unattended` | Runs `hardware_auto.py`, answers the checklist items it covers, and records every other item as "needs a person" instead of asking. |

## What runs unattended

| Check | How | Fails when |
|---|---|---|
| `ax` (VoiceOver's view) | The front window's accessibility tree through `AXUIElement`: every tab row, its name, role description and selection | A row has no name, not exactly one is selected, or the rows read differently from `browser/tests/hardware/golden/sidebar-ax.json` |
| `voiceover` | VoiceOver itself, through its AppleScript interface: from the selected tab, `move down` and `content of vo cursor` for each row | It doesn't speak at least two of the three fixture tabs' titles. Skipped (not failed) when VoiceOver scripting is off |
| `menus` (dark-mode menus) | Light and dark through System Events, `AXShowMenu` on a tab row, `screencapture -l<menu window>` | The menu differs from `golden/menu-tab-light.png` or `menu-tab-dark.png` by more than 0.4% of pixels (the same compare as `visual.py`) |
| `focus` | TextEdit in front for 60 s while Lima finishes a download, shows a toast, opens Today and gets a background tab; `lima-ax frontmost` samples every 250 ms | Lima comes to the front even once |
| `shortcut` | Finder in front, a real ⌘Space key event | Lima isn't in front with Lima Search open |
| `perf` | `perf_budgets.py` on the signed app | A calibrated budget is exceeded (the Mac mini is not the reference M1 Air; its file is attached for comparison) |

The first run on the Mac saves the golden tree and menus; later runs compare with them. After a deliberate change, dispatch the workflow with **update_golden** and commit the files from the run's artifact into `browser/tests/hardware/golden/`.

## What still needs a person

Software can't answer these, so `--unattended` records them as "needs a person" and a person runs `hardware_session.py` for them:

- **Camera, microphone and screen-recording prompts.** macOS ignores synthetic clicks on privacy prompts, and a configuration profile can deny these permissions but never grant them. The runner resets them so a person sees the real first-run prompt.
- **Touch ID** for the app lock (no API presses a finger).
- **Real calls** (Meet, Zoom, Teams, Discord, Slack), device changes, a 30-minute call across sleep.
- **Feel**: Dock animation, music notes following a tempo, animation smoothness on the M1 Air.

## Setting up the Mac mini

1. **macOS:** the oldest supported release first (macOS 14), then upgrade the runner to newer ones as they ship; one user account that signs in automatically (System Settings → Users & Groups → Automatically log in). FileVault would prevent automatic sign-in after a restart, so leave it off on this dedicated Mac, which holds no personal data.
2. **Tools:** `xcode-select --install`, then `brew install gh python@3.12`.
3. **Register the runner** (repository → Settings → Actions → Runners → New self-hosted runner → macOS, ARM64), in that user's home:
   ```
   ./config.sh --url https://github.com/hosfeldli/lima --token <token> --labels lima-hardware --name lima-mac-mini --work _work
   ./svc.sh install && ./svc.sh start      # a LaunchAgent in the signed-in session, not a daemon
   ```
   `macOS` and `self-hosted` labels are added automatically. Use a token from the repository page; it expires after an hour.
4. **Prepare:** `browser/scripts/hardware/prepare-mac.sh` from a checkout. Then, by hand, in System Settings → Privacy & Security:
   - **Accessibility:** add `~/actions-runner/bin/Runner.Listener` and `Runner.Worker` (they run the checks) and `/usr/bin/osascript`.
   - **Screen & System Audio Recording:** the same two.
   - **Automation:** allow the runner to control System Events, VoiceOver, TextEdit and Finder when first asked (dispatch one run with `only: menus,voiceover,focus,shortcut` while at the Mac and answer the prompts).
   - **VoiceOver Utility → General:** turn on "Allow VoiceOver to be controlled with AppleScript".
5. **Check:** `browser/scripts/hardware/prepare-mac.sh --check` prints "This Mac is ready for hardware checks."
6. **First run:** Actions → Hardware → Run workflow, with the latest tag and **update_golden** on. Look at the menu screenshots in the artifact, then commit `browser/tests/hardware/golden/`.

## Safety

- The workflow runs only from Release (a maintainer's dispatch) or a manual dispatch, and only the signed build from a release; it never checks out a pull request's code, which on a self-hosted runner would let anyone run code on the Mac.
- Its token can download draft releases (`contents: write`, the only scope that sees drafts) and does nothing else; there are no other secrets on the Mac.
- Lima runs in a throwaway profile with its runtime in a temporary folder. The privacy reset touches only Lima's own entries.
- One job at a time (`concurrency: hardware`): the checks own the screen, the keyboard and the appearance setting, and put the appearance back afterwards.
