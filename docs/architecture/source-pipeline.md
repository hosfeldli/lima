# Lima source-build pipeline

Status (2026-12-11): planned. Lima still ships the Zen repack
(`docs/architecture/build.md`). This file records the plan for building on
Firefox and what exists in this repository so far. Priorities after
correctness: cost first, then security.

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
  `aarch64-apple-darwin` and written once to `gs://lima-engine-cache/<commit>/`
  with its SHA-256. A teardown job always deletes the VM.
- **Release.** `release.yml` reuses the stored engine for every Lima release
  until the next Firefox release. It assembles and tests in a job without
  keys, then signs, notarizes and stages in a separate job that never launches
  the app, then runs a launch check in a third job without keys (D-1).
- **Upkeep.** `upkeep.yml` rebases onto each beta and release tag and merges
  point releases. Conflicts go down a ladder (clean apply with histogram and
  zdiff3, `git rerere`, Mergiraf, a boxed-in coding agent, then you). Every
  rung faces the same gates. Shadow mode first: it opens pull requests and
  ships nothing.
- **Tiers.** A: no Lima commit rewritten, all gates pass, ships with the normal
  rollout. B: commits rewritten outside protected paths, all gates pass, beta
  feed first, everyone after 48 hours. C: a protected path, more than 50
  rewritten lines, or a gate still failing: waits for your approval.
- **Cost.** About $18–30 a month (VM time for release, beta, WebDriver-twin and
  PGO builds) plus coding-agent use. All figures are estimates until Phase 1
  measures a real compile.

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
| Source mode | `LIMA_SOURCE_APP` + `LIMA_SOURCE_MANIFEST` in `repack.sh`; `verify_source_bundle.py` |
| Version identity | `repack.sh` writes Lima's version, build ID and `Profile=Lima Browser` into the engine's `application.ini` |
| Gates | `browser/scripts/engine/`: `wrapper_check.py`, `patch_budget.py`, `tier.py`, `safebrowsing_check.py`, `intent_check.py` |
| Protected paths | `browser/source/protected-paths.txt` |
| Draft workflows | `browser/engine-ci/engine.yml`, `browser/engine-ci/upkeep.yml` (not active; `engine.yml` moves to `hosfeldli/lima-engine-ci`, `upkeep.yml` to `.github/workflows` here) |

Tests: `python3 -m unittest browser/scripts/engine/test_engine_tools.py`.

Decisions made while building these:

- **One engine for every mode.** The compiled bootstrap carries no release
  switch. Assembly writes `lima.cfg` (plus `browser/source/hardened.js` for
  releases) beside the engine and the bootstrap reads it from there; there is
  no autoconfig, so a profile can't point it elsewhere. The old Zen-source
  path (`make browser-source`, `prepare_source.py engine`) embedded the
  preferences and stops at `verify_source_bundle.py` now.
- **Write-once by permission too.** The engine writer may create and read
  objects but not delete them, so `--if-generation-match=0` can't be undone by
  an overwrite.
- **Staging waits for the launch check.** `release.yml` runs assemble → sign →
  launch → stage → publish. Stage holds bucket access but no signing keys and
  doesn't run the app; nothing is uploaded until the signed build has opened.
- **The VM's only secrets are the API keys,** which ship inside the binary
  anyway; it holds no Lima credential.
- **Wrappers.** The scan finds 37 wrapped functions at 36 sites in 18 modules
  (the plan's "22 modules" counted differently); `make lint` fails on a new
  wrapper that isn't listed.

## Trim result (Zen 1.26b)

287 patch files: 254 kept, 33 dropped (lint configuration, Windows and Linux
code, Gecko's updater and Zen's signing, `override_cert_checks_temp.patch`,
`no_liquid_glass_icon.patch`). The compiled patches mostly stay: 51 of them
carry Boosts, whose colour pipeline changes a signature every compiled caller
must follow, and Lima's site panel uses Boosts. Dropping Boosts is the
largest remaining cut and an owner decision. The version patches
(`ZEN_FIREFOX_VERSION` for add-on compatibility) and the profile-folder patch
must stay: they are what lets the engine report Lima's version and keep the
existing profile.

## Rollout

1. Fork and import the kept patches, one commit each. Done when `./mach build`
   succeeds on Linux.
2. One hand-run Spot build; measure time, disk and memory, then fix the cost.
3. Automate `engine.yml`, the watch and the bucket.
4. Source mode in `release.yml`; a test-signed build notarizes.
5. Parity gates from `source-migration.md`, then switch and retire the repack.
6. Upkeep in shadow mode for two Firefox versions, then tier A, then tier B.

The full plan, with options compared, costs and risks, is the owner's
"Lima source build: recommended pipeline" document (2026-12-11).
