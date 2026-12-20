# Lima's sync relay

Sync between Macs (the Notebook, every record kind in `sync.md`, shared containers and their sign-ins, and tabs in use with Take Over) goes through one small server Lima runs, `services/sync-relay`, instead of iCloud Drive. The relay stores and forwards sealed bytes. It can't read any of them, and it can't tell whose they are.

Liam's decisions (Dec 18): Lima's own small VM, not iCloud Drive and not Cloud Run (too costly for a connection that stays open); only Macs signed in to the same iCloud account pair; the server is blind to the traffic.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| `relay.py` | `services/sync-relay/` | Python's standard library (`http.server`, `sqlite3`), as report-intake. Groups, per-Mac logs, live states, mailboxes, server-sent events, rate limits, size caps, retention |
| `test_relay.py` | same | `python3 -m unittest services/sync-relay/test_relay.py`: auth, cursors, compaction, caps, rate limits, expiry, push, HTTP and SSE end to end |
| `Caddyfile`, `lima-sync-relay.service`, `Dockerfile`, `deploy.sh` | same | TLS (Let's Encrypt) in front; a hardened systemd unit (DynamicUser, ProtectSystem=strict, no capabilities); a container alternative; the deploy script for one e2-micro VM. **Not run**: Liam deploys by hand |
| `SyncRelay.swift` | runtime | Credentials from the code, the `RelayTransport` protocol, the HTTPS client, `MemoryRelay` (tests), the iCloud account check, the push connection, live state and messages |
| `CloudKitAccount.swift` | runtime (helper only) | CloudKit's user record ID in `iCloud.dev.lima.browser` |
| `NotebookSync.swift`, `RecordSync.swift` | runtime | Unchanged records, sealing and merging; their logs now live on the relay |

## Keys, ids and what the relay sees

The pairing code (26 Crockford base32 characters, 128 random bits) never leaves the Macs. From it, on separate HKDF-SHA256 branches (salt `Lima Relay v1`):

| Info | Size | Use |
|---|---|---|
| `group` | 16 bytes, hex | The group's id on the relay |
| `auth` | 32 bytes | The bearer token. The relay keeps only SHA-256 of it |
| `channel:<name>` | 8 bytes, hex | Opaque ids for `notebook`, `records`, `tabs` |
| `device:<uuid>` | 10 bytes, hex | A Mac's handle on the relay |
| `pairing` | 32 bytes | Seals the pairing record and keys the account hashes |
| `live` | 32 bytes | Seals open tabs and Take Over messages |

The records keep their own keys, as before: `NotebookSync.key` (salt `Lima Notebook Sync v1`) and `RecordSync.key` (salt `Lima Sync v1`). Every record is a ChaChaPoly box, length-prefixed, made on the Mac.

The relay therefore sees: a random-looking group id, random-looking channel ids and Mac handles, sealed blobs, their sizes and times, when a Mac holds a push connection, and the address of whoever connects (used only in memory for rate limits as a salted hash; never logged or stored). It never sees the code, any key, an Apple ID or account hash, a note, an address, a title, a cookie, a container name or a Mac's name.

## Protocol (v1)

All under `https://sync.lima.liamhosfeld.com/v1/g/<group>`, with `Authorization: Bearer <base64url token>`. A wrong token and a missing group both answer 404.

| Request | What |
|---|---|
| `PUT /pairing` | Makes the group with its sealed pairing record (201), or confirms the same one (200); another record is 409. At most 20 new groups per address per hour |
| `GET /pairing` | The sealed pairing record |
| `POST /s/<channel>/<mac>?generation=G` | Appends a batch of framed records to that Mac's log. A new generation replaces the log (compaction) |
| `GET /s/<channel>?after=mac:gen:next,…` | Every Mac's batches after the reader's cursors (from the start when the generation changed), up to 24 MB, `more` to read on |
| `PUT /state/<channel>/<mac>?ttl=N` | One small sealed blob per Mac (open tabs). Empty deletes. Fades 90 s after the Mac's push connection closes |
| `GET /state/<channel>` | Every Mac's live blob |
| `POST /m/<mac>` · `GET /m/<mac>` · `DELETE /m/<mac>/<id>` | A Mac's mailbox (Take Over): send, read, acknowledge |
| `GET /devices` | Handles with logs or live state, and which are connected |
| `DELETE /d/<mac>` | A Mac leaves: its logs, state and mail go; the last one takes the group with it |
| `GET /events?d=<mac>` | Server-sent events: `{k: stream|state|mail|away|left, c: channel, d: mac}` for changes made by other Macs; a comment every 25 s; the connection ends after an hour and the Mac reconnects |

Limits (environment, see `relay.py`): 16 MB a request (Lima sends 8 MB batches), 256 MB per group, 512 KB per state, 4 MB per message and 200 per mailbox, 600 requests per group and 900 per address a minute, 16 push connections per group and 2,000 in all.

Retention: a state expires with its TTL (at most a day) or 90 s after its Mac disconnects; mail after 7 days; a Mac's logs after 180 days unused; a group after 120 days unused. Logs stay small because each Mac compacts its own past 4 MB.

## Pairing and the iCloud account

1. **Turn On Sync** makes a code, asks the account check for this Mac's identity, and stores the pairing record `{check, accounts: {ck: HMAC(pairingKey, "ck\0" + hash)}, made}` sealed with the pairing key (`PUT /pairing`).
2. **Join** with the code: a group that doesn't answer is a wrong code. The record must open with the code and hold this Mac's account hash, or Join says "That Mac is signed in to another iCloud account".
3. The account check: `lima-helper.app/Contents/MacOS/lima-host icloud-account` runs `CKContainer(identifier: "iCloud.dev.lima.browser").userRecordID()` and prints only `SHA-256("lima-icloud-account-v1\0" + recordName)`. The record ID is the same on every Mac signed in to one Apple Account (for one container) and says nothing outside it. The helper answers only this installation's lima-host (`CodeTrust.parentIsLimaHost`), and checks it holds the entitlement first, since CloudKit stops a process that lacks it. Signed out: "Sign in to iCloud". A build without the entitlement: pairing is refused with why.
4. Test profiles (`LIMA_KEY_FILE` set) may name the account with `LIMA_ICLOUD_ACCOUNT`; nothing else can.

**Needs Liam's Apple Developer account** (none of this can be done from the repo):

- Add the **iCloud** capability with **CloudKit** to the helper's App ID `dev.lima.browser.helper` and create the container **`iCloud.dev.lima.browser`** (assign it to that App ID).
- Regenerate the helper's **Developer ID provisioning profile** (`browser/signing/LimaHelper.provisionprofile`) so it includes `com.apple.developer.icloud-container-identifiers` = `iCloud.dev.lima.browser` and `com.apple.developer.icloud-services` = `CloudKit`. `lima_codesign.py` then signs the helper with those, plus `com.apple.developer.icloud-container-environment = Production`, and only when the profile allows them (`test_an_icloud_profile_lets_the_helper_check_the_account_for_sync`).
- In the CloudKit console, deploy the container's schema to Production once (the default `Users` record type is enough; Lima writes no records).

Until then every Mac's account check says "unavailable" and **no Mac can pair or move to the relay**: don't release this before the profile is in place.

## Moving from iCloud Drive (Lima 6.4 and earlier)

A Mac that kept a code paired through the iCloud Drive folder (`key.check` there opens with it) moves on its own the first time sync is used (at most once a minute until it can):

1. It joins the relay group the code names; if there's none, it makes it (the code still proves the pairing through `key.check`). The iCloud account check applies.
2. Its first records publish is the whole table under a new generation; the Notebook sends every note's state once (`needsSnapshot`, `LimaNotebookSync.snapshot`). So a Mac that joins later gets everything from any one Mac.
3. Pulls still read the iCloud Drive logs of Macs that haven't moved yet (their handle isn't on the relay), with the old cursors. A Mac that moved is read only on the relay.
4. Once no other Mac's log is waiting in iCloud Drive, a Mac removes its own old logs, and the last one removes `key.check` and the folder.

