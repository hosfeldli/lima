# Releasing Lima

Until 5.0.5, Lima 5 was signed with the self-signed identity Lima 4 used (`RayPlacement Local Code Signing`, SHA-256
`3dfe6a7f…2f12`, pinned in `browser/release.json`). It is not notarized, so the **first** install from the
DMG needs Control-click → Open. Updates after that are installed by Lima itself and verified against the
installed app's signature.

## The installer DMG

`release.sh` builds the DMG with dmgbuild, pinned with hashes in `browser/scripts/release/dmg-requirements.txt` and installed into a throwaway venv, so no Finder scripting is needed on CI. The window is 640×400 and holds Lima and an Applications shortcut over a drawn background: an arrow, "Drag Lima to Applications" and a line about opening it. The background comes from `browser/branding/dmg/` (regenerate with `swift browser/scripts/release/dmg_background.swift browser/branding/dmg`). Layout is in `dmg_settings.py`; the volume is named "Lima" with Lima's icon, and the image is LZFSE.

From 5.0.6, releases are signed with Developer ID (team `575W282638`), notarized and stapled, so the DMG opens without Control-click → Open.

## Moving to Developer ID

Lima's Apple Developer team is `575W282638` (`signing.developerTeam`). Release builds stamp it into
`Info.plist` as `LimaTrustedTeam`. Lima then accepts two signers for the same identifier: its pinned
certificate, or a Developer ID Application certificate Apple issued to that team. Both the updater and the
runtime's peer checks use this rule, so a runtime still running from the old build recognizes the newly
signed browser and lets it replace the runtime. Any other team is refused. The `developerID…` tests in
`UpdateTests` cover this.

The switch takes two releases:
1. **Transition** (self-signed, carries `LimaTrustedTeam`). Installs update to it as usual.
2. **Developer ID.** Set `signing.mode` to `developer-id` and `identity` to the certificate's full name,
   for example `Developer ID Application: Name (575W282638)`. Pin its `certificateSHA256`. The pipeline
   then does the following:
   - signs every binary with a secure timestamp;
   - notarizes the app (`notarytool`, App Store Connect API key) and staples it, then does the same for
     the DMG;
   - verifies with `stapler validate` and `spctl` before staging.

   CI reads `lima-devid-p12`, `lima-devid-p12-password`, `lima-notary-key`, `lima-notary-key-id` and
   `lima-notary-issuer-id` from Secret Manager. Locally, import the `.p12` into the login keychain and set
   `LIMA_NOTARY_PROFILE` or the `LIMA_NOTARY_*` variables.

After the switch, macOS treats Lima as a new signer. Users re-approve Privacy & Security permissions once,
and allow one Keychain prompt for the store key; their data is unchanged. New downloads open without
Control-click → Open.

## Identity

`browser/scripts/identity_check.py` pins Lima's bundle ID, its helper's, the
runtime's, the signing team, and the Keychain item that holds the key to
people's data. `make lint` and every release command that runs
`release.sh check` check the source. Every repack and every release's update
zip are checked as built. A changed ID fails the build, because people would
lose the permissions they've given Lima, or the key to their data. The IDs
that Zen and Mozilla choose only give a warning, so a rename there can't hold
up a security release.

Lima never removes extended attributes from an installed app to repair it.
`xattr -cr` runs only on a new copy, before signing. If the signature isn't
valid, Settings → Help says to download Lima again.

## Debug launches

```
MOZ_LOG="timestamp,MediaManager:5" MOZ_LOG_FILE=/tmp/lima-media.log \
  /Applications/Lima.app/Contents/MacOS/lima --debug-launch
```

`MOZ_LOG` and `MOZ_LOG_FILE` only take effect as Lima starts. If this copy is
already open, `--debug-launch` stops and says so, instead of handing over to
it and logging nothing. Quit Lima first, or add `-profile <folder>` to start a
separate copy. The launcher never changes the environment.

## Passkeys (iCloud Keychain and phone)

