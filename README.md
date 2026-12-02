# Lima

Lima is a macOS browser built on Zen and Firefox. It brings vertical tabs, folders, a local Notebook, and practical browser tools together in one window. Lima has no built-in AI: AI apps you choose can connect to it over MCP, which is off until you turn it on in Settings → Integrations.

## Develop

```sh
make bootstrap  # Fetch the pinned Zen source when working with upstream code
make test       # Run the Swift runtime tests
make ui-test    # Repack and test the browser in isolated profiles
make run        # Launch a development profile
```

The browser overlay lives in `browser/overlay/lima/`. The Swift runtime lives in `native/`, and the browser bridge is documented in `protocols/ipc/`.

See the [Lima 6 validation checklist](docs/architecture/lima-6-validation.md) for the browser-first roadmap and release gates. The [build guide](docs/architecture/build.md) explains the repack and the [release guide](docs/RELEASING.md) covers signing, verified updates, and Zen security releases.

Lima, Zen, and Firefox are licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
