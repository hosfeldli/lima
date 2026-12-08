# Secrets: Lima's own store, no Keychain

Decided 2026-12-08 (round 7): Lima doesn't use the macOS Keychain at runtime. Keychain prompts after updates, Keychain items left behind on uninstall, and a second store to reason about are all gone. Every secret Lima keeps lives in files in its data folder (`~/Library/Application Support/Lima Browser/Runtime`).

## What's kept where

| File | Holds | Key |
|---|---|---|
| `device-key` | The data key for the encrypted store (notes, timeline, clipboard history, settings) | Sealed by the Secure Enclave (`DeviceKeyProvider`, since 6.0.1) |
| `secrets` | Sign-ins and credentials: Google tokens (`google.tokens`), MCP bearer tokens (`mcp.connection/<id>`), MCP OAuth tokens (`mcp.oauth/<id>`), and `gws`'s files (`gws/<file name>`) | Its own key, `secrets-key`, sealed by the Secure Enclave |
| `secrets-key` | The secrets key, sealed | The Secure Enclave |

`SecretStore` (`native/Sources/LimaStorage/SecretStore.swift`) keeps one JSON map of name → bytes, sealed with AES-256-GCM (associated data `lima-secrets-v1`) and written atomically as a 0600 file in a 0700 folder (`PrivateFile`). The runtime reads it once and keeps it in memory while it runs.

The secrets have their own key, separate from the data key, on purpose: a recovery key you export for your notes (Settings → Data & Backup) never opens your sign-ins. Sign-ins are easy to get again and shouldn't travel.

Neither `secrets` nor `secrets-key` is in Lima's backups (Snapshots copy only `store/`), and both are marked excluded from Time Machine (`isExcludedFromBackup`). A restored copy couldn't be opened on another Mac anyway.

## How the key is sealed

`DeviceKeyProvider` makes a P-256 key-agreement key inside the Secure Enclave (`SecureEnclave.P256.KeyAgreement.PrivateKey`, no access-control flags, so opening never asks anything) and keeps only its `dataRepresentation`, an opaque handle that only this Mac's Secure Enclave can use. The 256-bit key is sealed to it with ECIES: an ephemeral P-256 key, ECDH with the enclave key's public key, HKDF-SHA256 (`lima-device-key-v1`), AES-GCM. The file holds the handle, the ephemeral public key and the box. Nothing here is a Keychain item; CryptoKit's Secure Enclave keys aren't stored in the Keychain.

A copy of the files is useless anywhere else: only this Mac's Secure Enclave can unwrap the key.

### Macs without a Secure Enclave

Intel Macs without a T2 chip have no Secure Enclave (`SecureEnclave.isAvailable` is false). There, the key file holds the key itself, readable only by your macOS account (0600 in a 0700 folder). The trade-off:

- **Same as before for other accounts and other Macs:** other users on the Mac can't read the file, and nothing leaves the Mac.
- **Weaker against software running as you, or a copy of your disk:** a program running as your user, or anyone holding an unencrypted copy of your home folder, can read the key and open the secrets. A Keychain item marked "this device only" was a little harder to reach (another app would trigger a prompt). FileVault protects a powered-off Mac in both cases.
- **Why accept it:** the Keychain's protection came with prompts after every update of an ad-hoc or re-signed build, and items that outlive Lima. These Macs are a small minority, macOS 14 (Lima's minimum) still runs on a few of them, and the data at stake is revocable tokens (sign out, or revoke at Google or the server).

The same fallback has applied to `device-key` since 6.0.1.

## Moving out of the Keychain (once)

Earlier versions kept four kinds of Keychain items. On the first launch of this version the runtime moves them (`KeychainMigration`, `Runtime.moveSecrets`):

| Keychain service | Account | Moves to |
|---|---|---|
| `dev.lima.runtime` | `data-encryption-key` | `device-key` (`DeviceKeyProvider`, since 6.0.1) |
| `dev.lima.browser.google` | `default` | `google.tokens` |
| `dev.lima.browser.mcp.connection` | each connection id | `mcp.connection/<id>` |
| `dev.lima.browser.mcp.oauth` | each connection id | `mcp.oauth/<id>` |

The move never loses a secret:

- Each secret is written to the store and read back from the file before its Keychain item is deleted.
- If the store already has that secret (a move cut short after writing, before deleting), the store's copy wins (it may be newer) and only the Keychain copy goes.
- A read that fails (for example you click Deny when macOS asks once for an old item), a write that fails, or a delete that fails leaves that item in the Keychain, and the move runs again next launch.
- Only when every item has moved does a marker (`migration/keychain-v1`) go in the store. After that Lima never looks in the Keychain again.
- Test and development profiles (`LIMA_KEY_FILE`) never look in the Keychain, so a test run can't take your real items.

`SecretStoreTests.swift` checks each of these with a stand-in for the Keychain. On a real Mac, macOS may show one Keychain prompt per old item the first time, because the items were created by an earlier build.

## gws (Sign in with Google)

`gws` would otherwise keep its sign-in in `~/.config/gws`, encrypted with a key it stores in the login Keychain (service `gws-cli`). Lima instead runs every `gws` command with:

- `GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND=file`: gws keeps its AES key in a `.encryption_key` file beside `credentials.enc`, never the Keychain.
- `GOOGLE_WORKSPACE_CLI_CONFIG_DIR` set to a new private folder, `gws/run/<uuid>` in Lima's data (0700, files 0600). Before the command Lima writes gws's files there from the secrets store; afterwards it stores what gws added, changed or removed, then deletes the folder. Only changed files are stored, so two commands at once can't put back an older sign-in. Folders a crash left behind are removed the next time the runtime starts. gws's discovery cache (`cache`, not secret) is a link to `gws/cache`.

The plaintext key file exists on disk only while a command runs, in a folder only you can read. A standalone `gws` in `~/.config/gws` is left exactly as it is: Lima copies its OAuth client (`client_secret.json`) once so Sign in with Google works, but not its sign-in, which sits behind gws's own Keychain key. You sign in once in Lima.

Release builds run only the `gws` inside Lima.app, and only if it's signed like Lima (`CodeTrust.isSignedLikeSelf`), or the pinned release Lima downloaded and checked by SHA-256. `LIMA_GWS_PATH` works only in debug builds. `google_gws.py` puts its stand-in in a clone of a development build instead.

## What isn't affected

- **Locked notes** use a separate Secure Enclave key with `.userPresence` (`EnclaveSecureNoteKeys`), so opening one asks for Touch ID or your password. That's LocalAuthentication, not the Keychain.
- **Apple Passwords** (`LimaPasswords.sys.mjs`): Apple's iCloud Passwords add-on talks to Apple's Passwords helper; Lima itself never reads or writes the Keychain for it.
- **Release signing** in CI uses a temporary build keychain; that's build tooling, not the app.
