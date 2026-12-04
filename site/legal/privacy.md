---
title: Privacy Policy
summary: What Lima keeps on your Mac, what reaches which service and when, and your choices.
---
Liam Hosfeld publishes Lima, a Mac browser. We never see your browsing, notes or bookmarks: Lima keeps them on your Mac and has no accounts. We collect no usage statistics, analytics or telemetry. Lima has no generative AI, cloud models or agents, and doesn't record your activity; on-device learning is optional and off until you turn it on.

## What stays on your Mac
Your notes are kept in an encrypted store whose key is sealed to your Mac's Secure Enclave, so it can't be used on another computer. There is no cloud copy. Lima backs up that store once a day and keeps a week of backups on your Mac, still encrypted; most days only what changed is copied. Identical attachments are stored once, named by a keyed fingerprint that can't be worked out without your Mac's key. An export you make goes only where you save it.

The same encrypted store keeps, all on your Mac:
- **Notebook**: your notes, canvases, their earlier versions and attachments, edits that couldn't be saved (until you open the note again), and pages, selections, screenshots and page snapshots you save to the Notebook. A note you lock is also encrypted with its own key, which opens only after Touch ID or your Mac's password (checked by macOS); its text stays out of search and connected apps.
- **Web highlights**: the passages you highlight on web pages, with a little text around each, the page's address and title, and any note you write on them. Lima checks for them only on pages that have some, and never in private windows.
- **Browsing Rewind (the timeline)**: pages you closed, cleared or archived, with the folder they were in, for 30 days to start (a week, 90 days or a year if you choose; up to 10,000 entries), sessions you save by name until you forget them (up to 5,000 pages), and a small encrypted picture of pages you looked at or closed, within the space you choose (200 MB to start, oldest first). Pictures are never taken of pages that look like sign-in, account, payment, bank, mail, messaging, health or tax pages, of addresses carrying a token or code, or of sites you exclude.
- **Snoozed tabs**: the address, title and history of each tab you snooze, in your browser profile on your Mac, until it comes back. You can turn them off under Privacy & Security → Advanced, and clearing History deletes them. Private windows are never recorded.
- **Clipboard history**, only if you turn it on: what you copy, for 7 days by default. Password managers, apps you exclude, items apps mark as passwords or one-time codes, and text that looks like a key or token are never kept.
- **Automations** you create, with their last 20 runs and why any stopped, and, for apps you connect over MCP, whether AI apps are on, which apps connected (with any you blocked or limited) and their 30-day activity log.
- **Your PIN**, only if you turn on Require a PIN to open Lima: a salted, slow hash of it (never the PIN itself) and a count of wrong tries. Touch ID and your Mac's password are checked by macOS; Lima never sees them.

Your Today settings (whether it opens each day, and the city or rounded location its weather is for) live in your browser profile on your Mac.

**Censor Mode** is saved in your browser profile (on or off, and the name of the way you last unlocked it, such as "Touch ID"; never a PIN), so it stays on after a restart. **Forget on close** keeps the list of sites you chose in your browser profile; when a chosen site's last tab closes, Lima deletes that site's cookies, site data, caches and history on your Mac.

**Freeze reports.** If Lima stops responding for 10 seconds, it saves a report in your Mac's Logs folder (~/Library/Logs/Lima/Hangs): the Lima, macOS and Mac versions, how busy Lima was, and the names of the last Lima commands and internal requests, never page addresses, titles or what you typed. Optionally (off unless you turn on "Sample the main thread during freezes") it includes the names of the code Lima was running. Reports are listed in Settings → Help, kept until you delete them (the newest 10), and never uploaded; a problem report you choose to send includes the latest.

Your Reading List is a bookmarks folder in your browser profile. So that Lima can offer Continue Reading, it keeps how far you got and the title of up to 500 long pages in your profile, never for private windows, and deletes them when you clear your history. Read Aloud uses your Mac's own voices; Look Up opens the macOS Dictionary. Lima's text tools (formatting, conversions, hashes, QR codes) and calculator run on your Mac.

