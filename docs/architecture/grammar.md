# Grammar

Liam (Dec 17): "Build a super duper competent grammar system that works throughout the browser and can be invoked system wide." Dec 18: "Don't just use the Mac's, use a grammar engine, open source, best and fastest available."

## The engine: Harper

Two open source, rule-based engines fit (both keep Lima's no-generative-AI rule: no model, nothing written for you):

| | Harper (Automattic) | LanguageTool |
|---|---|---|
| Language | Rust; one native binary (`harper-ls`, a Language Server) | Java; an HTTP server on a JVM |
| Licence | Apache-2.0: compatible with Lima's MPL 2.0, can ship inside the app | LGPL-2.1+: usable as a separate process, but every update must ship its source terms, and it brings a Java runtime |
| Speed (published) | "milliseconds to lint a document" | "several seconds to lint even a moderate-size document" (Harper's README, comparing the two) |
| Memory (published) | "less than 1/50th of LanguageTool's memory footprint" | needs a JVM beside it (not measured here) |
| What ships | one binary in the helper | the server, its rule data and a Java 17 runtime |
| Languages | English only | English, Spanish, French, German, Portuguese, Polish, Dutch and 20 more |
| Offline | yes | yes (the self-hosted server) |

**Choice: Harper.** It is the fastest by orders of magnitude, small enough to run on every keystroke pause inside Lima without a JVM in memory, and its Apache-2.0 licence sits cleanly beside MPL 2.0. Its one gap is languages: LanguageTool covers 25+, Harper English only. Lima's audience writes in English first; if other languages matter later, LanguageTool can be added as a second engine behind the same `GrammarEngine` protocol (Grammar.swift), started only for text Harper's language check says isn't English.

**Benchmark: the numbers above are the projects' own published figures**, not Lima's measurements. The development Mac now has Rust (rustup, cargo 1.100, December 2026), so `make browser` builds harper-ls into `browser/.cache/harper-3.2.0` once and bundles it; there's still no Java runtime here, so LanguageTool hasn't been started. To measure: time `grammar.check` on the test corpus against a build with harper-ls; for LanguageTool, install a JDK 17 and its standalone server. A release fails without Harper only when `LIMA_REQUIRE_GRAMMAR` is set; otherwise a release built without cargo ships with no grammar. The pinned version is harper-ls **3.2.0** (crates.io, 2026-11-13).

## Where it runs

`harper-ls` lives in the helper bundle, `Lima.app/Contents/MacOS/lima-helper.app/Contents/Resources/grammar/harper-ls` (with Harper's NOTICE), put there by `browser/scripts/bundle_harper.sh` during the repack and signed with no entitlements (`lima_codesign.py`). Builds without it simply have no grammar: Settings says so, nothing underlines, and the shortcut isn't registered. Development can point `LIMA_HARPER_LS` at any build.

Lima's runtime starts it on the first check (`GrammarService`, `HarperEngine`), speaks LSP over stdio (initialize, then per check `didOpen` → `publishDiagnostics` → `codeAction` quick fixes → `didClose`) and stops it after five idle minutes. Offsets are UTF-16 code units end to end. Text is checked on this Mac only, at most 20,000 characters at a time, and nothing is kept.

## In Lima: as you type

The `LimaGrammar` window actor (all frames, http and https pages) watches the text field you're in:

- Checked: text areas, text and search inputs and editable pages (`contenteditable`). Never: passwords, emails, numbers, URLs, usernames, one-time codes, read-only fields, or anything where the page turned spellcheck off (code editors). (`ui/grammar.sys.mjs` `checkable`.)
- 250 ms after you focus a field and 700 ms after you stop typing, its text goes to `grammar.check`. While you type, underlines shift with your edits (`shiftIssues`) and ones your edit touched wait for the next check.
- Underlines: red wavy for spelling, amber for grammar (`--lima-error`, `--lima-warning`). Text areas and inputs get a mirror of the field in a closed shadow root over it; editable pages use the CSS Custom Highlight API, so the page's DOM isn't changed.
- Put the caret on an underline (or click it) for a small card: the kind, Harper's message, up to four fixes and Ignore. A fix goes in as typing would (`insertText`, so ⌘Z undoes it). Ignore keeps that word quiet in the field.
- On unless you turn off **Settings → Shortcuts → Grammar → Check grammar as I type** (`grammar.settings { asYouType }`).

## From any app: ⌃⌘G

⌘G is Find Next and ⇧⌘G Find Previous (or Go to Folder) in every Mac app, so Lima can't take them; `shortcuts.grammar` refuses both. The shortcut is **⌃⌘G** ("G for grammar"), with ⌃⌥⌘G, ⌃⇧⌘G or Off in Settings. Known clash: some code editors (Sublime Text, VS Code's macOS keymap) use ⌃⌘G for "select all occurrences"; Settings offers the others.

It is registered by the helper's global hotkeys (`ClipboardShortcut`, id 6 → `grammar.summon`), beside ⌘Space, ⌃⌘V and ⇧⌘2, and only while this build has the engine. Pressed:

1. In another app, the runtime reads the focused field there with Accessibility (`GrammarTarget.front`): the selection, or the whole field without one; never a secure text field.
2. It checks the text and brings Lima forward (you pressed Lima's shortcut) with a card in the sidebar (`LimaGrammar.showCard`): each issue, its fix chosen in a menu (or Keep as is), and **Apply Fixes**.
3. Apply (`grammar.apply`) goes back to that app and writes the corrected text: the selection is replaced, or the field's value set if it still holds what was checked. If the app doesn't allow that, the text is copied for ⌘V and the toast says so.
4. Without Accessibility, the card says how to turn it on. Pressed in Lima, it checks the field you're in and opens the first issue's fixes.

## Tests

`GrammarTests` (UTF-16 line maths; the LSP client against a fake harper-ls that asks for configuration as Harper does; the engine-missing path; the shortcut rules), `browser/tests/grammar.test.mjs` (which fields, shifting, fixes). The real engine and the hotkey in other apps need a build with harper-ls and a Mac with Accessibility granted.
