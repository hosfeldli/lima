# Dependency inventory

Every piece of third-party code or data Lima ships or builds with, its
version, its licence and where it's used. Updated 2026-12-04 (Lima 6.1
development). Lima has no third-party Swift packages and no npm packages
at run time; everything else it uses comes with macOS or with Zen.

When you add, update or remove one, change this page in the same commit.
Shipped files that are copied into Lima.app are also pinned by digest in
`browser/vendor-assets.json`, and the repack refuses to build if one differs.

## Shipped in Lima.app

| Dependency | Version | Licence | Where it's used | Pinned by |
| --- | --- | --- | --- | --- |
| Zen Browser (macOS universal DMG) | 1.25b (commit `046d15f`) | MPL 2.0 | The whole browser Lima repacks: sidebar, Essentials, folders, Glance, split view | `browser/lima.lock.json` (tag, commit, DMG SHA-256, signing team) |
| Firefox / Gecko (inside Zen) | 161.0 | MPL 2.0 (with components under their own licences, listed in `about:license`) | Engine, pdf.js (inline PDF previews in notes), SessionStore, Places | Zen's release; Firefox source SHA-512 in `browser/lima.lock.json` |
| Google Workspace CLI (`gws`, universal binary) | 0.22.5 | Apache-2.0 | Sign in with Google: `gws auth login/status/logout` and four read-only Gmail and Calendar commands (`GoogleCLI.swift`) | `browser/lima.lock.json` (version, per-arch SHA-256; `bundle_gws.sh`), the same pins in `GoogleCLI.swift` for the on-demand download |
| orderedmap | 2.1.1 | MIT | Notes editor (ProseMirror) | `browser/vendor/prosemirror/package-lock.json`, bundle digest in `browser/vendor-assets.json` |
| prosemirror-commands | 1.7.2 | MIT | Notes editor | same |
| prosemirror-dropcursor | 1.8.4 | MIT | Notes editor | same |
| prosemirror-gapcursor | 1.4.1 | MIT | Notes editor | same |
| prosemirror-history | 1.5.1 | MIT | Notes editor (Undo) | same |
| prosemirror-inputrules | 1.6.0 | MIT | Notes editor (Markdown shortcuts) | same |
| prosemirror-keymap | 1.2.3 | MIT | Notes editor | same |
| prosemirror-model | 1.25.13 | MIT | Notes editor; `browser/tests/note-format.test.mjs` and `property.test.mjs` | same |
| prosemirror-schema-list | 1.6.0 | MIT | Notes editor (lists) | same |
| prosemirror-state | 1.4.4 | MIT | Notes editor | same |
| prosemirror-tables | 1.8.5 | MIT | Notes editor (tables, table formulas) | same |
| prosemirror-transform | 1.12.6 | MIT | Notes editor | same |
| prosemirror-view | 1.42.9 | MIT | Notes editor | same |
| rope-sequence | 1.3.4 | MIT | Notes editor (history) | same |
| w3c-keyname | 2.2.8 | MIT | Notes editor (keys) | same |
| QuickJS (inside quickjs-emscripten's WebAssembly build) | 2025-09-13 (bellard/quickjs `f1139494`) | MIT | Note scripts' sandbox engine ([note-scripts.md](note-scripts.md)) | `browser/vendor/quickjs/package-lock.json`, bundle digest in `browser/vendor-assets.json` |
| quickjs-emscripten-core | 0.32.0 | MIT | Note scripts (QuickJS's JavaScript interface) | same |
| @jitl/quickjs-singlefile-browser-release-sync | 0.32.0 | MIT | Note scripts (QuickJS compiled to WebAssembly, embedded) | same |
| @jitl/quickjs-ffi-types | 0.32.0 | MIT | Note scripts | same |
| Unicode `emoji-test.txt` | Emoji 17.0 (2025-08-04) | Unicode License v3 | Emoji picker and search (`native/Sources/LimaRuntime/Resources/emoji-test.txt`) | Checked in |

All ProseMirror packages are bundled into one file,
`browser/overlay/lima/ui/vendor/prosemirror.js`, by
`browser/scripts/vendor_prosemirror.sh`; its header lists the packages and
licences again.

QuickJS and quickjs-emscripten are bundled into
`browser/overlay/lima/ui/vendor/quickjs.js` by `browser/scripts/vendor_quickjs.sh`
(the WebAssembly embedded, so nothing is fetched); its header carries both
MIT notices.

## System frameworks (macOS 14 or later)

Not third-party code in the bundle, listed so it's clear what the native
runtime leans on: Foundation, AppKit, CryptoKit and CommonCrypto (store
encryption, attachment addresses, PKCE), Security and LocalAuthentication
(Secure Enclave device key, Touch ID for locked notes and the app lock),
SQLite3 (the encrypted store and its snapshots), Vision and CoreImage
(text on screen, screenshots), NaturalLanguage (on-device grouping in
Cleanup), EventKit (Calendar and Reminders), AppIntents (Apple Shortcuts),
ImageIO, UniformTypeIdentifiers, ApplicationServices, Carbon (global
shortcuts), CoreAudio (audio outputs) and Darwin.

## Build and test only

| Dependency | Version | Licence | Where it's used |
| --- | --- | --- | --- |
| esbuild | 0.28.2 | MIT | Bundling ProseMirror (`browser/scripts/vendor_prosemirror.sh`); never shipped |
| Swift toolchain, Swift Testing | Swift 6 | Apache 2.0 | `native/` build and tests |
| Node.js (built-in `node:test`) | 20 or later | MIT | `browser/tests/*.test.mjs`, benchmarks |
| Python 3 (standard library only) | 3.9 or later | PSF | Repack, packaged-browser tests, site builds |
| actionlint (Docker image `rhysd/actionlint`) | 1.7.12 | MIT | `make lint`, CI |
| ShellCheck | runner's | GPL 3.0 (tool only) | `make lint`, CI |
| actions/checkout | v4.2.2, pinned by commit | MIT | GitHub workflows |
| actions/upload-artifact | v4.6.2, pinned by commit | MIT | GitHub workflows |
| google-github-actions/auth, setup-gcloud | pinned by commit | Apache 2.0 | Website deploy workflow |
| nginx (`nginxinc/nginx-unprivileged`) | 1.27-alpine | BSD 2-Clause | Serves the website (`site/Dockerfile`); not part of Lima.app |

## Network services (not code)

Listed in `site/legal/privacy.md` with what each receives: Open-Meteo
(Today's weather, no key), Google (only after you connect your account),
GitHub Releases (updates), and the search engine you choose.

## Written in Lima, not vendored

Things that might look like libraries but are Lima's own code: the
calculator and units (`ui/calculator.sys.mjs`, `LimaRuntime/Tools.swift`),
table formulas and the calculation graph (`ui/calc-graph.sys.mjs`), the
QR encoder (runtime `tools.qr`), code highlighting in notes, the Markdown
note format (`ui/note-format.sys.mjs`), search ranking, and the MCP server.
