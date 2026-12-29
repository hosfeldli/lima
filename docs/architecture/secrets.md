# Secrets: Lima's own store, and one silent keychain item per key

Decided 2026-12-08 (round 7): Lima doesn't use the macOS Keychain at runtime. Keychain prompts after updates, Keychain items left behind on uninstall, and a second store to reason about are all gone. Every secret Lima keeps lives in files in its data folder (`~/Library/Application Support/Lima Browser/Runtime`).

One exception, decided 2026-12-10 (finding L-2 of the Dec 9 security review): the two keys that open those files, the store's data key and the secrets key, live in the **Data Protection keychain** under Lima's own access group, where only Lima's signed helper can read them and nothing ever prompts. See "Keys bound to Lima's signature" below. Builds that can't (development, tests, a release without the helper's profile) keep them in their sealed files as before, and Diagnostics says which.

## What's kept where

| File | Holds | Key |
|---|---|---|
| `device-key` | Where the data key for the encrypted store (notes, timeline, clipboard history, settings, the vault key, `oskeystore/*` via `secrets`) is: a note naming its keychain item (`MovedKey`), or, in builds without the item, the key sealed by the Secure Enclave (`DeviceKeyProvider`, since 6.0.1) | Lima's Data Protection keychain item (`BoundKeyProvider`, since 6.4) |
| `secrets` | Sign-ins and credentials: Google tokens (`google.tokens`), MCP bearer tokens (`mcp.connection/<id>`), MCP OAuth tokens (`mcp.oauth/<id>`), `gws`'s files (`gws/<file name>`) and Firefox's `OSKeyStore` secret (`oskeystore/<label>`) | Its own key, kept as `device-key`'s is |
| `secrets-key` | Where the secrets key is, as `device-key` | Lima's Data Protection keychain item, or the Secure Enclave |

`shared-signins` sits beside them, only once you turn on **Share sign-ins** or **Share saved passwords** (`sync.md`): the linked containers' cookies and logins as sync knows them, each row sealed with the secrets key under an HMAC name. It's outside Lima's backups and Time Machine too, and goes when the switches do.

`SecretStore` (`native/Sources/LimaStorage/SecretStore.swift`) keeps one JSON map of name → bytes, sealed with AES-256-GCM (associated data `lima-secrets-v1`) and written atomically as a 0600 file in a 0700 folder (`PrivateFile`). The runtime reads it once and keeps it in memory while it runs.

The secrets have their own key, separate from the data key, on purpose: a recovery key you export for your notes (Settings → Data & Backup) never opens your sign-ins. Sign-ins are easy to get again and shouldn't travel.

Neither `secrets` nor `secrets-key` is in Lima's backups (Snapshots copy only `store/`), and both are marked excluded from Time Machine (`isExcludedFromBackup`). A restored copy couldn't be opened on another Mac anyway.

## Keys bound to Lima's signature (since 6.4)

**Why.** A Secure Enclave key made without access control (`SecureEnclave.P256.KeyAgreement.PrivateKey()`, the `none` gate) is bound to the Mac, not to the app. Its `dataRepresentation` is a handle any process on the Mac can hand back to the Secure Enclave, so any program running as you could read `device-key`, load the handle, do the key agreement and open the store. The Secure Enclave kept the key off other Macs and out of disk copies, but never protected it from other software running as you. (Locked notes and the vault are different: their keys need Touch ID or your password, `.userPresence` / `.biometryCurrentSet`.)

**What.** In a release signed with the helper's provisioning profile, each key is a generic-password item in the Data Protection keychain (`kSecUseDataProtectionKeychain`), service `dev.lima.keys`, access group `<Team ID>.dev.lima.keys` (`575W282638.dev.lima.keys`), `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, never synchronised, queried with an `LAContext` whose `interactionNotAllowed` is set. That keychain has no prompts and no password: macOS gives an item only to code whose signature carries its access group, and only a provisioning profile from Lima's team can grant that. Another app running as you gets `errSecItemNotFound` or `errSecMissingEntitlement`, never a prompt it could trick you into approving. Items are only added and read, never updated or deleted, so a key in use can't be replaced. `DataProtectionKeychain.swift` is the only file with these calls; `NoKeychainTests.swift` and `no-keychain.test.mjs` fail on any other keychain call, and check that this file's queries stay silent.

