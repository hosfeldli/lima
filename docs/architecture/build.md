# Building Lima Browser

This document describes how every Lima release is built. A from-source build of the Zen fork exists but
is on hold (see [source-migration.md](source-migration.md)).

Lima.app is a **repack** of Zen's official, notarized macOS release, not a Gecko source build. Development and
release builds run the same script (`browser/scripts/repack.sh`); a release only adds the pinned signing
identity, the update feed and locked-down debugging prefs. Releasing is described in `docs/RELEASING.md`.

## Why stable currently uses the repack

- **Same trust anchor.** Compiling Zen's source or installing Zen's binary both trust Zen's maintainers. The
  binary is built by Zen's CI and signed by Zen's Developer ID (team `9V5K9TP787`), and the repack checks that.
- **Patch latency is the security property that matters.** Firefox ships security fixes every ~4 weeks plus
  emergency releases. A Zen bump is a lock-file change and a ~15-minute CI run (`zen-bump.yml`). A source
  build is hours per architecture, needs ≥50 GB, and sits near the 6-hour limit of hosted GitHub runners.
- **Zen's 79 compiled-code patches stay intact.** Firefox artifact builds would download stock Mozilla
  binaries without them.

- **A source build can't ship a fix sooner.** It waits for Zen to rebase onto the new Firefox, and Zen
  publishes its notarized binary at the same moment as that commit.

The repack rebrands Zen's strings, logos and links as Lima (step 4 below). Only the compiled identity is
left: the engine binary name, helper names and `AppConstants`.

## What `make browser` does

1. **Pins and provenance.** Downloads the DMG pinned in `browser/lima.lock.json` and checks its SHA-256.
   Then it checks that `Zen.app` satisfies `anchor apple generic and certificate leaf[subject.OU] = "9V5K9TP787"`
   and that `spctl` reports *Notarized Developer ID*. A release build fails if notarization can't be
   confirmed; a dev build only warns, for offline work.
2. **Vendored files.** Every third-party file Lima copies in must match `browser/vendor-assets.json`
   (none at present).
3. **Entitlement capture.** Records the entitlements of all 25 Zen binaries (`lima_codesign.py capture`),
   so a Zen bump carries Zen's own entitlement changes forward.
4. **Rebranding.** `rebrand_omni.py` replaces Zen's strings, logos and links inside `omni.ja`.
5. **Overlay.** Lima identity in `application.ini` and `Info.plist` (`VERSION` → `CFBundleShortVersionString`,
   `CFBundleVersion` = `MMMmmmppp`), autoconfig bootstrap (`lima.cfg`), chrome modules, UI bundle, icons,
   `lima-host`, launcher, and usage strings for the permissions the runtime asks for.
6. **Removal.** Zen's `updater.app` and `Library/LaunchServices` helpers (updater, DMG install helper) don't
   ship. Zen's updater is also disabled by policy.
7. **Signing.** Inside-out, never `--deep`, hardened runtime on every binary (`lima_codesign.py sign`):
   - Zen binaries keep Zen's entitlements, minus the ones only Zen's provisioning profile can grant
     (`application-identifier`, `com.apple.developer.*`).
   - Every executable gets `disable-library-validation`. Self-signed code has no Team ID, so library
     validation could never match XUL. The libraries are sealed by the app signature instead, and the runtime
     still blocks `DYLD_*` injection.
   - `zen` also gets Apple Events and calendars, because it is the responsible process for permission prompts.
   - `lima-host`: Apple Events (music controls) and calendars. The launcher gets camera and microphone so
     macOS attributes website capture to Lima.
   - Never: `get-task-allow`, `allow-dyld-environment-variables`, `disable-executable-page-protection`.
8. **Verification.** `lima_codesign.py verify` re-derives the policy and fails unless every binary has the
   hardened runtime and exactly its policy entitlements. Release builds also need the pinned certificate.

Dev builds are ad-hoc signed. macOS treats each rebuild as a new app, so it may ask for permissions again.
A release build (`make release-rehearsal` locally) uses the stable identity.

## Release-only hardening

- `lima.cfg` locks `devtools.chrome.enabled` and `devtools.debugger.remote-enabled` off and sets
  `lima.release.hardened`. With that pref set, the bridge refuses to start `lima-host`, and stops a running one,
  while Marionette or the Remote Agent is enabled (checked on every request, `LimaRemoteControl.sys.mjs`),
  unless the runtime is isolated: its own `LIMA_DATA_DIR` and `LIMA_KEY_FILE`, as packaged checks set
  (`browser/tests/lima_fixture.py`). A signed `lima-host --stdio` checks the engine's launch arguments the
  same way (`RemoteControlGuard.swift`). Those tools can run chrome-privileged script for whoever launched them, so
  this is defence in depth: see *Origins and trust* in `protocols/ipc/bridge-v1.md`.
- `resource://lima-ui` (Lima's pages, icons and scripts) is content-accessible only in the privileged-about
  process, where about:lima runs. Web content processes drop the flag (`LimaContentProcess.js`), so no site
  can load the assets to detect Lima or its version (`security_review.py`).
- `Info.plist` carries `LimaUpdateFeedURL` and `LimaUpdatePublicKey`, which turn on the updater.

## Runtime trust boundaries (enforced by `lima-host`)

- Only a signature-verified chain gets the `browser` origin: the engine (`zen`) spawns
  `lima-host --stdio`, which spawns the daemon. See `protocols/ipc/bridge-v1.md` → *Origins and trust*.
  Another process can't claim the user's origin by running lima-host itself.
- The runtime runs only while a browser relay or MCP session is connected. It removes the Lima 5 launchd
  background agent at start.

## Known repack limitations

- `rebrand_omni.py` rewrites both `omni.ja` archives during the repack. It sets Lima's `brand.ftl` and
  `brand.properties`, changes `Zen` to `Lima` in every locale's strings, replaces the logos and About
  links, and clears Zen's welcome, release-notes, share-server and page-injection URLs. Entries stay
  stored, as in Zen's jars. A compiled identity is still Zen's: the engine binary `MacOS/zen` behind
  the launcher, helper names such as "Zen GPU Helper", and `AppConstants`. Only the source build (see
  [source-migration.md](source-migration.md)) changes those.
- Autoconfig (`general.config.sandbox_enabled=false`) loads Lima's chrome. That is safe only because
  `lima.cfg` sits inside the sealed bundle. A source build would register the chrome through `jar.mn`.

## Bumping Zen

`browser/scripts/bump-zen.sh [TAG]` updates `tag`, `commit`, `firefoxVersion` and the DMG `sha256` in
`browser/lima.lock.json` together. It also moves the submodule, after verifying the new DMG's team and
notarization. `zen-bump.yml` runs it every three hours and releases the result automatically. See
*Automatic security releases* in `docs/RELEASING.md`.

Development builds (`make browser`, `make run`) drop `CFBundleURLTypes` and `CFBundleDocumentTypes`, so macOS never lists them as browsers beside the installed Lima. Set `LIMA_DEV_LINKS=1` to keep them when testing the default-browser flow. Release builds keep both. The updater keeps its downloaded and rollback copies in `.noindex` folders, and once per version Lima has Launch Services forget stray copies of itself (disk images, translocated copies, update files, copies no longer on disk).
