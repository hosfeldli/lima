# Lima privacy

Lima is a Mac browser that keeps your browsing, notes and bookmarks on your Mac. It has no accounts, no generative AI and no telemetry. The full policy is at [lima.liamhosfeld.com/legal/privacy](https://lima.liamhosfeld.com/legal/privacy) (source: [`site/legal/privacy.md`](../site/legal/privacy.md)). Update both together when a feature changes what leaves the Mac.

## What stays on your Mac
- **Notebook.** Notes, canvases, revisions and attachments are kept in an encrypted store whose key is sealed to your Mac's Secure Enclave. Lima backs the store up once a day and keeps a week of encrypted backups (`snapshots/`). Settings → Data & Backup restores one at the next start, or exports notes as Markdown.
- **Browsing Rewind.** Pages you close or clear, with their folder and a small thumbnail, for 30 days to start (7, 90 or 365 if you choose; 10,000 pages), and sessions you save by name until you forget them (5,000 pages). No thumbnails of sign-in, account, payment, bank, mail, messaging, health or tax pages, of addresses carrying a token or code, or of sites you exclude; thumbnails can be turned off. Private windows are never recorded.
- **Snoozed tabs.** Each snoozed tab's address, title and history, in `lima-snoozed.json` in the browser profile, until it comes back. Private windows can't snooze.
- **Clipboard history**, only when turned on: 7 days and 500 items by default. Password managers, excluded apps, concealed items and text that looks like a secret are skipped.
- **Bookmarks, history, tabs and site permissions** live in the browser profile, as in Firefox. Each note has a bookmark there with its title and folder; the note body stays in the encrypted store. Bookmark import reads another browser's files on your Mac only when you ask.
- **Problem reports** (Settings → About → Diagnostics and support) are written to `~/Library/Logs/Lima/Reports/` with email addresses, tokens, URL queries and the home path removed, then opened as an email draft. Nothing is sent unless you send it.
- **Update rollout.** Each install keeps a random number in `Updates/rollout-slot` to take staged releases at its own time. It never leaves the Mac.
- **Page cleanup** (hiding search engines' AI answers and sponsored results, and YouTube Shorts) runs entirely in the browser.
- **Google Mail and Calendar** (off until turned on in Settings → Integrations). Lima reads the unread count, the newest unread messages (sender, subject, a line of preview) and the next two days of meetings from the Gmail and Calendar tabs already open, in the page's own process (`ui/google-readers.sys.mjs`). Optionally you sign in to Google (`LimaGoogleAccount.sys.mjs`, OAuth with PKCE and a loopback redirect, using a client you create; none ships in the source): Lima then calls the Gmail API (`gmail.metadata`: INBOX label, unread message ids, From/Subject/Date headers) and the Calendar API (`calendar.events.readonly`: the primary calendar's events to the end of tomorrow) at most every two minutes while a Lima window is open, and Google becomes a recipient of those requests. Tokens are kept in the Keychain (`google.tokens.*`, browser-only; apps connected over MCP can't reach them); Sign Out revokes them. The latest reading stays in memory only, for the Mail Essential's count, meeting reminders and Today. Turning it off forgets it.
- **Calendar app**, only after the user turns it on and macOS grants access: today's and tomorrow's events, read through EventKit each time they're shown (`calendar.events`), never changed or stored.
- **Screenshots** (screen captures and Capture Full Page) sit in the runtime's in-memory tray (`CaptureService`, last 20) until saved; nothing is written to disk unless the user saves a PNG or a note. Redactions and other marks are flattened into the exported PNG.
- **Apple Shortcuts** run through Lima's helper app with the `shortcuts` origin, which the runtime accepts only from a helper signed like itself and limits to `shortcuts.run` (open an address or folder, new note, search notes, save page, Cleanup, Clear All, run an automation). Refused while Lima is locked.
- **MCP guards**: per-app rate limits and idempotency-key replays live in memory (`MCPGuards`) and end with the runtime. Older outbound connections' circuit-breaker state is in memory too.
- **Today** settings (shown each day, the place for its weather, rounded to about a kilometre) are browser preferences in the profile.
- **PIN to open Lima**, only when turned on: a salted PBKDF2-SHA256 hash of the PIN and a count of wrong tries, in the encrypted store. Touch ID and the Mac password are checked by macOS (LocalAuthentication); Lima never sees them. Apps connected over MCP are refused while Lima is locked.
- **Censor Mode** changes only what's drawn: pages' text nodes get scrambled copies (restored exactly when it ends), and form fields and editable text are blurred. Values, the clipboard and page data are untouched, and nothing is stored or sent.
- **Cleanup's grouping by meaning** passes the titles and addresses of the tabs being tidied to macOS's on-device language model (NaturalLanguage) in Lima's runtime, only when you run Cleanup in a normal window. Nothing is stored or sent; the runtime keeps the results in memory until it quits. Off under Settings → Organization → Advanced.
- **Scan Text on Screen** reads only the area you drag over, with macOS's text recognition on your Mac. The picture stays in memory (the last 20 scans) until Lima quits; the text goes nowhere unless you copy or save it. It needs Screen Recording, which Lima asks for only when you scan.
- **Paste as plain text (⇧⌘V)** reads the clipboard only when you press it, cleans it in the browser and pastes it into the field you're in. A page never reads the clipboard through Lima on its own.
- **Global shortcuts** (⌘Space, ⌃⌘V, ⇧⌘2) are registered by Lima's background helper while Lima is open. To say whether Spotlight already uses ⌘Space, Lima reads macOS's keyboard shortcut settings on your Mac.

## What leaves your Mac
- **Websites** you visit, as in any browser. Link previews and note images are fetched once, without cookies. A live value in a note is fetched only when you press refresh, after Lima asks.
- **Your search engine** receives your searches and, while suggestions are on, what you type into Lima's search field, outside private windows. Google is the default for new installs; Lima never changes your choice.
- **Open-Meteo** receives the forecast request for the place set for Today, rounded to about a kilometre (`api.open-meteo.com`), when Today is shown and at most every 30 minutes, and a city name while one is searched for in Settings (`geocoding-api.open-meteo.com`). No cookies, nothing else. No place set, no request. Using "Use My Location" asks macOS once through the browser's location service.
- **The European Central Bank** serves its public daily exchange-rate file when a search looks like money, at most twice a day, without cookies, while suggestions are on and never in private windows.
- **Update checks** fetch a signed feed and the update from Lima's update storage. They send no identifiers.
- **Apps you connect over MCP** get what you allowed when you signed off for them, once per app: tabs and pages, notes and canvases, bookmarks, history, clipboard text and utilities, until you turn the app off or revoke one capability. Passwords, cookies, private windows, shell commands, Lima settings and updates are hard denials. Closing more than five tabs previews first. Every call is logged for 30 days with Undo where possible. Connecting apps is off until Settings → Integrations → "Let apps connect to Lima". Connect writes one `lima` entry to the app's own MCP settings file, after a backup next to it.
- **MCP servers added in earlier versions** receive what you fill in when you run their tools. Their tokens are kept in the Keychain. Lima no longer adds new ones.
- **Mozilla's add-ons site** serves Apple's iCloud Passwords add-on once, on builds that can use Apple's Passwords helper.
- **Firefox's safety services** (such as Safe Browsing) work as in Firefox. Firefox telemetry is turned off.

## Camera and microphone
Only sites you allow can use them, after macOS asks too. Lima doesn't record or store audio or video.

While the music player is on screen, it reads how loud the playing tab is, a few times a second, so its notes keep time. Only loudness numbers are read, on your Mac; nothing is recorded, kept or sent. For Spotify and Music it uses the track's tempo when the app shares one.

## Removed in Lima 6
Built-in AI chats and agents, Companion memory, activity recording and weekly reports, Messages and dictation are gone. Stored AI conversations stay on the Mac and can be exported as Markdown in Data & Backup. Recorded activity is offered once as a Markdown export on upgrade, then deleted.

## No usage statistics
Lima doesn't collect usage statistics, analytics or telemetry. Lima 5.0.10 removed the anonymous daily feature counts that earlier versions could send, and deletes any counts left on your Mac.
