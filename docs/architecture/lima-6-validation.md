# Lima 6 implementation and validation

Baseline is the published Lima 5.0.24 tag. The December 2 Lima 6 brief sets the order below. The earlier redesign checklist records what shipped in the baseline.

## 1. Call reliability hotfix

### Five-minute hardware check (run on your Mac)

Use a build signed as `dev.lima.browser`. Have a camera, a microphone and, if you can, AirPods to hand.

1. Open `https://webrtc.github.io/samples/src/content/devices/input-output/`. Gecko's prompt names the site and shows camera and microphone pickers. Choose Allow and tick Remember. The preview shows your camera and the tab shows the camera indicator.
2. Change the camera or microphone in the page's pickers. The preview switches without a reload or a new prompt.
3. Reload. No prompt appears. Click the site controls at the end of the address field. Camera and microphone are listed as allowed, each with a switch.
4. Open `https://meet.google.com`, start a meeting and allow access. Mute and unmute from Meet, then from Gecko's sharing indicator. Present a window: the macOS picker appears; cancel it.
5. In System Settings → Privacy & Security → Camera, turn Lima off. Back in Lima, try the camera in Meet again. The tab says "macOS is blocking Lima's camera." Click Open System Settings: the Camera pane opens. Turn Lima on and switch back. The bar offers to try again, or asks you to turn the camera on in the call. The camera works without restarting Lima.

Note the macOS version, Lima version and anything that differs. `browser/tests/site_permissions.py` covers the same path with Gecko's fake devices and a simulated macOS answer.

- [x] Inspect the installed 5.0.24 bundle and confirm that macOS attributes the microphone request to the launcher. The TCC log on macOS 26.6.2 records a denied request for `dev.lima.browser` because the hardened launcher lacks `com.apple.security.device.audio-input`. The engine had that entitlement but was signed as `zen`. The launcher also lacked the camera entitlement and the browser inherited a microphone explanation about dictation.
- [x] Verify matching launcher and engine identities, explicit media entitlements, and browser-specific usage strings in the packaged app.
- [x] Verify Help reports the media signing configuration and offers explicit recovery for macOS permission decisions.
- [x] Verify regular website prompts and camera or microphone tracks with simulated devices. Verify that tab actions protect calls and recently stopped capture.
- [x] Verify the whole site permission path with simulated devices (`site_permissions.py`): Gecko's prompt with device pickers, Allow, Don't Allow and Remember, a camera switch during a connected call, the tab and global sharing indicators, the indicator's mute, the screen-sharing picker (fed a made-up window), and the site panel's camera and microphone rows. Lima's style sheets hide none of Gecko's prompt, indicator or site panel. Lima had hidden Zen's site controls, the only way to the site panel; they are back.
- [x] When a site is allowed but macOS blocks Lima, the tab says "macOS is blocking Lima's camera." with Open System Settings (the exact pane). Coming back with access granted offers Try Again, or asks you to turn the device on again in a running call. Verified with a simulated macOS answer.
- [ ] Complete real-hardware acceptance for the signed hotfix. Simulated devices only verify the browser's permission and stream behavior.

### Hardware acceptance

Use dedicated test profiles and explicit device consent. `python3 browser/tests/hardware_session.py <signed Lima.app>` opens the app in a disposable profile on the [local media test page](../../browser/tests/media_hardware.html), served from `127.0.0.1`, walks through the items below and saves a JSON record with the macOS version, app version and signer. A loopback web origin can exercise permission prompts without a certificate or an outside service. Record the macOS version, app version and signer, site, observed prompt, and result. Keep site credentials, recordings and raw Console logs out of the repository.

- [ ] Verify a fresh install with Meet, Zoom web, Teams web, Discord, Slack huddles, and a WebRTC test page.
- [ ] Upgrade from a self-signed build and from 5.0.24. Verify camera and microphone access and the reset recovery where needed.
- [ ] Deny in macOS, enable in the correct System Settings pane, and test whether the call resumes without navigation.
- [ ] Replug a USB camera and switch to and from AirPods during a call.
- [ ] Keep a background call active for 30 minutes, including a sleep and wake.
- [ ] Share a window and an entire screen on macOS 14, 15, and 26.
- [ ] Exercise Clear All, Cleanup, manual unloading, and memory pressure during a live call.

The packaging check follows Apple's requirement for usage descriptions and the corresponding Hardened Runtime entitlements. The signature verifier tests the actual signed binaries. [Apple media authorization documentation](https://developer.apple.com/documentation/bundleresources/requesting-authorization-for-media-capture-on-macos)

## 2. Browser parity and runtime retirement

