# Lima's sync relay

Sync between Macs (the Notebook, every record kind in `sync.md`, linked containers and their sign-ins, and tabs in use with Take Over) goes through one small server Lima runs, `services/sync-relay`, instead of iCloud Drive. The relay stores and forwards sealed bytes. It can't read any of them, and it can't tell whose they are.

Lima for iPhone is one more device on the same group, by the same code: it keeps a `notebook` and a `records` log of its own (the Notebook and the Cookbook only) and a `timers` state, and listens only while it's in the foreground (`phone.md`). The relay can't tell it from a Mac.

Liam's decisions (Dec 18): Lima's own small VM, not iCloud Drive and not Cloud Run (too costly for a connection that stays open); any Mac with the code pairs (Dec 20: the iCloud account check was dropped); the server is blind to the traffic.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| `relay.py` | `services/sync-relay/` | Python's standard library (`http.server`, `sqlite3`), as report-intake. Groups, per-Mac logs, live states, mailboxes, server-sent events, rate limits, size caps, retention |
| `test_relay.py` | same | `python3 -m unittest services/sync-relay/test_relay.py`: auth, cursors, compaction, caps, rate limits, expiry, push, HTTP and SSE end to end |
| `Caddyfile`, `lima-sync-relay.service`, `Dockerfile`, `deploy.sh` | same | TLS (Let's Encrypt) in front; a hardened systemd unit (DynamicUser, ProtectSystem=strict, no capabilities); a container alternative; the deploy script for one e2-micro VM. **Not run**: Liam deploys by hand |
| `LimaRelay` (`Relay.swift`, `RelaySync.swift`) | shared by the Macs' runtime and Lima for iPhone | Credentials from the code, the pairing record, the transports, live sealing; the logs' keys, frames, record formats and merge, appending and reading logs |
| `SyncRelay.swift` | runtime | Credentials from the code, the `RelayTransport` protocol, the HTTPS client, `MemoryRelay` (tests), the push connection, live state and messages |
| `NotebookSync.swift`, `RecordSync.swift` | runtime | Unchanged records, sealing and merging; their logs now live on the relay |

## Keys, ids and what the relay sees

The pairing code (26 Crockford base32 characters, 128 random bits) never leaves the Macs. From it, on separate HKDF-SHA256 branches (salt `Lima Relay v1`):

| Info | Size | Use |
|---|---|---|
| `group` | 16 bytes, hex | The group's id on the relay |
| `auth` | 32 bytes | The bearer token. The relay keeps only SHA-256 of it |
| `channel:<name>` | 8 bytes, hex | Opaque ids for `notebook`, `records`, `tabs`, `view`, `timers` |
| `device:<uuid>` | 10 bytes, hex | A Mac's handle on the relay |
| `pairing` | 32 bytes | Seals the pairing record and keys the account hashes |
| `live` | 32 bytes | Seals open tabs, live views, Cookbook timers and Take Over messages |

The records keep their own keys, as before: `NotebookSync.key` (salt `Lima Notebook Sync v1`) and `RecordSync.key` (salt `Lima Sync v1`). Every record is a ChaChaPoly box, length-prefixed, made on the Mac.

The relay therefore sees: a random-looking group id, random-looking channel ids and Mac handles, sealed blobs, their sizes and times, when a Mac holds a push connection, and the address of whoever connects (used only in memory for rate limits as a salted hash; never logged or stored). It never sees the code, any key, an Apple ID or account hash, a note, an address, a title, a cookie, a container name or a Mac's name.

## Protocol (v1)

All under `https://sync.lima.liamhosfeld.com/v1/g/<group>`, with `Authorization: Bearer <base64url token>`. A wrong token and a missing group both answer 404.

| Request | What |
|---|---|
| `PUT /pairing` | Makes the group with its sealed pairing record (201), or confirms the same one (200); another record is 409. At most 20 new groups per address per hour |
| `GET /pairing` | The sealed pairing record |
| `POST /s/<channel>/<mac>?generation=G` | Appends a batch of framed records to that Mac's log. A new generation replaces the log (compaction). The iPhone app writes its container's tree to `records` under a handle of its own (`handle(<device>.tabs)`) |
| `GET /s/<channel>?after=mac:gen:next,…` | Every Mac's batches after the reader's cursors (from the start when the generation changed), up to 24 MB, `more` to read on |
| `PUT /state/<channel>/<mac>?ttl=N` | One small sealed blob per Mac (`tabs`: open tabs; `view`: the live view of the page it holds while another Mac follows it; `timers`: the Cookbook timers and Cook along runs it knows, while Cookbook sync is on, from a Mac or the iPhone app; the iPhone app puts `tabs` and `view` too, its `tabs` marked `phone: true`). Empty deletes. One put for an hour or less (`view`) fades 90 s after the Mac's push connection closes; the others last their TTL, so a closed laptop's open pages can still be opened from the phone |
| `GET /state/<channel>` | Every Mac's live blob |
| `POST /m/<mac>` · `GET /m/<mac>` · `DELETE /m/<mac>/<id>` | A Mac's mailbox (Take Over): send, read, acknowledge |
| `GET /devices` | Handles with logs or live state, and which are connected |
| `DELETE /d/<mac>` | A Mac leaves: its logs, state and mail go; the last one takes the group with it |
| `GET /events?d=<mac>` | Server-sent events: `{k: stream|state|mail|away|left, c: channel, d: mac}` for changes made by other Macs; a comment every 25 s; the connection ends after an hour and the Mac reconnects |

Limits (environment, see `relay.py`): 16 MB a request (Lima sends 8 MB batches), 256 MB per group, 512 KB per state, 4 MB per message and 200 per mailbox, 600 requests per group and 900 per address a minute, 16 push connections per group and 2,000 in all.

Retention: a state expires with its TTL (at most a day; Macs put `tabs` for a day), one put for an hour or less also 90 s after its Mac disconnects (`STATE_LASTING`); mail after 7 days; a Mac's logs after 180 days unused; a group after 120 days unused. Logs stay small because each Mac compacts its own past 4 MB.

## Pairing

1. **Turn On Sync** makes a code and stores the pairing record `{check, made}` sealed with the pairing key (`PUT /pairing`).
2. **Join** with the code: a group that doesn't answer is a wrong code, and so is a record that doesn't open with the code.

The code is the only thing pairing checks. Liam's decision (Dec 20): no iCloud account check, so the helper needs no iCloud capability and no Apple Account is involved. The unreleased 6.5 drafts that checked CloudKit's user record ID never shipped.

## Moving from iCloud Drive (Lima 6.4 and earlier)

A Mac that kept a code paired through the iCloud Drive folder (`key.check` there opens with it) moves on its own the first time sync is used (at most once a minute until it can):

1. It joins the relay group the code names; if there's none, it makes it (the code still proves the pairing through `key.check`).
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
| **Someone with the code** | Everything a paired Mac can (that's what pairing is). The code is the secret (128 random bits); Settings and the Sync window show it only on paired Macs | — |
| **Another app on the Mac** | — | Read the code: it's in the encrypted store, sealed to the Secure Enclave key, never the Keychain |
| **Abuse of the relay** | Make groups and fill them | More than 20 groups an hour per address, 256 MB per group, 16 MB a request, 600 requests a minute per group; idle groups go after 120 days |

**Sign-ins and saved passwords** are the most sensitive things Lima moves: any Mac with the code, whoever's it is, gets them and is signed in as you, and a password works outside Lima too. So each is off by default on each Mac, needs its own switch, a plain word on who gets them and Touch ID or the Mac's password (checked by the runtime, not the browser); travels only for containers you linked (never the main Space, the vault, private windows or what Lima forgets on close); and stays sealed end to end like everything else, with nothing new on the relay. Turning a switch off, unlinking or Turn Off removes this Mac's copies from the relay and deletes nothing in anyone's containers. It can't take back what another Mac already has: if a Mac is lost or the code gets out, sign out on the sites (which ends the session itself), change the passwords, and turn sync off everywhere and on again for a new code. What Lima can't promise: a site may refuse a moved session or ask you to sign in again, and Lima doesn't work around that. Passkeys, certificates, one-time codes and cards never travel. Each Mac's copy of the records is sealed with its secrets key (`shared-signins`, `secrets.md`): like Lima's other secrets it isn't behind Firefox's Primary Password.

**Tabs in use (item 36)** tell your other Macs which pages are open and which is in front, sealed. The setting "Show tabs in use on your other Macs" turns it off on a Mac, which then sends an empty list. A Mac also publishes when a Lima window stops being the active one, so `active` turns false with a fresh `at` the moment you leave Lima there; a paired iPhone's Continue from your Mac counts its ten minutes from then (`phone.md`).

## Tabs in use: view only, followed live, and Take Over

The rules are in `ui/tab-elsewhere.sys.mjs` (node-tested), the browser side in `LimaTabHandoff.sys.mjs`, the page side in `actors/LimaViewOnlyChild.sys.mjs`, the look in `view-only.css`.

- **Who holds a page.** A Mac claims a page (address without its fragment) while it's the tab in front of its front window, and says since when (`since`) and, if it took the page over, when (`took`). Of two claims, the later Take Over wins, else the earlier `since`. So opening a page another Mac is using never takes it; only Take Over does. A Mac that handed a page off stops claiming it until it comes to front there again. Lima 6.5.9 and earlier don't send `since`; their last use counts instead.
- **View only.** A tab here that another Mac holds shows the small lock in the sidebar and, loaded, is view only: the page stays sharp and readable in a thin frame, with a bar across the top: "In use on Studio · Following it live. Click or type to take over" with **Take Over**. While Studio does something, a lime light runs around the frame, the bar's three dots beat and a word says what ("Typing", "Scrolling"), and Studio's pointer (with its name) and the field it's in are drawn over the page; at rest nothing moves, and nothing travels under Reduce Motion. When a click or Return there changed the page from its server, this copy loads again, at most every 5 s and never a page a form's answer made. It follows Studio live: Studio's scroll position and changed fields arrive on the `view` state channel at most every 300 ms (never passwords, card details or one-time codes; docs/architecture/sync.md). You can read and scroll it (wheel, trackpad, arrow, page and space keys) and use the browser's shortcuts; clicks, typing, Enter, forms, pasting and drops are kept out at the page's root, before the page's own listeners, and focus leaves its fields. The first click or typing key takes the page over, and the rest of that click or key never reaches the page. Nothing in the page changes, and it keeps running. Never in a private window, never a tab in a call here, and nothing listens to pages while no page is view only (the actor is registered only then).
- **Take Over** (the first click in the page, or the bar's button). The bar shows "Taking over from Studio…" with a lime line (Lima acting; it breathes in place under Reduce Motion), the other Mac flushes the page's state (what you just typed included) and sends it, and the bar and edge fade out as the page comes back live where that Mac left off; a page that was following it stays as it is (no reload) and takes the last moment's view. That Mac's copy turns view only at once: "Taken over by Air · Following it live. Click or type to take it back" with **Take Back**, and follows this Mac. A refusal ("Studio kept it · It's in a call there.") or no answer within 8 s ("Studio didn't answer · It may be asleep or offline") stays in the bar with **Try Again**. The 20-second sidebar notice is gone; a sidebar notice is left only where there's no bar (a tab taken over from ⌘K, a background tab handed off).

### Speed (Dec 23)

Measured with two packaged Limas on one Mac through `relay.py`, behind a proxy adding 40 ms each way (an 80 ms round trip to the relay), and directly (about 1 ms):

| | Before | After |
|---|---|---|
| A brings a page to front → B marks it, 80 ms RTT | 1,830–1,880 ms | 310–380 ms |
| the same, local relay | 1,520–1,720 ms | 165–215 ms (the test reads every 150 ms) |
| Take Over, request → page state applied, 80 ms RTT | 523–527 ms | 349–358 ms |
| the same, local relay | 28–66 ms | 24–71 ms (the local relay hides round trips; click to live page about 160 ms with the fade) |

Where the time went and what changed: a new page in front waited for the 1.5 s debounce meant for tabs opening and titles loading; it now goes after 60 ms (other changes still wait 1.5 s, and an unchanged list is never sent). `sync.tabs.others` asked the relay for the devices and then the states, one after the other; it now asks both at once. `sync.message.inbox` acknowledged each message before answering, so both Macs paid a round trip per message before acting; it now answers first and acknowledges in the background (ids already delivered are skipped meanwhile). B marks a page from what it already knows the moment you select it, without waiting for a publish. Nothing polls: one timer runs only while a page is marked, for when that Mac's word goes stale. The rest is the relay's: a publish, a push and a read each way. Putting the sealed state or message in the push event would save one more round trip each, but needs a relay change and a deploy.

## Checks

```
python3 -m unittest services/sync-relay/test_relay.py
swift test --package-path native --filter "SyncRelay|RecordSync|NotebookSync|tabsOpenOnAnotherMac|theHTTPSClient"   # incl. the real relay.py over HTTP and SSE
node --test browser/tests/sync-kinds.test.mjs browser/tests/tab-elsewhere.test.mjs
python3 browser/tests/sync_everything.py build/Lima.app    # two profiles through a local relay.py
python3 browser/tests/sync_live.py build/Lima.app --tabs   # tabs in use: view only, followed live, first-click Take Over and Take Back, refusal, no answer, timings
```

**Needs a person:** two physical Macs pairing through the deployed relay (sync.lima.liamhosfeld.com, deployed Dec 20).