Macs still on Lima 6.4 stop receiving changes from Macs that moved until they update; nothing is lost, since both keep their full state.

## Push, and when things run

While a Lima window is open and the Macs are paired, the runtime holds one `GET /events` connection (`SyncRelay.connect`), reconnecting after 2 s, doubling to a minute. An event becomes `sync.remote { what: records | notebook | tabs | message }` for the browser: records pull 0.6 s later, the Notebook 0.8 s later, open tabs and Take Over at once. Nothing runs while Lima is closed, and nothing polls.

## Threat model

| Who | Can | Can't |
|---|---|---|
| **The relay's operator, or someone who takes over the VM** | See group ids, handles, sizes, times, when Macs connect, and connecting addresses as they arrive. Delete or withhold data (the Macs keep full copies; sync stalls, nothing is lost). Replay or reorder old batches (records merge by last-writer-wins with times inside the seal, Yjs ignores updates it has, Take Over messages older than 10 minutes are dropped) | Read or forge anything: every record, state and message is sealed with keys derived from the code. Learn the code or the account (the relay keeps SHA-256 of a token derived on its own HKDF branch). Link a group to a person |
| **A network attacker** | See that a Mac talks to the relay, and traffic sizes and timing | Read or change traffic (TLS, then the seal inside) |
| **Someone with the code but another iCloud account** | Make requests to the group with the token | Join through Lima: the account check refuses. *A modified client could skip the check*: the account rule is a policy gate on top of the code, not a cryptographic one. The code is the secret; Settings shows it only on paired Macs |
| **Someone with the code and the same iCloud account** | Everything a paired Mac can (that's what pairing is) | — |
| **Another app on the Mac** | Ask the helper for the account hash? No: the helper answers only Lima's own lima-host | Read the code: it's in the encrypted store, sealed to the Secure Enclave key, never the Keychain |
| **Abuse of the relay** | Make groups and fill them | More than 20 groups an hour per address, 256 MB per group, 16 MB a request, 600 requests a minute per group; idle groups go after 120 days |

**Sign-ins (item 35)** are the most sensitive thing Lima moves: anyone who can pair a Mac gets them. So they're off by default, need their own confirmed switch, travel only for containers you chose (never the main Space, the vault or private windows), and stay sealed end to end like everything else. Turning sharing off on one Mac deletes nothing on the others (publishing is scoped to channels the Mac still shares).

**Tabs in use (item 36)** tell your other Macs which pages are open and which is in front, sealed. The setting "Show tabs in use on your other Macs" turns it off on a Mac, which then sends an empty list.

## Checks

```
python3 -m unittest services/sync-relay/test_relay.py
swift test --package-path native --filter "SyncRelay|RecordSync|NotebookSync|tabsOpenOnAnotherMac|theHTTPSClient"   # incl. the real relay.py over HTTP and SSE
node --test browser/tests/sync-kinds.test.mjs browser/tests/tab-elsewhere.test.mjs
python3 browser/tests/sync_everything.py build/Lima.app    # two profiles through a local relay.py
```

**Needs a person:** two physical Macs on one Apple Account with the iCloud-enabled helper profile (the real CloudKit check), a third Mac on another account being refused, and a deployed relay with its domain.
