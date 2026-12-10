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

- **Locked notes** use a separate Secure Enclave key with `.userPresence` (`EnclaveSecureNoteKeys`), so opening one asks for Touch ID (in Lima's unlock card, below) or your password. That's LocalAuthentication, not the Keychain.
- **Apple Passwords** (`LimaPasswords.sys.mjs`): Apple's iCloud Passwords add-on talks to Apple's Passwords helper; Lima itself never reads or writes the Keychain for it.
- **Release signing** in CI uses a temporary build keychain; that's build tooling, not the app.

## Keychain audit (round 8)

Liam's rule: no feature may make anyone sign in to, or approve, a Keychain prompt. Searched every native and overlay source, the launcher and the scripts for `SecItem*`, `SecKeychain*`, `kSecClass`, `SecTrustSettings`, the `security` command, Keychain-backed Firefox services, gws's keyring and the updater. Results:

| Path | Before | Now |
|---|---|---|
| Lima's own secrets (store key, Google, MCP, gws) | Moved out in round 7 | Unchanged: `SecretStore` and `DeviceKeyProvider`. The only Keychain calls left are the one-time move (`KeychainMigration.swift`, and `KeychainKeyProvider`'s read-and-delete in `KeyProvider.swift`) |
| Firefox's `OSKeyStore` (saved card numbers, encrypted backups, the password manager's "confirm it's you") | Kept a secret, "Zen Encrypted Storage", in the login Keychain; its first use wrote the item | Replaced. `LimaKeyStore.sys.mjs` registers Lima's own `@mozilla.org/security/oskeystore;1` at startup (same `nsIOSKeyStore` interface); the secret lives in `SecretStore` as `oskeystore/<label>` through the browser-only `keystore.*` methods, and AES-256-GCM runs in the browser with Web Crypto. Card numbers saved before 6.4 were sealed with the Keychain secret, which Lima doesn't read (the item could be the Zen browser's own), so they need entering again; the old item, if any, is left for you to delete in Keychain Access |
| Firefox's client certificates module (`security.osclientcerts.autoload`) | On: TLS client authentication signs with private keys in the Keychain, and macOS asks to allow it | Locked off in `lima.cfg` |
| Certificate authorities in the Mac's Keychain (`security.enterprise_roots.enabled`) | On by default, and Firefox turned it on by itself after a certificate error that looked like interception | Off by default; Settings → Security → Trust Certificates Added to This Mac turns it on (it only reads certificates and never asks). The automatic switch (`security.certerrors.mitm.auto_enable_enterprise_roots`) is locked off |
| gws | File keyring | Unchanged (`GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND=file`) |
| Updater | No Keychain use (Ed25519-signed feed, no Sparkle) | Unchanged |
| Firefox's password manager | `key4.db` (NSS), never the Keychain; its primary password is NSS too | Unchanged. Its "confirm it's you" steps go through the replaced `OSKeyStore` and macOS's authentication sheet (LocalAuthentication, not the Keychain) |
| Passkeys and Apple Passwords | Apple's AuthenticationServices sheet and iCloud Passwords add-on, run by macOS when a site or you ask | Unchanged; Lima's code never calls the Keychain for them |
| Release signing | A temporary build keychain in CI | Build tooling, not the app |

Two tests fail if a new Keychain call appears: `NoKeychainTests.swift` (native sources and extensions) and `browser/tests/no-keychain.test.mjs` (native, overlay, launcher and scripts, plus the prefs, the `OSKeyStore` replacement and gws's file keyring). `vault_container.py` checks the replacement in a packaged build: a card number seals and opens through `OSKeyStore`, its secret is in Lima's store, and client certificates are locked off.

## Keys sealed by the Secure Enclave, with Touch ID where wanted

`SealedKey` and `EnclaveSeal` (`native/Sources/LimaStorage/SealedKey.swift`) generalise the device key's seal: a 256-bit key wrapped for a Secure Enclave P-256 key (ECDH with an ephemeral key, HKDF-SHA256 with a per-purpose `info`, AES-GCM), the enclave key kept only as its `dataRepresentation` in Lima's own files. Each key has a gate, set as the enclave key's access control when it's made:

- `none` (`.privateKeyUsage`): opens without asking. The store's data key and the secrets key.
- `presence` (`.privateKeyUsage, .userPresence`): Touch ID or the Mac's password. Locked notes.
- `biometry` (`.privateKeyUsage, .biometryCurrentSet`): Touch ID only, and only with the fingers enrolled when it was made; adding or removing a finger makes it unopenable. The vault.

A gated key opens only in Lima's unlock card: the card's process evaluates Touch ID with an `LAContext` bound to the card's `LAAuthenticationView`, then performs the enclave key agreement with that same context and hands the 32-byte wrapping key back to the runtime over a private pipe. The runtime opens the box. Older files without a gate read as `none`.

Macs without a Secure Enclave keep the key itself in the record (inside the encrypted store or a 0600 file, as above), with the gate noted, and Lima's card checks it's you before the key is used. There, the gate is a check Lima makes, not a seal the hardware enforces. `SealedKeyTests.swift` covers both kinds of Mac (the Secure Enclave tests run where one exists).

## Lima's unlock card

Touch ID used to come from macOS's own sheet. Now App Lock, Censor Mode, PIN settings, locked notes and the vault ask in Lima's card: a rounded card with vibrancy, Lima's mark, a title ("Unlock Lima", "Show what's hidden", "Confirm it's you", "Unlock Vault", "Open Locked Note"), the Touch ID glyph from `LAAuthenticationView` (LocalAuthenticationEmbeddedUI) and "Use PIN" / "Use Mac Password" / "Cancel" in the same card. It is centred over the Lima window that asked (the browser sends the window's frame; `UnlockCard.cardFrame` converts Gecko's top-left screen points to AppKit's and keeps the card on that display), scales and fades in and out over 160 ms, and appears without motion under Reduce Motion.

- **Where it runs.** Gecko can't load AppKit, so the runtime (`security.auth.present`, `UnlockCardPresenter`) starts Lima's helper app (`lima-helper.app … unlock-card`), sends the request on stdin and reads one JSON outcome. One card at a time. The helper comes forward while the card shows, so Touch ID and the password field have the sensor and the keyboard, and gives activation back to the browser that asked as it closes; "Use PIN" lands in the page's PIN dots.
- **The Mac's password** is typed into the card and checked with Open Directory (`ODRecord.verifyPassword`): no Keychain, no sheet. Five wrong tries close the field. The one exception: a `presence` key (a locked note) opens with the password only through macOS's own sheet, because only LocalAuthentication's own UI can satisfy the Secure Enclave's user-presence check with a password. Touch ID for it stays in the card.
- **The runtime's word, not the browser's.** The runtime runs the card, so when it says it's you the runtime unlocks itself (purpose `unlock`) and hands the browser a one-time `grant` (two minutes, that purpose only; `OwnerChecks.swift`). Turning Censor Mode off, removing the PIN or turning "Require a PIN to open Lima" on with Touch ID takes that grant. A bare `deviceOwner: true` from the browser counts only right after the card answered `unavailable` for that purpose (macOS's sheet stood in, once) or in a test profile with no stand-in. Each unlocked session also has a `resume` token, kept by the browser in memory and by the runtime as a SHA-256 in the store: a runtime that restarts while you're using Lima starts locked and takes the token to carry on, with no new prompt. Locking, or the last window closing, deletes it.
- **Fallback.** A build without the helper (or a runtime that isn't running) falls back to macOS's sheet, so Touch ID or the Mac's password always unlocks.
- **The behaviour** (modes, buttons, lockout, password tries, PIN, cancel, timeout) is `UnlockCardMachine`, tested in `UnlockCardTests.swift` with the wording, geometry, Reduce Motion and the pipe format. Test profiles (`LIMA_KEY_FILE`) never show a real card: the text of `<data>/unlock-card-standin` answers for it, and the request is written beside it; `app_lock.py`, `censor_locked.py` and `vault_container.py` drive the full browser → runtime path that way.
- **Needs a person:** real Touch ID in the card, the password field, focus returning to Lima, and the look in light and dark on screen. `lima-host unlock-card-preview <out.png> [dark] [password]` draws the card's layout into an image without showing it or asking for Touch ID (no vibrancy off screen).

## The vault

A vault is a container (a Zen folder paired with a contextual identity, `LimaContainers`) whose sign-ins are sealed while it's locked and open only with Touch ID (`LimaVault.sys.mjs`, `Vault.swift`). One per profile: ⌘K → New Vault.

**Key.** A random 256-bit vault key, sealed by `EnclaveSeal` with the `biometry` gate where the Mac has Touch ID, `presence` where it has a Secure Enclave but no Touch ID, and kept in the encrypted store (`settings/vault.key`). The runtime holds the opened key in memory only while the vault is unlocked; locking, the last window closing and the runtime stopping forget it.

**Locking** (after `lima.vault.lockMinutes` minutes away, 15 by default; on sleep; when Lima quits; ⌘K Lock Vault or the folder's menu; a tab in a call keeps it open until the call ends, except at quit):

1. The browser reads the container's cookies from Gecko (`Services.cookies.getCookiesWithOriginAttributes`), every field including partition keys.
2. The runtime seals them with the vault key (AES-256-GCM, associated data `lima-vault-bundle-v1`) into `vault/bundle.sealed` (0600), and forgets the key. If sealing fails, nothing is wiped and the vault stays unlocked, so sign-ins are never lost.
3. The browser wipes everything Gecko keeps for the container (`Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId })`: cookies, localStorage, IndexedDB, Cache API, service workers, the HTTP cache and HTTP sign-ins), unloads its tabs and moves you off a vault tab.
4. While locked, an `http-on-modify-request` guard cancels every request from the container, its tabs' titles blur in the sidebar, and selecting one shows a lock card with Unlock with Touch ID.

**Unlocking:** the card (Touch ID only for a `biometry` key; Cancel keeps it locked), then the runtime returns the sealed cookies, the browser adds them back to the container and its open tabs reload. While unlocked, every cookie change is sealed again within two seconds.

**Crashes and quits:** quitting seals and wipes before the profile closes (session cookies are dropped, as on any quit). Lima always starts with the vault locked and wipes any of its data a crash left in the profile, before the session restores; at most the last two seconds of cookie changes are lost.

**What is protected at rest while locked:** the container's cookies (sealed, Touch ID only), and the absence of any other site data for it on disk. `vault_container.py` checks `cookies.sqlite` and `storage/default` hold nothing of the vault's after a quit, and that no request leaves while locked.

**What isn't:**

- **Site storage isn't kept.** Gecko can't export localStorage, IndexedDB or caches safely while it runs, so locking wipes them instead of sealing them. Sites that keep a sign-in only there ask again after a lock.
- **While unlocked**, the container's data is in the profile like any other container's, unencrypted beyond FileVault.
- **Tab addresses and titles** stay in Zen's session file, as for every tab, and in History. Locked tabs' titles are only hidden in the sidebar.
- **Fingers changed:** a `biometry` key can't be opened after you add or remove a finger; Lima offers Reset Vault (a new key; sign in again). There is no password way in to a Touch ID vault, by design.
- **Macs without a Secure Enclave:** the vault key is in the encrypted store and the card's check is Lima's, not the hardware's.