macOS lets a browser offer iCloud Keychain and phone passkeys only when it is
signed with the `com.apple.developer.web-browser.public-key-credential`
entitlement. Apple grants it per App ID through a provisioning profile. Zen's
grant belongs to Zen's team, so the repack removes it; without Lima's own,
sites fall back to "touch your security key" (USB keys still work).

Apple's Passwords helper (`PasswordManagerBrowserExtensionHelper`) has a
parent launch constraint: macOS only lets a process start it if that process
has this entitlement or matches a browser and team Apple lists. Lima isn't
listed, so without the entitlement every launch ends in "Code Signature
Invalid". Builds without the profile don't install Apple's iCloud Passwords
add-on, and pause it if it's on (`LimaPasswords`).

To turn passkeys on:

1. In the Apple Developer account (team 575W282638), open Certificates,
   Identifiers & Profiles → Identifiers and register `dev.lima.browser` if it
   isn't there.
2. On that identifier, request the managed capability **Web Browser Public Key
   Credential Requests** (Capability Requests tab). Apple reviews it; approval
   arrives by email.
3. Once approved, enable the capability on the identifier, then create a
   **Developer ID** provisioning profile for `dev.lima.browser` with the
   Developer ID Application certificate.
4. Save it as `browser/signing/Lima.provisionprofile` and commit it. Profiles
   aren't secret: every signed app ships its own inside.

Release builds then embed it and grant the engine the passkey entitlement
plus the App ID it requires (`lima_codesign.py` reads both from the profile,
checks they match `dev.lima.browser`, and verifies them after signing).
Ad-hoc development builds skip the profile, since it only fits a Developer ID
signature. `LIMA_PROVISIONING_PROFILE` points at a different file for testing.

### Keys in Lima's keychain group (the helper's profile)

