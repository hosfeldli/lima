# Roadmap status

Each stream records the roadmap review items it owns (`roadmap-review-2026-12-03.md`): done, verified (proved by a test or measurement), or needs a person.

## Release reliability, performance and consolidation (§1, §20, §22)

### §1 Release reliability
- CI config — verified: `ci.yml` runs every unit suite; main's only failure is the Search benchmark (p95 138 ms on the runner), a regression `f821f24` on lima6 already fixes (154 → 64 ms locally under load).
- Camera/mic on physical Macs — needs a person: `browser/tests/hardware_session.py` walks the checklist and records the result.
- Screen sharing across macOS 14, 15, 26 — needs a person (same harness).
- Call recovery after sleep, device loss, permission changes — needs a person (same harness); simulated paths stay in `site_permissions.py` and `call_protection.py`.
- Browser parity for downloads, extensions, media, error pages — done: `browser_features.py`; found and fixed Retry failing when a site can't resume.
- Legacy migration against 20 profiles — done: `LegacyProfilesTests.swift`; found and fixed one damaged note, timeline entry or setting stopping the runtime from opening, exports failing on one odd record, older workspaces and Lima 4 notes being skipped, and the import never marking itself verified after a migrated note was edited.
- Performance benchmarks on the M1 Air — done on this Mac (`perf_budgets.py`, calibrated); the M1 Air run needs a person.
- Block publishing on failed regression tests — done: release.yml also runs `browser_features`, `crash_recovery`, `consolidation`, `perf_budgets` and the Search benchmark on the signed build.
- Documentation consistency — done: DESIGN.md describes Lima 6 (Lima 5 archived), zen-integration.md's addresses, browser-overrides.md (dictation key, duplicate ⌘Space), validation checklist, AGENTS.md test list.
- Zen adapter against upstream — verified: `zen_adapter.py` passes on the 1.25b build and runs in every Zen bump.

### §20 Performance and reliability
- Tab switching — verified: median 30–50 ms at 10–500 tabs (headless frames are 50 ms apart), budget 100.
- Row-level sidebar updates — verified: one title change touches 1 row at 500 tabs (budget 3).
- Batch operations — verified: Clear All of 500 tabs 780 ms, Undo 1.1 s (budgets 1.5 s / 3 s); the session is now saved right after each bulk change.
- Incremental indexing — verified: `IncrementalIndexTests.swift` (one note replaced or removed, no rebuild).
- Lazy loading — verified: `lazy-imports.test.mjs`; Pip's idle timer now starts only on pages that show Pip.
- Idle usage — done: removed always-on timers (Downloads 1 s, Gmail/Calendar 5 s and 3 s when off, idle-unload 2 min when off, Pip 10 s on every Lima page); idle runtime 0.0% CPU and 23.6 MB, browser 0.8% headless.
- Transactional changes — done: a note delete that fails keeps the note; `FaultInjectionTests.swift` covers failed writes, half-finished transactions and Rewind records.
- Dependency reduction — verified: no third-party Swift packages, one vendored library (ProseMirror, digest-pinned); four unused image assets removed.
- Search latency — verified: panel opens in 4–12 ms, first results under 1 ms (budgets 100 / 50); `search-bench.mjs` p95 64 ms against 76.
- Note editing and large documents — verified: `notes_editor.py` (50,000 words, typing p95 < 16 ms); paste of 5,000 words 19 ms, autosave 344 ms.
- 10–500 tabs — verified: Cleanup analysis p95 10–18 ms at 500 (budget 30; review target 20).
- Canvas — verified: 300 cards and 150 links open in ~100 ms; a move redraws every card (5–75 ms) — left to the Notes stream.
- Crash recovery — done: `crash_recovery.py` (kill during editing, after Clear All of 200 tabs, runtime killed while typing); editor now retries a failed save, and the runtime restarts however long Lima has run.
- Storage migration — verified: 20 profiles reopen with store format 2.
- Release gates — done (see §1).

### §22 Consolidation
- No AI, workspace, Spaces, terminal, Image Studio or dictation entry points — verified: `ConsolidationTests.swift` (bridge methods, capability manifest, MCP catalog, old methods answer unknown) and `consolidation.py` (⌘K, menu bar, Lima buttons).
- Legacy routes — done: Workspaces, Agents, Terminal and Screenshot Studio addresses explain where the work lives; Scheduled Tasks open Automations.
- Docs — done: Lima 5 interface archived; dead agent code removed from tab unloading and Rewind.
- Dependencies — verified (see §20).
- Shared capabilities — verified: the capability manifest drives ⌘K, Search and MCP (`CapabilityTests.swift`).
- Legacy tests out of CI — verified: no test references retired services; the stale sidebar benchmark is gone.
