# Lima source-build pipeline

Status (2026-12-20): phases 1 and 2 done, `engine.yml` wired but never run,
upkeep drafted and dry-run locally (see "Upkeep" below) but not active. Lima
still ships the Zen repack (`docs/architecture/build.md`). This file records
the plan for building on Firefox and what exists in this repository so far.
Priorities after correctness: cost first, then security.

## Shape

- **Base.** Firefox regular releases (every two weeks), not ESR. Zen 1.26b's
  patches and `src/zen` are imported once into a Lima-owned fork of
  `mozilla-firefox/firefox` (`hosfeldli/lima-gecko`). Branch `lima/release` is a
  Firefox release tag plus Lima's commits; `lima/next` follows the newest beta;
  `lima/rerere` keeps recorded conflict fixes.
- **Engine.** `engine.yml` compiles only when the `lima/release` commit changes
  and the bucket doesn't already hold it. It runs in `hosfeldli/lima-engine-ci`,
  which holds nothing else, on a single-use (just-in-time) GitHub runner on a
  Spot `c4-highcpu-32` VM with no service account, `--max-run-duration=8h` and
  `--instance-termination-action=DELETE`. The engine is cross-compiled for
  `aarch64-apple-darwin` and written once to
  `gs://lima-engine-cache-940267100054/<commit>/` with its SHA-256. A teardown
  job always deletes the VM. The CPU quota fits one such VM, so builds never
  overlap: the WebDriver twin builds after the release engine on the same VM,
  and the on-demand fallback waits until the Spot VM is gone.
- **Release.** `release.yml` reuses the stored engine for every Lima release
  until the next Firefox release. It assembles and tests in a job without
  keys, then signs, notarizes and stages in a separate job that never launches
  the app, then runs a launch check in a third job without keys (D-1).
- **Upkeep.** `upkeep.yml` rebases onto each beta and release tag and merges
  point releases. Conflicts go down a ladder (clean apply with histogram and
  zdiff3, `git rerere`, Mergiraf, a boxed-in coding agent, then you). Every
  rung faces the same gates, and anything the agent wrote is tier C. Shadow
  mode first: it opens pull requests and ships nothing. Details below.
- **Tiers.** A: no Lima commit rewritten, all gates pass, ships with the normal
  rollout. B: commits rewritten outside protected paths, all gates pass, beta
  feed first, everyone after 48 hours. C: a protected path, more than 50
  rewritten lines, or a gate still failing: waits for your approval.
- **Cost.** About $2–3 a month, nothing when idle. Measured in Phase 1
  (2026-12-11) with `browser/scripts/cloud/phase1_startup.sh`: a cold
  build of `lima/release` took 13 minutes on a Spot `c4-highcpu-32`, of
  which `./mach build` (thin cross-LTO, ld64) was 8.5 minutes. It peaked at
  21 GB of disk and 21 GB of the 62 GB of memory. The app is 326 MB, or
  94 MB as tar.xz. Spot C4 in us-east1 is $0.815 an hour ($0.02074 per vCPU,
  $0.00236 per GB), on demand $1.36; the 100 GB disk adds about $0.01 an
  hour. A build costs about $0.20, and $0.30 with its WebDriver twin.

  | Item | Per month |
  | --- | --- |
  | Release engines (release candidate, release, about one point release), each with its WebDriver twin | ~3 × $0.30 |
  | Beta engines: one weekly build, plus one for any beta rebase that rewrote a Lima commit | ~5 × $0.30 |
  | On-demand fallback when Spot has no capacity | ~$0.35 a build, rare |
  | Bucket (the last few engines, about 100 MB each), network, VPC, workload identity | < $0.10 |
  | Coding agent (rung 4) | off; when on, at most $5 a conflicted stop (17 stops on 163.0b6, so a bad beta could reach ~$85, then nothing until the next one) |

  Not yet measured: PGO (a profile run on a Mac, then a profile-use build)
  and a warm cache. Neither looks worth the complexity at these prices. A
  $40/month budget on `lima-build-prod` emails at 50, 90 and 100%. The
  quota allows 64 C4 vCPUs in us-east1 (raised from 24; free).

## Upkeep

`upkeep.yml` runs hourly. The watch lists Firefox's tags and picks, most
urgent first, a newer release (a point release is merged, anything else
rebased), a release candidate whose release isn't tagged yet, then a newer
beta; until `lima/next` exists a beta starts from `lima/release`. A tag whose
`auto/<tag>` branch exists is skipped and the next one is considered.