## Google Mail and Calendar, and Today
The Google connection is off until you turn it on in Settings → Integrations. Without signing in, Lima reads your inbox's unread count, the newest unread messages (sender, subject and a line of preview) and your next two days of meetings from the Gmail and Google Calendar tabs you already have open, on your Mac, in the page's own process, and sends nothing anywhere.

If you choose **Sign in with Google**, Lima runs Google's own command-line tool, `gws` (shipped with Lima, or downloaded once from Google's release page on GitHub and checked against a fixed checksum), on your Mac. `gws` signs you in on Google's page in a Lima tab and keeps its sign-in in its own folder on your Mac, encrypted with a key in your keychain. Lima then runs only fixed, read-only `gws` commands, which ask Google for your inbox's unread count, your newest messages' sender and subject headers and your next two days of events, at most every two minutes while Lima is open, from your Mac directly. Sign Out runs `gws auth logout`. We never receive any of it.

Under Advanced, if you choose to sign in with a Google Cloud client you create yourself, Lima asks Google for read-only access to your mail's metadata (labels and headers such as sender and subject, never message text) and your calendar's events. Google then receives Lima's requests for your unread count, your newest unread messages' headers and your next two days of events, at most every two minutes while Lima is open, from your Mac directly. Google's sign-in tokens are kept in your Mac's Keychain; Sign Out revokes them at Google and deletes them. Google handles these requests under its own privacy policy, and your use of the Gmail and Calendar APIs through your own client is subject to Google's terms. We never receive any of it.

Either way, Lima keeps the latest reading in memory only, to show the count on your Mail Essential, meeting reminders with a Join button and the Today page, and forgets it when you turn the connection off or quit Lima.

If you also turn on "Use the Calendar app", macOS asks you first; Lima then reads today's and tomorrow's events from the calendars on your Mac each time it shows them, and never changes them or keeps a copy. Lima adds an event or a reminder only when you choose Add Selection to Calendar or Remind Me About This Tab, and macOS asks you the first time.

Screenshots you take in Lima stay in memory until you copy or save one, and are gone when Lima closes. Apple Shortcuts can run Lima's actions (open an address or folder, save, find, add to or search notes, save the page, Clean Up, Clear All, run an automation) and nothing else in Lima. Locked notes are never offered to Shortcuts.

