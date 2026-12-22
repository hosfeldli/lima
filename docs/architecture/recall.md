# Remember what you read (Recall)

Settings → Privacy & Security → **Remember what you read**. Five switches, each off until you turn it on. Lima has no activity recording unless you turn one of these on; while all five are off the `LimaRecall` actor isn't even registered, so nothing listens to pages.

| Switch | Pref | Item | What it keeps | Where |
|---|---|---|---|---|
| Remember pages I read | `lima.recall.read` | J1 | The readable text of pages you actually read, up to 12 passages with a meaning vector each, the times you read it | Runtime, sealed (`recallPages`) |
| Read text in pictures | `lima.recall.images` | J5 | The text macOS reads in a read page's larger pictures | Runtime, sealed (with the page) |
| Show what changed since my last visit | `lima.recall.changes` | J3 | A fingerprint per paragraph (an 8-hex hash and the first 80 characters) on sites you choose (`lima.recall.changeSites`) or every site (`lima.recall.changesEverywhere`) | Runtime, sealed (`recallPrints`) |
| Search inside open tabs | `lima.recall.tabsText` | J4 | Loaded tabs' visible text | Browser memory only |
| Keep a past for each tab | `lima.recall.tabPast` | J2 | Up to 24 snapshots per tab: a 240×150 picture, 2,000 characters of text, scroll and form contents (gzipped) | Browser memory; a closed tab's last 8 snapshots sealed in the runtime (`recallPasts`) while Browsing Rewind keeps closed pages |

Pages read and fingerprints are kept for 30, 90 (to start) or 365 days (`lima.recall.retentionDays`), at most 3,000 pages. Clearing History clears them for the same range or site; Forget This Page and Never Remember This Site are in ⌘K; Settings forgets a site or everything.

## Never

`ui/recall.sys.mjs` (`pageFeatures`) decides, for every page and again for every message the page sends:

