# Lima

Lima is a calm Mac browser built on [Zen](https://zen-browser.app) and Firefox. It behaves like Zen, and adds a tidy sidebar, a local Notebook and a timeline of what you closed. Camera and microphone work on the first try. There is no generative AI, no cloud model, no agent and no telemetry; on-device learning is optional.

- **Tabs that stay in order.** Essentials, pinned tabs, folders (with optional Folder Rules), and temporary tabs and groups. Clear All closes every temporary tab, with Undo. The Cleanup broom closes duplicates and groups related tabs, with Review and Undo.
- **⌘K for everything.** Every command and setting in one palette, and search with instant answers and a calculator.
- **A Notebook in the browser.** A structured editor, Save to Notebook (⌥⌘S) and Quick Note (⌥⌘N).
- **Browsing Rewind.** A timeline of closed and cleared pages, with thumbnails, kept on your Mac for 30 days.
- **Everyday browsing, done right.** Search-page cleanup (hide AI answers, ads and Shorts), Apple Passwords and passkeys, bookmark import from Safari, Chrome, Arc, Brave, Edge, Firefox and Zen, Firefox add-ons, and small utilities (calculator, formatter, password generator, emoji, audio).
- **Automations.** Deterministic steps you set up once. No AI.
- **MCP, when you want it.** AI apps you choose can connect to Lima with per-app, per-scope permissions, hard denials, an activity log and Undo. Lima can also connect to MCP servers and run their tools as forms. Off until you turn it on in Settings → Integrations.

Download it at [lima.liamhosfeld.com](https://lima.liamhosfeld.com). Help is at [lima.liamhosfeld.com/help](https://lima.liamhosfeld.com/help), and privacy details are in [docs/PRIVACY.md](docs/PRIVACY.md).

## Develop

Use macOS 14 or later and a Swift 6 toolchain.

```sh
make bootstrap  # Fetch the pinned Zen source when working with upstream code
make test       # Run the Swift runtime tests
make browser    # Repack Zen with the Lima overlay into build/Lima.app
make ui-test    # Repack and test the browser in isolated profiles
make run        # Launch a development profile
```

The browser overlay lives in `browser/overlay/lima/`. The Swift runtime lives in `native/`, and the browser bridge is documented in `protocols/ipc/`. The website, help pages and legal policies live in `site/`.

See [PRODUCT.md](PRODUCT.md) for the product direction, the [Lima 6 validation checklist](docs/architecture/lima-6-validation.md) for release gates, the [build guide](docs/architecture/build.md) for the repack, and the [release guide](docs/RELEASING.md) for signing, verified updates and Zen security releases. Notes on features earlier versions had are in [docs/archive](docs/archive/).

Lima, Zen and Firefox are licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