## Save to Lima, Spotlight and Handoff
- **Save to Lima** (the Share menu in Safari, Finder, Notes and other apps): what you share (a page's address and title, text, or an image, PDF or text file up to 25 MB) is encrypted to a key only Lima's runtime on your Mac holds and left in `~/Library/Application Support/Lima Browser/Shared Items`, the one folder the share extension may write. Lima turns it into a note in your Notebook's Inbox when it next runs, and deletes the encrypted file. Nothing is sent anywhere.
- **Show in Spotlight**, only for notes you choose: that note's title and text are added to your Mac's Spotlight index, which macOS keeps on your Mac, so they're searchable outside Lima like any other indexed file. They leave the index when you remove the note from Spotlight, lock it, delete it or delete your notes. Locked notes and canvases are never indexed, and nothing else of Lima's is.
- **Handoff**, off until you turn it on in Settings → Browsing → Advanced: while you're in Lima, the address and title of the web page in your front window are offered to your other Apple devices signed in to the same Apple Account, through macOS's Handoff (Apple's Continuity, under Apple's terms), so Safari there can open it. Never for private windows or Lima's own pages. Lima keeps nothing for it.

## Send To Reminders and Calendar
When you choose Send To ▸ Reminders or Calendar (or Remind Me on a tab), macOS asks you once, and Lima then adds that one reminder or event, with the title, the text you selected and the page's address, to the Reminders or Calendar app on your Mac. Lima doesn't read your other reminders for this, keeps no copy, and sends nothing anywhere; your Mac's own sync (for example iCloud) carries it as it would any reminder you make. A QR code is drawn on your Mac.

## Site permissions, blocked sites and download rules
The permissions you give sites, the sites you block and your download rules are kept in Lima's browser profile on your Mac. Temporary exceptions to a blocked site are kept in memory and end when you quit. A download rule moves a file only on your Mac. Forget This Site deletes that site's cookies and stored data from your Mac.

Today shows your notes, tabs and meetings from your Mac. Its weather comes from Open-Meteo (see below). To use your location, Lima asks macOS once, through the browser's location service, and keeps only the place rounded to about a kilometre.

Bookmarks, history, open tabs, saved site permissions and settings live in your browser profile on your Mac, as in Firefox. Each note also has a bookmark there, holding its title and folder, so your notes can be organized like bookmarks; the note itself stays in the encrypted store.

Search, Cleanup, page cleanup (hiding AI answers, ads and Shorts on search pages), text extraction and note relationships are computed on your Mac; nothing is uploaded for them. When you run Cleanup in a normal window, it can compare the titles and addresses of the tabs it tidies with your Mac's on-device language model (Apple's NaturalLanguage framework) to group them by meaning; the result stays in memory and nothing is stored or sent. You can turn this off under Settings → Organization → Advanced.
Search, Cleanup, page cleanup (hiding AI answers, ads and Shorts on search pages), text extraction and note relationships are computed on your Mac; nothing is uploaded for them. Scan Text on Screen reads only the area you choose, and Paste as Plain Text reads the clipboard only when you press ⇧⌘V; neither keeps or sends what it reads.

Problem reports stay on your Mac too. When you create one in Settings, Lima writes it to a file (recent logs with email addresses, tokens, URL queries and your home folder removed) and opens an email draft. Nothing is sent unless you send that email yourself.

## What Lima doesn't do
- **No activity recording.** Lima doesn't record which apps you use or build reports about your day.
- **No generative AI, cloud models or agents; optional on-device learning.** Lima doesn't run generative AI models, chat or agents, and doesn't send your content to any AI provider. Cleanup can use your Mac's on-device language model to group tabs. AI apps reach Lima only if you connect them (see below).
- **On-device learning (off until you turn it on).** With Settings → Privacy & Security → Learn from how I organize on, Lima keeps small models on your Mac, encrypted with your other Lima data, that learn from things you do on purpose: which folders you file tabs and notes into (from the tab's site and the words in its title and address, or the note's words), the tags you give notes, which Search results and ⌘K commands you choose for what you typed, which sites you come back to after leaving a tab, and which sites you bring back from Browsing Rewind. It stores those associations (such as "allrecipes.com → Cooking"), how strong each is, and a list of your last 300 such actions with a short description (which can include a tab or note title) so you can undo them. Nothing is sent anywhere, private windows never contribute, and apps you connect can't read it. What it learned fades over time; Settings lets you see it, forget items, undo the last action or reset it all, and turning it off stops it learning and using it. Search can also find notes by meaning with your Mac's language models; the vectors stay in memory while Search is in use and are never stored.
- **No telemetry.** No usage statistics, analytics, crash uploads or identifiers. Firefox's telemetry is turned off.

## Where data goes, and when