- private windows (and the runtime is never told anything from one);
- the vault, throwaway containers, and containers you exclude (`lima.recall.excludedContainers`);
- sites you exclude (`lima.recall.excludedSites`; the runtime refuses them again and forgets what it had);
- sign-in, account, checkout, banking, mail and health pages (Browsing Rewind's list in `ui/rewind-privacy.sys.mjs`, plus banks, insurers and health sites by name and hosts whose labels say bank, health, clinic, patient, login and the like). Only Search inside open tabs still sees their text, in memory, as their title already is;
- a page with a password field (the actor checks before sending text or pictures; form contents never include one).

## When a page counts as read

On screen 20 seconds (`lima.recall.readSeconds`, tests lower it), or 10 seconds with at least a screen of scrolling. Time in a background tab or a hidden window doesn't count. Then, at an idle moment, the actor runs Reader mode's parser (`ReaderMode.parseDocument`, which parses in a worker) and sends the article's text with paragraph breaks; without an article, the page's visible text. The runtime splits it into passages of about 600 characters at paragraph or sentence ends and makes a vector for each with `SentenceEncoder.embed` (the Mac's NaturalLanguage word and sentence embeddings, as hybrid search uses for notes), quantized to int8. `read_memory.py` measures the page's own frame gaps while a 90-paragraph article is read and indexed: the worst stays under 100 ms (19 ms measured).

## Search

Lima Search asks `recall.search` on every query (except in private windows) and shows hits among history, with "You read this 3 weeks ago" and a snippet. A date phrase ("from last month", "yesterday", `parseTimeFilter`) becomes `since`/`until`; filler words ("that article about") are dropped. Words rank by BM25 over title (5×), text and pictures' text in an in-memory FTS5 index built when Search first asks and let go after two minutes unused; meaning ranks each page by its best passage (cosine ≥ 0.2 and within 0.12 of the best page found by meaning). The two lists merge by reciprocal rank fusion with word matches first; meaning-only hits say "by meaning". Choosing one opens the page scrolled to the passage, washed in lime for a moment.

Search inside open tabs ranks lines that have every word you typed (`searchTabsText`); choosing one switches to the tab, selects the line and scrolls to it.

## Text in pictures

Up to six pictures per read page, at least 300×120 and shown at 160×80 or more, are drawn (as the actor, so pictures from other origins can be read) and sent as JPEG at most 1,600 pixels on a side. The runtime queues up to 48 and reads them with `VNRecognizeTextRequest` one at a time, at least three seconds apart and at most 60 an hour, only while the Mac is on mains power, out of Low Power Mode, thermally calm and has had no input for 20 seconds (`RecallGate`; `LIMA_RECALL_GATE=open` for test profiles). The queue lives in memory: quitting Lima drops what wasn't read. Nothing runs while the queue is empty.

Pictures are read in the isolated file helper (`lima-host isolate image.ocr`, the `vision` sandbox), like Scan Text. Since macOS 27, Vision compiles its text models on first use into `~/Library/Caches/<bundle identifier>/com.apple.e5rt.e5bundlecache`, which takes about a minute on an M1, and it fails with `nilError` when it can't read them. That folder is readable by every Vision job. When a Vision job fails before the cache was filled for this macOS (`~/Library/Caches/Lima/vision/warmed` records which version), the runtime runs `vision.warm` once (`VisionCache`) and tries again. It is the only job allowed to write the folder, and it reads a picture it draws itself, never a file. Metal also needs the metadata, not the contents, of the folders on the way to `/private/var/folders/…/C/`.

## What changed since your last visit

On a watched site, after the page settles, the actor fingerprints its innermost blocks (`p`, `li`, headings, `blockquote`, `td`…, outside `nav`, `header`, `footer` and `aside`; 40 characters or more) and sends the fingerprint; the browser hands back the last visit's and keeps the new one. Paragraphs whose hash is new get `data-lima-changed` (a 2 px lime underline) and a bar at the bottom left says how many, with Show (scrolls to each) and Dismiss. A first visit, or a page where more than 60% changed (another article at the same address), shows nothing.

## A tab's past

Snapshots are taken when a page settles, after a scroll of a screen and a half (once scrolling stops), and when you open the scrubber; leaving a page updates its newest snapshot with where you were. Each records the session-history entry (`nsISHEntry.ID`), the scroll (`SessionStoreUtils.collectScrollPosition`) and the form (`SessionStoreUtils.collectFormData`). Choosing one: the same entry gets its scroll and form back at once (`restoreScrollPosition`, `restoreFormData`); another entry is reached with `gotoIndex` (or by loading its address if it's gone) and restored once it loads. The scrubber opens from the tab's context menu, ⌘K ("Scrub Through This Tab's Past") and holding Back for 0.4 s while the switch is on (a right-click on Back still shows Firefox's list). No pictures on battery.

## LimaReadIndex.textFor (for other features)

```js
const { LimaReadIndex } = ChromeUtils.importESModule("resource://lima/LimaReadIndex.sys.mjs");
const page = await LimaReadIndex.textFor(tabOrUrl);
// → { url, title, text, at, source } or null
```

- A tab: its live text from Search inside open tabs (`source: "live"`, kept for unloaded tabs too, until the tab closes), else the loaded page's text read now through the actor (`"page"`, while any switch is on), else what Remember pages I read kept for its address (`"remembered"`).
- An address: what Remember pages I read kept (`"remembered"`), or null.
- Always null for a private window's tab, the vault, an excluded container or an excluded site. Text is tidied (one blank line between paragraphs); live text is at most 200,000 characters, remembered text 32,000.

`LimaReadIndex.searchRows(win, query)` gives Lima Search's rows for open tabs, and `LimaReadIndex.highlight(tab, passage)` scrolls a tab to a passage (after it loads, if it hasn't).

## Bridge

Browser only (`recall.*` refuses every other caller; Lima pages reach it only through Settings' `recall` browser request). See `protocols/ipc/bridge-v1.md`.

## Last-seen tab pictures

Not a recall switch: `LimaTabPreview` keeps one 240 × 150 WebP of each tab as
you leave it (TabSelect's previous tab), reusing Rewind's picture of the same
page when Rewind took one in the last minute, so a preview exists for every
tab you've looked at even with Rewind's pictures off. In memory only, in one
`PictureCache` (`ui/tab-preview.sys.mjs`) for all windows: at most 400
pictures and 8 MB, least recently seen dropped first; a tab's picture goes on
TabClose, on `browser:purge-session-history` (and per site), and at quit. It
skips what Rewind and `LimaReadIndex` skip: private windows, the vault,
excluded and throwaway containers, excluded sites and sensitive pages
(`featuresFor` and `sensitiveURL`). An unloaded tab's browser is never
touched to answer.

Other features read it with `LimaTabPreview.pictureFor(tab)` (synchronous; a
data URL or null, only for the address the tab shows now) or, for an unloaded
tab with a fallback to Rewind's store, `await cachedPicture(win, tab)`.