Three jobs do the work, and only the last holds a write token:

1. **resolve** (no secrets; the fork and Firefox are public) runs
   `upkeep_job.sh resolve`: a blobless, shallow fetch from the old tag, a
   sparse checkout (`browser/lima` and the wrapper check's folders; conflicted
   files are written out wherever they are), `lima/rerere`'s fixes into
   `.git/rr-cache`, then `upkeep_resolve.py run`. At each stop of the rebase
   or merge every unmerged file goes down the ladder: rung 2 if rerere
   replayed a recorded fix (both sides staged, no markers left), else rung 3
   if Mergiraf, run on the three index stages, leaves no conflict at all.
   Settled files are staged; when a stop has nothing left the rebase
   continues and the next stop starts again. Then it records the tag, runs
   `intent_check`, `patch_budget`, `wrapper_check verify` and `tier.py`, saves
   the new rerere fixes as a local `lima/rerere` commit and uploads a bundle.
2. **agent** (only with `vars.UPKEEP_AGENT == 'on'` and files left; environment
   `engine-upkeep-agent`, which holds only `ANTHROPIC_API_KEY`) repeats the
   same run with rung 4: Claude Code 2.1.353 (checksum-pinned binary,
   `claude-opus-5-5`, `--bare`, tools Read and Edit only, Edit allowed only on
   the conflicted files, Read only in the work tree and the stop's context
   file, nothing else allowed, $5 budget a stop). The resolver then throws
   away any file whose text outside its conflict blocks changed, and
   everything if the agent touched another file. Its fixes are never saved
   to `lima/rerere`: a recorded fix replays as rung 2 without review.
3. **publish** (environment `engine-upkeep`, the App token) takes the bundle
   from whichever job finished without conflicts, decided by the jobs'
   results rather than the artifact. It checks the bundle (only `auto/<tag>`
   and `lima/rerere`, descending from the tag, `lima/rerere` holding only
   `rr-cache/` and its README and only fast-forwarding), re-decides the tier
   with `--agent` for the agent's result, pushes, and opens the pull request
   (or, when files are still left, one issue listing them with the report).

Tiers still depend on what changed, with one exception: anything from rung 4
is tier C, a pull request for you. A merge's conflict fixes count as
rewritten (range-diff skips merge commits).

### Dry run (2026-12-20, local, nothing pushed)

`lima/release` (9d1349f, 211 commits on FIREFOX_162_0_RELEASE), fetched as
upkeep does (38 MB of commits and trees), with Mergiraf 0.20.0. Rung 4 was a
stand-in that keeps both sides of each block, not the agent, so later stops
saw a plausible but unreviewed resolution.

- **FIREFOX_163_0b6_RELEASE (rebase):** 17 of 211 commits stopped, 18 files.
  Rung 1 applied the other 194. Mergiraf (rung 3) settled 6:
  `SessionStartup.sys.mjs`, `TabState.sys.mjs`, `tab-context-menu.mjs`,
  `UrlbarProviderHeuristicFallback.sys.mjs` and Servo's `media_features.rs`
  and `queries/feature.rs`. 12 needed rung 4 or you: `CustomKeys.sys.mjs`,
  `appmenu-viewcache.inc.xhtml` and `browser.ftl` (one commit),
  `Tabbrowser.sys.mjs`, `tab.mjs`, `tabs.mjs`, `tabs.css`,
  `URILoadingHelper.sys.mjs`, `BrowserProfiles.sys.mjs`, `browser.js`,
  `browser-sets.inc.xhtml`, `browser.xhtml`. Every one is a Zen patch.
  Run again from the same branch with the recorded fixes, rung 2 settled all
  18 across the 17 stops, with no Mergiraf or agent, and produced the same tree.
  End to end through `upkeep_job.sh`: without rung 4 it stops at the first
  of those files and lists it for the issue; with the stand-in it finishes,
  every gate passes, 13 Lima commits count as rewritten (the other conflicts
  only moved context), and the tier is C (the agent), B without it. The
  bundle is 26 MB, mostly the rebased commits' new Firefox-sized trees.