- [x] Audit browser overrides, give each retained override a reason, and cover standard windows, menus, shortcuts, navigation, downloads, media, extensions, and error pages in packaged release tests. The [override audit](browser-overrides.md) is done against Zen as the baseline. `browser_parity.py` covers shortcuts, the menu bar, address-field flows and context menus; `browser_features.py` (2026-12-03) covers downloads (progress, failure, Retry, Show in Finder), a local test add-on, audio, mute and Picture-in-Picture, and the offline, DNS, refused-connection and certificate error pages. Both run on the signed release build.
- [x] Make Mini Lima opt-in and restore upstream link and Find behavior. Reserve Option-Command-N for Quick Note and Option-Command-S for Notebook capture. Command-Space runs the same command as Command-T.
- [ ] Add per-site and global permission controls that build on Gecko permissions.
- [x] Offer legacy conversation and activity exports, then retire activity recording and remove the unused native integrations and agent services. The runtime no longer builds LimaAgentSupervisor, chat, the Orchestrator, schedules, Autonomous mode, workspace services, Messages, Google Workspace or dictation. A one-time bar offers the activity export before deleting it, and a one-time sheet points agent users to MCP. Swift tests cover both exports, the deletion and the read-only workspace migration.
- [x] Stop background work. The weekly report timer, app and media activity recording, the background launch agent and polling timers are gone; the runtime stops 10 seconds after its last connection.
- [x] Remove Image Studio and Vector Studio (replacing the plan to give Studio its own file access). Their documents stay in the runtime data folder, and an old Studio tab shows them in Finder. Screenshot capture, Save PNG, Save to Notebook and text extraction remain.
- [ ] Preserve and verify user data across 20 representative profiles.
- [ ] Rewrite the website guidance in line with the browser-first model. `PRODUCT.md`, `AGENTS.md`, `README.md` and the bridge protocol are updated.

## 3. Tabs, folders and shared visual design

- [x] Test the Zen hierarchy adapter against each upstream bump. `LimaZenAdapter` holds every `gZenWorkspaces` use; `zen_adapter.py` runs in the Zen bump and source builds.
- [x] Complete folder operations and deterministic Cleanup actions while preserving manual placements and batch Undo. Verified headless by `cleanup_actions.py`, `folder_rules.py`, the smoke test's cleanup checks and `cleanup-actions.test.mjs`; analysis is about 12 ms p95 at 500 tabs.
- [ ] Unify sidebar feedback, motion, history recovery and accessible light and dark chrome. Verify layout and motion on an interactive Mac. Tokens, one toast, the Tabs header and the named motions are in place and the visual references cover light and dark; motion, drag-and-drop offers and the default 248 px width still need a look on a real screen.
- [ ] Make search and commands cover every retained action, setting and tool.

## 4. Notebook

- [ ] Compare structured editors against the existing storage format and reference hardware. Verify round-trip compatibility before changing the default.
  - ProseMirror was chosen and has been the default editor since Lima 6.0 (Settings → Notes → Advanced switches back to the classic editor). The fixture corpus round-trips byte for byte, and typing p95 at 50,000 words stays under 10 ms on a development Mac. See [Notes editor](notes-editor.md). Measurement on the reference hardware is still needed.
- [ ] Verify large-document typing, paste, undo, autosave, recovery and export. Refine optional interactive blocks and canvas without changing existing documents.
  - Typing and autosave at 50,000 words are gated in `notes_editor.py`; pasting 5,000 words, the autosave after it and a 300-card canvas in `perf_budgets.py`; a kill during editing and a runtime that dies while you type in `crash_recovery.py` (2026-12-03). Export and reference hardware remain.

## 5. MCP, Automation and built-in tools

- [x] Complete per-connection, scoped and revocable MCP access, hard denials, activity history and Undo. Every inbound call passes one runtime gate (`mcp.tool`): hard denials first, then the one switch (Lima 6.1.1: "Let AI apps use Lima", one disclaimer, no per-app sign-off), any limits set under Advanced, and a 30-day log with Undo. Blocking or disconnecting an app in Integrations ends its live sessions; turning the switch off ends every session. Swift tests and `browser/tests/mcp_access.py` cover hard denials, the switch and its disclaimer, limits, blocking, disconnecting and private-window invisibility. File access to chosen folders is not offered yet.
- [ ] Add trusted discovery, OAuth, schema-generated forms and command-palette shortcuts.
- [x] Replace recipes with deterministic Automations, and unify Image Studio, Screenshot Studio and the utilities. Automations are back in 6.1; both Studios were removed and their old addresses point to Lima tools (`consolidation.py`).
- [ ] Measure all release performance budgets on the reference M1 MacBook Air and verify the signed update and Zen security release path.
  - `perf_budgets.py` measures the budgets on any Mac, scaled by a calibration workload (search, 10–500 tabs, Clear All, paste, canvas, idle CPU and memory). The run on the M1 Air itself needs a person: `python3 browser/tests/perf_budgets.py build/Lima.app --json m1-air.json`.

## Notes

- Dec 2, 2026: the website, help pages (`site/help/`), legal policies, `README.md`, `PRODUCT.md` and `AGENTS.md` describe Lima 6. Docs for removed features moved to `docs/archive/`. The item in section 2 stays open until the merged features (toolbar tint, call shelf, tab switching from search, the new icon, timeline thumbnails, bookmark import) are checked against the copy.