| Recipient | What it receives | When |
| --- | --- | --- |
| Websites | What any browser sends | When you visit them. Link previews and note images are fetched once, without cookies, when you add them. A live value in a note asks the site you named for its data, without cookies, only when you press refresh (Lima asks you first for each site). Automations visit the pages you put in them when they run |
| Your search engine (Google by default for new installs) | What you search for, and, if search suggestions are on, what you type into Lima's search field | When you search, and as you type while suggestions are on. Suggestions are never requested in private windows; turn them off in Settings |
| Open-Meteo (api.open-meteo.com) | A request for the forecast at the place you chose, rounded to about a kilometre, with no cookies or anything else about you; and, when you search for a city in Settings, the name you type (geocoding-api.open-meteo.com) | Only if you set a place for Today's weather: when Today is shown, at most every 30 minutes, and while you search for a city. Remove the place in Settings → Integrations → Today and nothing is sent |
| Google, through the Gmail and Calendar pages you open | Nothing from Lima. The pages talk to Google as they would in any browser | Lima only reads what those open pages show, on your Mac, while the Google connection is on |
| Google's Gmail and Calendar APIs, only if you sign in to Google in Settings (through `gws`, or your own client) | Your sign-in and read-only requests for your inbox's unread count, your newest unread messages' headers and your next two days of events | At most every two minutes while Lima is open and the connection is on; Sign Out ends it |
| GitHub (Google's `gws` release page), only if your copy of Lima doesn't include `gws` | An ordinary download request with no identifiers | Once, when you first sign in with Google |
| European Central Bank (ecb.europa.eu) | A plain request for its public daily exchange-rate file, without cookies or anything about you | Only when what you type in search looks like money (for example "40 EUR in USD"), at most twice a day, while search suggestions are on, and never in private windows |
| Lima's update storage (Google Cloud Storage) | Ordinary download requests with no identifiers: the signed update feed, and the parts of an update your copy of Lima doesn't already have | Regular update checks. When a release is staged over a day, your Mac's random place in that day never leaves it |
| Apps you connect over MCP (for example Claude, Codex, OpenCode or Cursor) | Your open tabs and the pages in them, notes, canvases and research boards, bookmarks, history and Browsing Rewind, clipboard text and utilities, unless you limited that app, blocked it or turned AI apps off. Apps can also create and edit notes, canvases and research boards; they can't control the browser | Only after you turn on "Let AI apps use Lima" in Settings → Integrations and accept what it shows, then whenever a connected app asks, including while Lima is in the background (never while Lima is locked). The app then handles that data under its own terms |
| MCP servers you added in earlier versions (outbound connections) | What you send when you run one of their tools: the form you fill in. If you choose Sign In for one, its sign-in service gets the sign-in request (with a one-time PKCE challenge) and Lima gets tokens back | Only when you run the tool or sign in. Tokens for these servers are kept in your Keychain and refreshed only when a tool runs; Sign Out forgets them. Lima no longer adds new servers |
| Mozilla's add-ons site, then Apple Passwords | A download request for Apple's iCloud Passwords add-on. Once installed, the add-on fills and saves passwords and passkeys through the Passwords helper on your Mac (iCloud Keychain), under Apple's terms | Once, on the first start on a Mac whose build can use the Passwords helper. Turn it off in Settings and it stays off |
| Your other Apple devices, through Handoff | The address and title of the web page in your front Lima window | Only if you turn on Handoff, while you're using Lima, and never for private windows |
| Firefox safety services | Standard browser safety checks such as Safe Browsing | As in Firefox |

Shared note links carry the note itself after the "#" of a lima.liamhosfeld.com/n link, with small copies of its images when they fit. Browsers don't send that part to our server, so nothing is uploaded; anyone with the link can read the note. Sharing a note through the Mac's Share menu (AirDrop, Messages, Mail, Notes) hands a PDF of it to the app you choose; Lima sends nothing itself. A locked note can't be shared until you remove its lock.

## Apps you connect over MCP
Connecting AI apps is off until you turn on "Let AI apps use Lima" in Settings → Integrations. Turning it on shows one sheet with what any connected app can do and what none can ever do; after that, any app you connect uses Lima without asking again. Connected apps only read and create: they can read your tabs, pages, notes, bookmarks, history and Browsing Rewind, and create or edit notes, canvases and research boards. They can never control the browser (open, close, move, switch or reload tabs, organize folders, run Cleanup, Clear All or automations, or change settings), and never reach files on your Mac. Every request from a connected app passes one check on your Mac: some things are never available to any app (passwords, cookies, private windows, shell commands, Lima's settings and updates), and apps wait while Lima is locked. Under Advanced you can limit what an app may read and create, with a preset such as Read only. Lima logs each call for 30 days, grouped by day with filters and with Undo for note and canvas changes, and pauses an app whose calls keep failing. You can disconnect or block any app from its row, and turning the switch off ends every app's session at once. If you allowed apps in Lima 6.1.0, the switch starts on.

When you choose Install for an app, Lima adds one entry to that app's own MCP settings file on your Mac (for example `~/.codex/config.toml`), after saving a backup next to it, and Disconnect takes it out again. Nothing is sent anywhere.

## Importing bookmarks
When you ask Lima to import from Safari, Chrome, Arc, Brave, Edge, Firefox or Zen, it reads that browser's bookmark files on your Mac and adds them to Lima. Nothing is uploaded, and Lima reads those files only when you start an import. macOS may ask you to allow access to Safari's files.

## Camera, microphone and screen
Lima uses your camera, microphone and screen only for websites you allow, and macOS asks you first as well. Lima doesn't record or keep audio or video. A tab using them shows an indicator, and you can change a site's access at any time.

While the sidebar's music player is on screen, Lima reads how loud the tab that's playing is, a few times a second, so the player's notes keep time with the song. Only loudness numbers are read, on your Mac. Nothing is recorded, kept or sent anywhere.

## Features removed in Lima 6
Earlier versions of Lima included AI chats and agents and could record activity for weekly reports. Lima 6 removes them:
- **Stored AI conversations** stay on your Mac, unchanged, until you delete Lima's data. Settings → Data & Backup can export them as Markdown.
- **Recorded activity** and weekly reports are offered once as a Markdown export when you upgrade, then deleted from your Mac. Lima doesn't record activity again.
- Messages and dictation were removed along with agents, so Lima no longer contacts Apple Speech for them. Gmail and Calendar returned in Lima 6.1 in a new form that reads your open tabs and never contacts Google itself (see above).

## What we never do
We don't sell or share personal data, show ads, build profiles of individuals, or use your content to train models.

## Your choices and rights
You can turn off search suggestions (Settings → Browsing), the Google connection, the Calendar app, Today and its weather (Settings → Integrations), Rewind thumbnails (in Browsing Rewind), clipboard history and app connections in Settings, block or limit any connected app, revoke any site permission, delete one kind of data at a time in Settings → Data & Backup → Delete data (notes, Browsing Rewind, clipboard history, automation history, the connected apps' log, caches or recent commands), and delete everything Lima keeps by deleting its data on your Mac (see the Data Retention and Deletion Policy). Depending on where you live (for example under the GDPR or the CCPA), you may have rights to access, correct or delete personal data or to object to processing. Because we hold no personal data about you, there is usually nothing on our side to act on; contact lima.issues@gmail.com with any request.

## Children
Lima isn't directed to children under 13, or under 16 in the EEA and UK.

## Security
Local data is encrypted at rest, and updates are signature-checked before they install. Report security issues under the Vulnerability Disclosure Policy.

## Changes to this policy
We announce material changes in the release notes and on this website before they take effect.
- **December 4, 2026 (Lima 6.1.1).** AI apps you connect over MCP are allowed by one switch, "Let AI apps use Lima", after one sheet that lists what any app can and can never do, instead of a sign-off per app. They still only read and create, never while Lima is locked, and you can disconnect, block or limit each one. If you had allowed an app before, the switch starts on.
- **December 4, 2026 (Lima 6.1).** Sign in with Google now runs Google's `gws` tool on your Mac (your own OAuth client moves under Advanced). Added Censor Mode that stays on after a restart, Forget on close for sites you choose, and freeze reports kept on your Mac. Sites you allow can use your location through macOS's Location Services.
- **December 4, 2026.** Note share links can carry small copies of a note's images; notes can be shared as a PDF through the Mac's Share menu; Today can show what on-device learning learned, from this Mac only.
- **December 3, 2026 (Lima 6.1).** Added Save to Lima from other apps' Share menus (encrypted on your Mac until Lima opens it into a note), Show in Spotlight for notes you choose (their title and text go into your Mac's Spotlight index), optional Handoff of the page you're on to your other Apple devices, and Shortcuts actions that find and add to notes.
- **December 4, 2026 (Lima 6.1).** Added optional on-device learning (off until you turn it on): what it learns from, what it stores, and that it stays on your Mac. Search can find notes by meaning, on your Mac.
- **December 4, 2026 (Lima 6.1).** Daily backups copy only what changed since the day before, and identical attachments are stored once. Nothing leaves your Mac.
- **December 3, 2026 (Lima 6.1).** Added Send To Reminders and Calendar (each only when you choose it, after macOS asks), site permissions, blocked sites and download rules kept on your Mac, deleting one kind of data at a time, and backup verification. Private windows leave nothing in History, Browsing Rewind, recent commands or clipboard history.
- **December 3, 2026 (Lima 6.1).** Added web highlights, earlier versions of notes, locked notes, screenshots and page snapshots in notes, and the note icon for pages your notes mention. All of them stay on your Mac in the encrypted store; finding the notes that mention a page happens on your Mac.
- **December 4, 2026 (Lima 6.1).** Apps you connect over MCP can only read your data and create or edit notes, canvases and research boards; they can no longer open, close or move tabs, organize folders, apply Cleanup, add bookmarks or reopen closed tabs. Older connections to remote MCP servers can sign in with OAuth, and their tokens are kept in your Keychain.
- **December 3, 2026 (Lima 6.1).** Apps you connect over MCP are allowed once, when you sign off for them, instead of asking for each kind of access. Connect edits the app's own settings file on your Mac, with a backup. Lima no longer adds new connections to other MCP servers.
- **December 3, 2026 (Lima 6.1).** Lima adds Calendar events and Reminders only when you ask, keeps screenshots in memory until you save one, and lets Apple Shortcuts run only its Shortcuts actions.
- **December 3, 2026 (Lima 6.1).** Explained that the music player reads how loud a playing tab is, on your Mac, so its notes keep time, and keeps nothing.
- **December 3, 2026 (Lima 6.1).** Optional sign-in to Google with your own Google client: Google then receives read-only requests for your mail's headers and your calendar's events while Lima is open, and the sign-in is kept in your Keychain. Added the Google Mail and Calendar connection (off until you turn it on; it reads your open Gmail and Calendar tabs on your Mac and contacts no one), the Calendar app (only after macOS asks you), and Today, whose weather comes from Open-Meteo for a place you choose, rounded to about a kilometre.
- **December 3, 2026 (Lima 6.1).** Added the optional PIN that opens Lima, which is kept only as a salted hash in the encrypted store, and Censor Mode, which changes only what's drawn on your screen and keeps and sends nothing.
- **December 3, 2026 (Lima 6.1).** Cleanup can group tabs by meaning with your Mac's on-device language model, which reads only the titles and addresses of the tabs it tidies, on your Mac.
- **December 3, 2026 (Lima 6.0.1).** The key that encrypts your notes and timeline is now sealed to your Mac's Secure Enclave instead of kept in the Keychain. It still never leaves your Mac.
- **December 2, 2026 (Lima 6).** Removed AI providers, Companion memory, Google, Messages, dictation and location from the list of recipients, because Lima no longer has those features. Added apps and servers you connect over MCP, exchange rates from the European Central Bank, bookmark import, camera and microphone, and what happens to stored AI conversations and activity.
- **November 26, 2026 (Lima 5.0.10).** Removed anonymous usage statistics entirely.

## Contact
Liam Hosfeld · lima.issues@gmail.com