- **FIREFOX_162_0_1_RELEASE (merge):** run end to end with
  `upkeep_job.sh`: 47 Firefox commits merged with no conflict (rung 1), the
  gates passed once the tag commit stopped naming a missing test, tier A,
  and a 4.7 KB bundle (the merge, the tag commit and a first `lima/rerere`).
  Patch budget: 4,705 of 4,825 lines.

What the old draft got wrong, and the fixes: the tag commit's
`Intent-Test: browser/lima/tests/browser_firefox_tag.js` doesn't exist in the
fork, so every result failed `intent_check` and landed in tier C (the
commit now carries no trailer and both gates accept it only while it changes
exactly `browser/lima/firefox-tag`); the fetch failed outright
because `lima/rerere` doesn't exist; restoring `rr-cache` with
`git --work-tree=.git checkout` staged it in the index, so the rebase
refused to start; a merge that rerere or Mergiraf settled was never
committed, and any stop with no unmerged files left an empty conflict list
that pushed an unrebased `auto/<tag>` (after which the watch thought the tag
was done); `mergiraf solve` refuses zdiff3 conflicts; `sort -V` orders
`FIREFOX_162_0_RELEASE` after `FIREFOX_162_0_1_RELEASE`, so no point release
was ever picked; an old release candidate came back after a point release;
once a release had its `auto/` branch, betas were never looked at, and with
no `lima/next` they had no base anyway; range-diff skips merge commits, so a
merge's fixes read as tier A; each lazy blob fetch started a background
repack; range-diff can't pair a commit whose patch changed a lot, so two
rewritten Zen commits read as "disappeared" (tier.py now pairs them by
subject); and the fork has no Firefox tags, so pushing `auto/<tag>` would
also send up to the 557 beta commits since 162.0, whose blobs
a blobless runner would first have to download. With the tag's commit
already on the fork, the same push needs 2,709 objects, all present locally,
so publish first points `auto/firefox/<tag>` at the tag through the API (the
fork network holds those objects; untested until upkeep runs, and a plain
push still works if it fails, only slower).

## What stays out of the engine

Something moves into the fork only if it needs compiled code, is a security
boundary a profile must not undo, or must run before Lima's startup.
Everything else stays in `browser/overlay/lima`, so a Lima release never
recompiles the engine. Runtime wrappers of Firefox and Zen functions stay in
the overlay; the wrapper check catches a renamed or removed target.

## In this repository

| Piece | Where |
| --- | --- |
| Zen patch trim (keep or drop, with reasons) | `browser/scripts/engine/zen_trim.py` → `browser/source/zen-trim.json` |
| Engine pin | `engine` block in `browser/lima.lock.json` (the `zen` block stays until the repack retires) |
| Source mode | `LIMA_SOURCE_APP` + `LIMA_SOURCE_MANIFEST` + `LIMA_SOURCE_ARCHIVE` (all required; the archive's SHA-256 is always checked) in `repack.sh`; `verify_source_bundle.py` |
| Version identity | Gecko's version (162.0, then 163.0…) is the app and compatibility version in both builds (the repack's `application.ini` says the same), so a profile moves between them on one Firefox major without the downgrade prompt; Lima's version is `CFBundleShortVersionString` and `lima.version` in `lima.cfg`, which the About page, updater, reports and symbolication use. `lima.cfg` drops Gecko's startup caches when `lima.buildID` changes, because a reused engine keeps its build ID. `Profile=Lima Browser` is compiled in |
| Cloud resources | `browser/scripts/cloud/engine_infra.sh` (idempotent; project `lima-build-prod`) |
| Gates | `browser/scripts/engine/`: `wrapper_check.py`, `patch_budget.py`, `tier.py`, `safebrowsing_check.py`, `intent_check.py` |
| Protected paths | `browser/source/protected-paths.txt` |
| Draft workflows | `browser/engine-ci/engine.yml`, `browser/engine-ci/upkeep.yml` (not active; `engine.yml` moves to `hosfeldli/lima-engine-ci`, `upkeep.yml` to `.github/workflows` here) |
| Upkeep's conflict ladder | `browser/scripts/engine/upkeep_resolve.py` (rungs 2–4, the watch's tag order, `lima/rerere`), `browser/scripts/engine/upkeep_job.sh` (one resolution without a token; also the local dry run) |

Tests: `python3 -m unittest browser/scripts/engine/test_engine_tools.py`.

Decisions made while building these:

- **One engine for every mode.** The compiled bootstrap carries no release
  switch. Assembly writes `lima.cfg` (plus `browser/source/hardened.js` for
  releases) beside the engine and the bootstrap reads it from there; there is
  no autoconfig, so a profile can't point it elsewhere. The old Zen-source
  path (`make browser-source`, `prepare_source.py engine`) embedded the
  preferences and stops at `verify_source_bundle.py` now.
- **Write-once by permission too.** The engine writer may only create
  objects (`roles/storage.objectCreator`): it can't read, replace or delete
  them, so `--if-generation-match=0` can't be undone. Because it can't read,
  `engine.yml` records "stored" as a tag `engine/<key>` in
  `hosfeldli/lima-engine-ci`.
- **Staging waits for the launch check.** `release.yml` runs assemble → sign →
  launch → stage → publish. Stage holds bucket access but no signing keys and
  doesn't run the app; nothing is uploaded until the signed build has opened.
- **The VM holds no secrets.** It gets a one-job runner registration and
  nothing else. No Google API key is compiled in.
- **Safe Browsing key at assembly.** Lima's key ("Lima Safe Browsing",
  restricted to the Safe Browsing API) goes into the packaged prefs, not the
  binary. `release.yml`'s assemble job reads it from the `release-assemble`
  environment secret `LIMA_SAFEBROWSING_KEY`, and `repack.sh` appends the
  google4 `updateURL` and `gethashURL` to `lima.cfg` without printing it. A
  build-time keyfile would put the key on the VM and tie every engine to one
  key; this way rotating it needs no recompile. `safebrowsing_check.py` passes
  a compiled key (Zen's repack) or the injected prefs; release builds without
  either fail in `repack.sh`, and development builds warn. Not created yet:
  the secret waits for the owner.
- **No location key.** Lima uses macOS Core Location. Without a key, the
  network fallback URL keeps Firefox's placeholder, and
  `LimaLocation.sys.mjs` treats that (or any unexpanded `%…%`) as "no service"
  and skips the request.
- **Intent tests.** Imported Zen commits carry `Zen-Patch:` (or `Zen-Source:`)
  and `Zen-Group:`. Their group in `zen-trim.json` vouches for them through
  Zen's own tests, or through Lima's packaged checks for the five groups Zen
  has no tests for. Only Lima-authored commits need an `Intent-Test:` trailer.
- **Betas build sparingly.** Upkeep builds an engine for every release rebase,
  for a beta rebase only when it rewrote a Lima commit, and once a week for
  `lima/next`.
- **Wrappers.** The scan finds 37 wrapped functions at 36 sites in 18 modules
  (the plan's "22 modules" counted differently); `make lint` fails on a new
  wrapper that isn't listed.

## Trim result (Zen 1.26b)

287 patch files: 202 kept, 85 dropped. The dropped ones are lint
configuration, Windows and Linux code, Gecko's updater and Zen's signing,
`override_cert_checks_temp.patch`, `no_liquid_glass_icon.patch`, and Boosts.
The kept patches import in feature groups (identity, build, testing,
shortcuts, session store, tabs, address bar, Glance/split/compact, Spaces,
gestures, media, places, settings, migration, macOS, other UI hooks).

**Boosts is dropped** (owner, 2026-12-11). That takes 52 patches: its colour
pipeline, every caller of its `ToColor`/`CalcColor(frame)` signatures, and its
browsing-context and IPC fields. Two patches it had been grouped with stay:
blocked shortcuts (`BrowserParent.cpp`) and Zen Mods' stylesheet refresh.
`fork_import.py` leaves out Boosts' sources. `zen-fixups/0001-drop-boosts.patch`
removes what pointed at them: build files, the startup hook and actor, Zen's
site-data panel, the toolbar tint, the address-bar action, the Library
section, sharing, PGO training and their tests. Lima's site panel lost its
Boosts section and "Restyle…" button. The version patches
(`ZEN_FIREFOX_VERSION` for add-on compatibility) and the profile-folder patch
must stay: they are what lets the engine report Lima's version and keep the
existing profile.

## Cloud and GitHub resources

Created by `engine_infra.sh` in `lima-build-prod` (us-east1): the bucket
`lima-engine-cache-940267100054`; the service accounts `lima-engine-launcher`
(custom role `limaEngineLauncher`, limited to us-east1-b/-c and the
`lima-engine` subnet), `lima-engine-writer` (create only) and
`lima-engine-reader` (read only); the network `lima-engine` with no firewall
rules; the workload identity providers `lima-engine-reader` (hosfeldli/lima,
main) and `lima-engine-ci` (hosfeldli/lima-engine-ci, main, environment
`engine-build`); and a $40 budget. CPUS_ALL_REGIONS is 64.

On GitHub: `hosfeldli/lima-gecko` (fork, default branch `lima/release`,
Actions off) and `hosfeldli/lima-engine-ci` (public, SHA-pinned actions only,
approval for outside contributors' pull requests, environment
`engine-build` limited to main).

Owner steps (1 and 2 done by 2026-12-20; 3–7 are upkeep's):

1. **Engine runner App.** github.com → Settings → Developer settings → GitHub
   Apps → New GitHub App. Name "Lima engine runner", homepage
   `https://github.com/hosfeldli/lima-engine-ci`, untick Webhook → Active.
   Repository permissions: Administration → Read and write (only that;
   Metadata turns on by itself). "Only on this account". Create, note the App
   ID, then "Generate a private key". Install App → Only select repositories
   → `lima-engine-ci`. In lima-engine-ci → Settings → Environments →
   engine-build, add secrets `ENGINE_APP_ID` and `ENGINE_APP_KEY` (the .pem
   contents), then delete the downloaded .pem.
2. **Safe Browsing key.** hosfeldli/lima → Settings → Environments → New
   environment `release-assemble` (deployment branches: main), add secret
   `LIMA_SAFEBROWSING_KEY` from the "Lima Safe Browsing" key in
   `lima-build-prod`.
3. **Upkeep App.** A second App, "Lima upkeep", made like the first (no
   webhook, only this account) with repository permissions Contents, Pull
   requests and Issues (read and write). Install it on `lima-gecko` and
   `lima-engine-ci` only. On `lima-gecko`, add a branch ruleset that lets the
   App create and update only `auto/**` and `lima/rerere` (`lima/release`,
   `lima/next` and `main` stay yours), and optionally a label `agent-resolved`.
4. **Environments in hosfeldli/lima** (Settings → Environments), both with
   deployment branches "main" only:
   - `engine-upkeep`: secrets `ENGINE_UPKEEP_APP_ID` and
     `ENGINE_UPKEEP_APP_KEY` (the .pem; delete the download afterwards).
   - `engine-upkeep-agent`: secret `ANTHROPIC_API_KEY` and nothing else, only
     if you want rung 4. It is a separate environment on purpose: a job gets
     every secret of its environment, and the agent's job must not hold the
     App key. Use a key from a workspace with a monthly spend limit.
5. **Variables** (Settings → Secrets and variables → Actions → Variables):
   leave `UPKEEP_AGENT` and `UPKEEP_BUILD` unset (off) for shadow mode; set
   `UPKEEP_AGENT` to `on` to try rung 4, `UPKEEP_BUILD` to `on` once builds
   should follow rebases.
6. **lima/rerere.** Upkeep creates it with its first recorded fix, so nothing
   is required. To create it by hand first: in a lima-gecko clone with
   `origin` fetched, `python3 browser/scripts/engine/upkeep_resolve.py
   rerere-bootstrap .` then `git push origin lima/rerere`.
7. **Turn it on.** Move `browser/engine-ci/upkeep.yml` to
   `.github/workflows/upkeep.yml` on main (keep both forks public: resolve
   and agent fetch without a token). Its first hourly run picks
   FIREFOX_162_0_1_RELEASE, the next one 163's newest beta from
   `lima/release`; create `lima/next` from that pull request's branch once
   reviewed.

## Rollout

1. Fork and import the kept patches, one commit each. Done when `./mach build`
   succeeds on Linux.
2. One hand-run Spot build; measure time, disk and memory, then fix the cost.
   Done 2026-12-11 (see Cost); the engine still uses Firefox's unofficial
   branding (`Nightly.app`) until Lima's lands in `browser/branding/lima`.
3. Automate `engine.yml`, the watch and the bucket.
4. Source mode in `release.yml`; a test-signed build notarizes.
5. Parity gates from `source-migration.md`, then switch and retire the repack.
6. Upkeep in shadow mode for two Firefox versions, then tier A, then tier B.
   Drafted and dry-run (2026-12-20); waits for owner steps 3–7.

The full plan, with options compared, costs and risks, is the owner's
"Lima source build: recommended pipeline" document (2026-12-11).