**Who reads it.** A keychain entitlement needs a provisioning profile, and only a bundle can embed one, so the runtime (`Contents/MacOS/lima-host`, a bare executable) can't hold it. Lima's helper app can: the runtime runs `lima-helper.app/Contents/MacOS/lima-host key-store` (`HelperKeyVault`), sends one JSON request on stdin (`read` or `add`, an account) and reads one line back. The helper answers only when its parent is this installation's lima-host signed with the same certificate (`CodeTrust.parentIsLimaHost`), so another app can't start the helper to read the key; anything else gets "unavailable". A launch runs the helper once or twice (the data key, then the secrets key); `BoundKeyProvider` keeps each key in memory after that. Without a profile in the helper the runtime doesn't start it at all.

**The move** (`BoundKeyProvider`, once, the first time a build that can use the item opens a key):

1. Open the sealed file as before (`DeviceKeyProvider`, including its own one-time move out of the login Keychain).
2. Add the key to the keychain under a new account, `<file name>/<UUID>`. A new account each time means a move cut short, or an item left by a deleted data folder, never stands in for this key.
3. Read it back and compare.
4. Only then replace the file, in one journaled atomic write (`PrivateFile`), with a note: `{"v":2,"keychain":"<account>","check":"<SHA-256 of the key>"}`. No key material stays in it.

A crash before step 4 leaves the sealed file, and the next launch moves it again (the unused item is harmless, 32 bytes). Any failure in steps 2 and 3 leaves the sealed file in use and says why in Diagnostics. With the note in place, a missing item or one whose check doesn't match stops the runtime ("the key is kept in Lima's keychain item, and …") instead of making a new key that would orphan the store.

**Fallback.** `errSecMissingEntitlement` (-34018), no `keychain-access-groups` entitlement, no helper or no profile all mean "unavailable": the key stays exactly where today's code keeps it (the sealed file, `DeviceKeyProvider`), nothing prompts, nothing fails. That's every `make browser` / `make run` build (ad-hoc signing skips the profile), `swift test`, test profiles (`LIMA_KEY_FILE`, which never reach the helper), and a release built before the profile exists. Settings → About Lima → Diagnostics shows **Where Lima's keys are kept**: "In Lima's own keychain item…" (ok) or "Sealed by this Mac's Secure Enclave in Lima's data folder, because <reason>. Other apps running as you could open it." (warn).

**Older versions and development builds on moved data.** An earlier Lima, or a development build sharing the real data folder (`make run` uses `~/Library/Application Support/Lima Browser/Runtime` unless `LIMA_DATA_DIR` is set), reads the note as a sealed key with nothing in it and stops with "stored key has the wrong length" (or, for this version, "can't read the keychain item that holds it"). Nothing is overwritten: the signed release opens it again. Use `LIMA_DATA_DIR` and `LIMA_KEY_FILE` for development runs on a Mac where a signed release has moved its keys.

**Backups.** Snapshots copy only `store/`, encrypted with the data key; restoring one on the same Mac opens with the same keychain item. A store taken to another Mac still needs the recovery key export (Settings → Data & Backup), which `storage.exportRecoveryKey` makes from the same `BoundKeyProvider`. Time Machine copies of `device-key` now hold only the note.

**What it doesn't fix.** The data key itself didn't change in the move, so an older copy of the sealed `device-key` (a Time Machine backup from before the move, say) can still be opened by software running as you on this Mac, through the Secure Enclave as before. Rotating the data key would mean re-encrypting the store; it isn't done. And anything that can run Lima's own runtime (lima-host) and talk to its socket gets what the bridge grants that caller, as before: the bridge's own checks (`CodeTrust`, MCP access) govern that, not the key.