Lima keeps the store's data key and the secrets key in the Data Protection
keychain under the access group `575W282638.dev.lima.keys`, so only Lima can
read them and nothing ever prompts (docs/architecture/secrets.md, "Keys bound
to Lima's signature"; security review finding L-2). Lima's helper app
(`Contents/MacOS/lima-helper.app`, `dev.lima.browser.helper`) does the
reading, so it needs a provisioning profile of its own. Without one, releases
work exactly as before and keep the keys in their Secure Enclave–sealed files;
Diagnostics then shows **Where Lima's keys are kept** as a warning.

To turn it on (once; the portal steps need Liam):

1. Apple Developer account (team 575W282638) → Certificates, Identifiers &
   Profiles → Identifiers → **+** → App IDs → App. Description "Lima Helper",
   Bundle ID **Explicit** `dev.lima.browser.helper`. Tick **Keychain Sharing**
   if the list offers it for macOS; no other capability is needed.
2. Profiles → **+** → Distribution → **Developer ID**. App ID
   `dev.lima.browser.helper`, certificate: the Developer ID Application
   certificate Lima signs with (SHA-256 `a3d355ed…`, in
   `browser/release.json`). Name it "Lima Helper Developer ID" and download it.
3. Check it allows the group: `security cms -D -i LimaHelper.provisionprofile`
   should list `keychain-access-groups` with `575W282638.*` (or
   `575W282638.dev.lima.keys`) and `com.apple.application-identifier`
   `575W282638.dev.lima.browser.helper`. If the group is missing, enable
   Keychain Sharing on the identifier and regenerate the profile.
4. Either commit it as `browser/signing/LimaHelper.provisionprofile` (profiles
   aren't secret: every signed app ships its own inside, and this is how the
   passkey profile works), or add it as a GitHub Actions secret on the
   `release` environment: `base64 -i LimaHelper.provisionprofile | gh secret
   set LIMA_HELPER_PROVISIONING_PROFILE_BASE64 --env release`. A local
   release can point `LIMA_HELPER_PROVISIONING_PROFILE` at the file.

`repack.sh` embeds it as `lima-helper.app/Contents/embedded.provisionprofile`
only for Developer ID builds (ad-hoc `make browser` builds skip it, since it
only fits that certificate). `lima_codesign.py` reads the App ID and team from
it, checks the App ID is the helper's, that it hasn't expired and that it
allows `<team>.dev.lima.keys`, signs the helper's executable with exactly
`com.apple.application-identifier`, `com.apple.developer.team-identifier` and
`keychain-access-groups: [<team>.dev.lima.keys]`, and `verify` checks the
same (its last line says "keys in Lima's keychain group" or "keys in sealed
files (no helper profile)"). A profile that doesn't match stops the build
rather than ship a helper macOS would refuse to start.

After the first release with the profile, check on a Mac that has Lima
installed: open Lima, then Settings → About Lima → Diagnostics → **Where
Lima's keys are kept** should read "In Lima's own keychain item…", and
`~/Library/Application Support/Lima Browser/Runtime/device-key` should hold
only `{"v":2,"keychain":…}`. No prompt should appear at any point. The
profile renews with the Developer ID certificate; an expired profile fails the
build here, never on users' Macs.

### The Share extension

`repack.sh` builds "Save to Lima" (`Contents/PlugIns/LimaShare.appex`,
`dev.lima.browser.share`) with `browser/scripts/share_extension.sh` (swiftc, no
Xcode project) and `lima_codesign.py` signs it with the same identity before
the app, sandboxed with one temporary exception (read-write to
`~/Library/Application Support/Lima Browser/Shared Items/`). It needs no App ID
or provisioning profile: it uses no App Group and no restricted entitlement,
and notarization accepts temporary exceptions outside the App Store. `verify`
fails the build if the extension is missing, unsigned, or its `NSExtension`
plist is wrong. To try it on a development build:
`pluginkit -a build/Lima.app/Contents/PlugIns/LimaShare.appex` then
`pluginkit -e use -i dev.lima.browser.share` (undo with `pluginkit -r`).

## How a release flows

```
release.sh prepare --bump patch --push      VERSION, lima-host Info.plist, limaRuntimeVersion
release.sh tag --push                       annotated vX.Y.Z on origin/main (immutable)
gh workflow run release.yml -f tag=vX.Y.Z -f publish=true -f critical=false
  └─ assemble (no environment, no keys; this and the next three are skipped with publish_only=true)
       preflight → tests → release-shaped repack signed ad hoc (release.sh assemble)
       → browser tests on it → upload with the digest of its SHA256SUMS
  └─ sign     (environment: release; never launches the app)
       check digest → signing keys → re-sign (sign_app.sh) → notarize → zip + DMG
       → signed feed → verify (release.sh sign) → remove keys → upload with digest
  └─ launch   (no environment, no keys)
       check digest → open the signed app → install it over the previous release
  └─ stage    (environment: release-stage, as lima-stage; no signing keys, doesn't run the app)
       check both digests → private archive (GCS) → public versioned downloads (GCS) → GitHub draft
  └─ publish  (environment: release-publish, no reviewers, no signing keys)
       verify staged feed + public download → upload latest.json(.sig)
       → stable/Lima.dmg → un-draft GitHub release → verify live feed
```

`zen-bump.yml` runs this whole path unattended (see *Automatic security releases*). Neither environment
requires approval. The environments separate credentials instead:
- `release` is the only environment that can read the signing certificate and the feed key from
  Secret Manager.
- `release-publish` can write to the updates bucket but holds no keys.

GCP issues either credential only to jobs dispatched from `main`. The checks below gate every release,
attended or not.

The phases also run locally, one at a time: `release.sh preflight|build|verify|stage|publish --tag vX.Y.Z`.

Each phase protects something specific:
- **preflight**: refuses a dirty tree, a tag that isn't annotated, doesn't match `VERSION` or isn't on
  `origin/main`, a signing keychain without the pinned certificate, and a build number not above the
  live feed's.
- **build**: verifies the app *as extracted from the update zip*, which is what users actually receive.
- **stage**: uploads immutable objects (`--if-generation-match=0`). A rerun accepts identical bytes and
  refuses different ones. The public feed doesn't change.
- **publish**: requires `--yes`. It downloads the staged feed, verifies its signature and the public zip's
  digest, then swaps `latest.json` last, then re-reads and verifies the live feed.
- There is no un-publish. Clients never install a lower build, so a bad release is fixed by releasing a
  higher one.

Security releases (a Zen bump that changes Firefox): pass `critical=true`. Lima then shows a high-priority
"includes security fixes" bar.

## Automatic security releases

Zen ships Firefox's security fixes, so `zen-bump.yml` releases a new Zen tag without waiting for a person.
Every three hours a Linux job compares Zen's latest release with the pin. When they differ, a macOS job:

1. Runs `bump-zen.sh`, which verifies Zen's Developer ID team, notarization and DMG digest.
2. Runs the native tests, repacks Lima (including the Lima rebranding of Zen's `omni.ja`), and runs
   `source_smoke.py` headless against the result.
3. Commits the bump, then runs `release.sh prepare --bump patch --push` and `release.sh tag --push`.
4. Dispatches `release.yml` with `publish=true`. It sets `critical=true` when the Firefox version changed.

Only security releases skip the wait (`browser/scripts/release/zen_hold.py`, tested in
`test_release_tools.py`):
- **Ships at once:** the Firefox version changes (Mozilla ships its security fixes as Firefox releases),
  Zen's release notes mention security, a CVE or an MFSA advisory, or you run `zen-bump.yml` by hand.
- **Held 48 hours:** any other Zen release (same Firefox). It ships on the first check at least 48 hours
  after Zen published it, so a bad Zen-only release can be noticed and pulled first. The check job reads
  Zen's `surfer.json` to skip the macOS job while a release is held. The macOS job checks again against
  the DMG's own Firefox version and stops before committing if the release is still held. A held release
  is noted in the run summary, not reported as a failure. To ship one early, run the workflow by hand.

Any failure opens or updates a "failed" issue, which notifies you. A failure before step 3 pushes nothing,
and the next check retries the whole bump. After step 3 the pin on `main` is current, so the check compares
it with the engine in the live feed. If they differ and no release is running, a `resume` job finishes
that release:
- It bumps the version if only the Zen commit landed.
- It creates the tag if that's missing.
- It dispatches `release.yml` with `publish_only=true` if the draft is already staged, or a full release
  otherwise.

Neither job starts while a release run is queued or in progress. Commits land on `main` as `github-actions[bot]`, so pull before starting local work. Both release
environments must stay free of required reviewers, or the unattended release stops for approval.
Rebranding edits that no longer match Zen's files are reported as warnings in the job summary. They
never block a security update. Only a missing Lima `brand.ftl` fails the build.

## How installs update

1. Lima checks shortly after startup and every six hours. **Settings → Updates** also offers a manual check.
2. `lima-host` fetches `latest.json` and `latest.json.sig` and verifies the Ed25519 signature against the key
   compiled into the app's `Info.plist`. It rejects anything that isn't a strictly newer build, isn't https,
   or isn't on the feed's host.
3. **Rollout.** The feed carries `rolloutPercent` (10 by default, `LIMA_ROLLOUT_PERCENT`; 100 for a critical
   release) and `rolloutHours` (24, 0 for a critical release). Each install keeps a random slot between 0 and 1 in
   `Updates/rollout-slot`, never sent. An automatic check takes the release when its slot is inside the share
   allowed: the signed `stable/rollout.json` for that build once the rollout guard has written one, otherwise
   the feed's percentage, growing with the hours since `publishedAt` so a rollout finishes even without the
   guard. A check you start in Settings doesn't wait, unless the rollout is paused. See *Staged rollouts*.
4. **Chunks first.** The release cuts the signed app into content-defined chunks (`lima-host chunk-manifest`,
   uploaded to `stable/chunks/<sha256>.z`, manifest at `stable/<version>/manifest.json`, its digest in the
   signed feed). The app chunks its installed copy the same way, downloads only the chunks it lacks, verifies
   each against its digest and rebuilds the new app byte for byte. If that would save less than 30%, or
   anything doesn't check out, it uses the zip. Measured: 5.0.10 → a fresh build downloads 65 MB instead of 230 MB.
5. Otherwise it downloads the zip, checks size and SHA-256 against the signed feed, and extracts it. The new app must
   satisfy the installed app's designated requirement (same identifier, same pinned certificate) with strict
   and nested-code validation.
6. **Restart to update** passes the active Gecko profile directory to `lima-host apply-update`. The helper waits
   for the browser to quit, verifies the replacement, and exchanges the app bundles on the same volume. It
   verifies the installed app before reopening the original profile. A failed verification restores the old
   bundle. The previous app is stored under `~/Library/Application Support/Lima Browser/Updates/previous.noindex`.
   The log is `~/Library/Logs/Lima/update.log`.
7. **What's New.** The release notes are the commit messages since the previous tag (subject as the heading,
   body underneath; version bumps and trailers left out), bundled as `lima-release-notes.md`. After the
   restart, a What's New tab opens once with an illustrated card per change, drawn from its words. Write
   commit messages for the people who'll read them there.

## Staged rollouts

`.github/workflows/rollout-guard.yml` runs every three hours. Its `decide` job (environment `release`) reads the
report service's totals (`GET /v1/stats?days=7`, bearer token `lima-report-stats-token` from Secret Manager; it
answers only counts of reports, crash notes and freeze reports per Lima version per day, and shared site-fix
counts), the live feed and `stable/rollout.json`, and runs `browser/scripts/release/rollout_guard.py`:

- the new version's crash and freeze reports, scaled by its share of installs, more than twice everyone
  else's (and at least three): **pause**, and an issue opens;
- otherwise, six hours after the last step: **widen**, 10% → 25% → 50% → 100%;
- the first run for a build writes its state, so installs follow the guard from then on.

A change is signed in `decide` and uploaded by the `publish` job (environment `release-publish`, no keys) with
`release.sh publish-signed --yes`. Lima has no telemetry, so the counts are only of reports people sent; the
guard needs them to move together, not to be complete. By hand:

```
release.sh rollout --build 6003003 --percent 50 --yes        widen, or resume a paused rollout
release.sh rollout --build 6003003 --percent 10 --paused --yes
```

The report service needs `COUNTS_BUCKET` and `STATS_TOKEN` (`services/report-intake/deploy.sh` sets both up)
and the workflow reads `vars.LIMA_REPORT_STATS_URL` (default: the Cloud Run address). The `lima-release` service
account needs `secretAccessor` on `lima-report-stats-token`, which lives in the report service's project
(`stem-471602`; `vars.LIMA_REPORT_PROJECT` overrides it), not in `lima-build-prod`.

## The remote switch, cleanup rules and site fixes

Three small signed files sit beside the feed, each with `schemaVersion` 1 and a serial that only goes up
(installs keep the highest one that verifies against the pinned key, so a replayed older file changes
nothing). Lima fetches them with update checks only, never more often; a bad signature is ignored.

- `stable/switches.json`: turns a named feature off for everyone (it feeds `LimaFlags`, ahead of any
  override), on for the beta channel or for particular Macs (by the code Settings → About → Diagnostics and
  support → Features shows), or off for a range of builds; and turns off named cleanup rules
  (`search-clean/google/ads`, or one selector, `search-clean/google/ads/#tads`).

  ```
  release.sh switch --off-feature slow-traces --off-rule search-clean/bing/ai --yes
  release.sh switch --on-feature beta-preview:0a1b2c3d --clear-feature slow-traces --yes
  ```
- `stable/site-fixes.json`: sites that load only with fewer protections and the fix most people shared.
  `curl -H "Authorization: Bearer $TOKEN" "$STATS_URL?days=30" > stats.json`, then
  `release.sh site-fixes --stats stats.json --minimum 3 --yes`. Sites already listed stay.
- `stable/rollout.json`: above.

Each command reads the live copy, writes `dist/signed/<file>`, signs it with `LIMA_UPDATE_KEY_FILE` (refusing a
key that isn't the pinned one) and, with `--yes`, uploads the signature then the file. `release.sh
publish-signed --yes` uploads whatever is signed in `dist/signed` after checking it, without the key.

## Automatic rollback and safe start

The browser writes `lima-launches.json` in the profile as each launch begins and crosses it off once the session
is restored (`LimaSafeStart`). A launch still marked when Lima next starts crashed or was force-quit; one that
froze before it finished counts too. After two in a row:

- if this build was installed by an update in the last three days and the previous copy is kept
  (`Updates/previous.noindex`), `update.launchHealth` puts it back: the build goes into
  `Updates/blocked-builds.json` (never downloaded again), `lima-host apply-update --kind auto-rollback`
  verifies the kept copy's signature against the installed one, clears quarantine, swaps it in and reopens
  it, and that version says why. Three freezes or crashes since the update do the same;
- otherwise the launch is a safe start: only the steps that keep Lima locked, keyless and reportable run, the
  window is Zen's, and a bar offers Turn Back On and Send Report.

Only versions that include this code can say why they were put back, and a version older than this one would
download the bad build again; the rollout guard's pause covers that gap.

## Snapshots before updates and migrations

When an update has downloaded and verified, the runtime takes a snapshot of the store (a full `VACUUM INTO`
copy and its attachments) in `Runtime/safety/<stamp>-update/`; as the update installs, the profile's session
files (tabs, folders, Spaces, containers) are copied into it. A store in an older format is snapshotted before
its migration. The last three are kept, and Settings → Data → Before updates restores one.

## Symbols

`release.sh build` writes `dist/<tag>-symbols/Lima-<version>-symbols.zip` (`browser/scripts/release/symbols.sh`):
`symbols.json`, every Mach-O in the app by UUID and architecture, and a dSYM for `lima-host`. `stage` archives it
privately at `gs://<archive>/releases/<tag>/symbols/`, never in the public bucket or on GitHub. Crash notes in
reports name the crashed thread's frames as `binary+0xoffset (UUID)`; `services/report-intake/read.sh show`
passes them through `services/symbolicate/symbolicate.py`, which fetches that release's bundle (and, for
Zen's binaries, the archived app) with your own gcloud sign-in and uses `atos`. `symbolicate.py serve` answers
`POST /v1/symbolicate` on 127.0.0.1 for other tools (`SYMBOLICATE_TOKEN` as a bearer token if set).

## Upstream canary

`.github/workflows/upstream-canary.yml` runs nightly: it repacks Lima against Zen's newest release and newest
prerelease (Zen on the next Firefox) with `bump-zen.sh --canary` (verified, never committed) and runs
`source_smoke.py`, `zen_adapter.py` and `browser_parity.py`. A failure opens an "Upstream canary failed" issue.

## Recovering a failed release

Start by finding out what went live. Don't rerun the workflow blind.

```
curl -s https://storage.googleapis.com/lima-updates-940267100054/stable/latest.json | python3 -m json.tool
gh release view vX.Y.Z --json isDraft,assets --jq '{isDraft, assets: [.assets[].name]}'
```

| What you see | State | What to do |
|---|---|---|
| Feed `build` is the new release | **Live.** Installs already see it, and the feed swap is irreversible. A later step failed: the default DMG, un-drafting the GitHub release, or verifying the live feed | `gh workflow run release.yml -f tag=vX.Y.Z -f publish=true -f publish_only=true`. Publish resumes after the feed swap |
| Feed is older, and the draft has `latest.json` | Staged, not live | Same command. Rebuilding would make new bytes, which staging refuses (objects are immutable) |
| Feed is older, and there's no draft or `latest.json` | Build or staging failed | Fix the cause, then `gh workflow run release.yml -f tag=vX.Y.Z -f publish=true`. A partial stage refuses rebuilt bytes, so if that happens release the next patch version instead |
| Zen bump on `main`, but no `vX.Y.Z` tag | Tagging or dispatch failed | Wait for the next check (the `resume` job handles it), or run `zen-bump.yml` manually |

**Pulling a bad release.** `gh workflow run pull-release.yml -f tag=vX.Y.Z` (or `release.sh pull --tag vX.Y.Z --yes`)
points the feed and the download back at the previous release's own signed feed, so no one else takes the bad
build; with the 24-hour rollout, most installs won't have it yet. Installs that already updated keep it until a
higher build ships, so follow with a patch release. Close the "failed" issue once the live feed shows the
intended build.

## Before a release

Run `make ui-test` (JavaScript tests and the headless smoke test, including accessibility checks) and
`make visual` (screens in light and dark compared with `browser/tests/visual/golden`). If a screen changed on
purpose, check the images in `build/visual-diff/` and save new ones with `make visual-update`. Every release also
runs the smoke test in CI and installs the signed build over the current public release before publishing.

## Infrastructure (configured 2026-11-21)

| Piece | Where |
|---|---|
| Download page | https://lima.liamhosfeld.com: Cloud Run service `stem-portfolio-host` in `stem-471602`/`us-east1`, from `site/` (`site/deploy.sh`). `/download` is the download page and `/download/mac` redirects to `stable/Lima.dmg` |
| DNS (Wix) | `lima` A `216.239.32.21`, `.34.21`, `.36.21`, `.38.21`. Optional AAAA `2001:4860:4802:32::15`, `:34::15`, `:36::15`, `:38::15`. These are fixed Cloud Run domain-mapping addresses, so no load balancer is involved |
| Update feed and downloads | `gs://lima-updates-940267100054` (public read, CORS for the site): `stable/latest.json(.sig)`, `stable/Lima.dmg`, `stable/X.Y.Z/` |
| Private archive | `gs://lima-release-archive-940267100054/releases/vX.Y.Z/` |
| CI identity | Pool `github`, provider `lima`. It only accepts `hosfeldli/lima` workflows dispatched from `main` in environment `release`, `release-stage` or `release-publish` |
| `lima-release` SA | Usable only from the `release` environment. Reads `lima-signing-p12`, `lima-signing-p12-password`, `lima-update-ed25519-key`; creates (never overwrites) objects in both buckets |
| `lima-stage` SA | Usable only from the `release-stage` environment (the `stage` job). Creates (never overwrites) objects in both buckets and reads the archive back; no Secret Manager access, so staging never holds the signing keys. `lima-release` used to stage too: its bucket bindings for staging can be dropped once the first release has gone through on `lima-stage` (not done yet) |
| `lima-publish` SA | Usable only from `release-publish`. `objectUser` on the updates bucket; no secrets |
| Update key | Public key pinned in `browser/release.json`. Private key in Secret Manager and at `~/Library/Application Support/RayPlacement/Signing/lima-update-ed25519-key`; back it up offline |

### Repository settings (public since 2026-11-21)

The repo is public, so standard GitHub-hosted runners, macOS included, cost no Actions minutes (Release's macOS jobs now run on [the release Mac](#the-release-mac)). Commits
made from this checkout use the GitHub noreply address (repo-local `user.email`). Commits from before the
switch keep the original address.

- **Don't add required reviewers** to `release` or `release-publish`. Automatic security releases dispatch
  both jobs unattended, so a reviewer rule would hold every update until someone approves it.
- **Allow `github-actions[bot]` to push to `main`.** It commits each Zen bump and version bump directly. A
  branch rule that requires pull requests or blocks that bot stops automatic releases.
- **Tag ruleset (optional, recommended):** block updates and deletions of `v*` tags, but allow creation.
  The bot creates tags; nothing should move one.
- **Fork pull requests** run `ci.yml` only. They get a read-only token and no GCP credentials. GCP issues
  credentials only to jobs dispatched from `main` in the two environments.

The remaining controls are unchanged: preflight refuses tags that aren't annotated, don't match `VERSION`
or aren't on `origin/main`, and publishing needs the explicit `publish` input.

## The release Mac

GitHub's hosted macOS runners went hours without picking up a job on 2026-12-22, so Release's macOS jobs
(assemble, sign, launch, stage, publish) run on a self-hosted runner instead: an M1 MacBook Air that stays on,
registered as `lima-air` with the label `lima-release`. Dispatch with `-f runner=github` to use GitHub's
`macos-15` instead; the failure report still runs on `ubuntu-24.04`.

The unattended path has two machines, and each works without the other:
- **GitHub's hosted macOS** (faster) runs `zen-bump.yml` every three hours and `rollout-guard.yml` every three
  hours; a release a hosted bump dispatches runs hosted too.
- **The release Mac** is the backup: `zen-bump.yml` at midnight Eastern (05:00 UTC) and `rollout-guard.yml` at
  05:05 UTC run on it, and the releases they dispatch do too. Hosted macOS left these jobs cancelled
  unstarted on 2026-12-24 and 25, so security updates stopped shipping. Before it checks, the midnight run
  cancels any zen-bump, release or rollout-guard run whose hosted macOS job has waited over 30 minutes for a
  machine. The `resume` job then finishes that release on the Mac.

Each machine has its own concurrency group, and a bump the other machine already pushed is skipped. Run either
by hand with `-f runner=github` or `-f runner=release-mac`. `pull-release.yml` takes the same input (hosted by
default). The Mac's jobs keep gcloud's sign-in in their own `RUNNER_TEMP`. CI and anything a pull request
starts stay on hosted runners.

To check a machine without releasing: `gh workflow run zen-bump.yml -f runner=<machine> -f tag=<the previous
Zen tag> -f release=false` (verify, native tests, repack, smoke tests; commits nothing), and
`gh workflow run release.yml -f tag=<the live tag> -f rehearsal=true -f runner=<machine>` (assemble, sign,
notarize and launch-check; stages and publishes nothing).

Two kinds of glitch no longer fail a release on their own: a release-shaped browser check that fails runs once
more (a timing check can miss once on a busy Mac; a real regression fails twice), and `release.sh stage`
tries the GitHub draft upload three times (it timed out with HTTP 408 on 2026-12-25).

- **Runner:** `~/actions-runner`, installed as a LaunchAgent (`./svc.sh install && ./svc.sh start`), so it runs
  while the account is signed in. `./svc.sh status` checks it, `./svc.sh stop` pauses it. One job at a time.
  To register it again: `gh api -X POST repos/hosfeldli/lima/actions/runners/registration-token --jq .token`,
  then `./config.sh --url https://github.com/hosfeldli/lima --token <token> --labels lima-release --name lima-air --work _work --replace`.
- **Staying on:** `sudo pmset -a disablesleep 1` (sleep is off even with the lid closed). Keep it on power.
  After a restart the runner waits for the account to sign in.
- **Keys:** the same as on a hosted runner. The sign job fetches them through OIDC into a temporary keychain
  in `RUNNER_TEMP`, and `ci_signing.sh cleanup` deletes it whatever happens. Nothing is kept in the login keychain.
  The jobs that launch the app hold no keys and run after cleanup.
- **Only Release uses the label.** Nothing a pull request starts may use `self-hosted` or `lima-release`: a
  self-hosted runner on a public repo would run that code on the Mac. Workflows from outside contributors need
  approval (repository → Settings → Actions → *Require approval for all external contributors*).

## Rehearsing locally

`make release-rehearsal` builds a signed release of the working tree with your local Lima 4 keychain and a
**throwaway** feed key. It skips the git gates and uploads nothing. It then runs the updater integration
tests against real signed builds:
- a release accepts its own update;
- an ad-hoc build is rejected;
- the installer refuses a tampered bundle and swaps in a good one with a rollback copy.

Its output (`dist/vX.Y.Z`) is not for distribution: the feed key is not the pinned one.

## Workflow hardening

- Every action is pinned to a commit SHA, and checkouts use `persist-credentials: false`.
- Top-level `permissions: {}`, with only what each job needs.
- Inputs pass through `env`, never interpolated into scripts. There is no `pull_request_target`.
- Signing material exists only on the runner, comes from Secret Manager through OIDC, and is deleted before
  any upload step.