**Hardening of the fallback.** The sealed files are already 0600 in a 0700 folder (`PrivateFile`, `RuntimePaths.tightenPermissions` every launch), which keeps out other accounts but not software running as you. A Secure Enclave key with `.userPresence` would keep them out but would ask for Touch ID at every launch, which Lima's no-prompt rule rules out, so the fallback stays as it was. It's a development-build path; releases with the profile don't use it.

## How the key is sealed (the fallback)

`DeviceKeyProvider` makes a P-256 key-agreement key inside the Secure Enclave (`SecureEnclave.P256.KeyAgreement.PrivateKey`, no access-control flags, so opening never asks anything) and keeps only its `dataRepresentation`, an opaque handle that only this Mac's Secure Enclave can use. The 256-bit key is sealed to it with ECIES: an ephemeral P-256 key, ECDH with the enclave key's public key, HKDF-SHA256 (`lima-device-key-v1`), AES-GCM. The file holds the handle, the ephemeral public key and the box. Nothing here is a Keychain item; CryptoKit's Secure Enclave keys aren't stored in the Keychain.

A copy of the files is useless on another Mac: only this Mac's Secure Enclave can unwrap the key. It is **not** protected from software running as you on this Mac, which can ask the Secure Enclave to unwrap it exactly as Lima does; that's why releases keep the keys in the keychain item above.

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
| Lima's own secrets (store key, Google, MCP, gws) | Moved out in round 7 | The secrets stay in `SecretStore`. Since 6.4 the store key and the secrets key are in the silent Data Protection keychain (`DataProtectionKeychain.swift`, through the helper; L-2), with `DeviceKeyProvider`'s sealed files as the fallback. The only other Keychain calls are the one-time move (`KeychainMigration.swift`, and `KeychainKeyProvider`'s read-and-delete in `KeyProvider.swift`) |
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

- `none` (`.privateKeyUsage`): opens without asking. The store's data key and the secrets key in builds that can't use the keychain item (above). Any process running as you can open a `none` key.
- `presence` (`.privateKeyUsage, .userPresence`): Touch ID or the Mac's password. Locked notes.
- `biometry` (`.privateKeyUsage, .biometryCurrentSet`): Touch ID only, and only with the fingers enrolled when it was made; adding or removing a finger makes it unopenable. The vault.

A gated key opens only in Lima's unlock card: the card's process evaluates Touch ID with an `LAContext` bound to the card's `LAAuthenticationView`, then performs the enclave key agreement with that same context and hands the 32-byte wrapping key back to the runtime over a private pipe. The runtime opens the box. Older files without a gate read as `none`.

Macs without a Secure Enclave keep the key itself in the record (inside the encrypted store or a 0600 file, as above), with the gate noted, and Lima's card checks it's you before the key is used. There, the gate is a check Lima makes, not a seal the hardware enforces. `SealedKeyTests.swift` covers both kinds of Mac (the Secure Enclave tests run where one exists).

## Lima's unlock card

Touch ID used to come from macOS's own sheet. Now the Lock (App Lock and Censor Mode merged), PIN settings, locked notes and the vault ask in Lima's card: a rounded card with vibrancy, Lima's mark, a title ("Unlock Lima", "Show what's hidden", "Confirm it's you", "Unlock Vault", "Open Locked Note"), the Touch ID glyph from `LAAuthenticationView` (LocalAuthenticationEmbeddedUI) and "Use PIN" / "Use Mac Password" / "Cancel" in the same card. It is centred over the Lima window that asked (the browser sends the window's frame; `UnlockCard.cardFrame` converts Gecko's top-left screen points to AppKit's and keeps the card on that display), scales and fades in and out over 160 ms, and appears without motion under Reduce Motion.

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
