| Your PIN, as a salted hash (only if you set one) | Until you turn it off | Settings → Privacy & Security → Lock Lima |
---
title: Privacy
summary: What Lima keeps, where it goes, and the switches that control it.
---
Lima keeps your browsing, notes and bookmarks on your Mac. It has no accounts, no generative AI, cloud models or agents and no telemetry (it sends nothing unless you send a report yourself), and it doesn't record your activity unless you turn on [Remember what you read](#remember-what-you-read). On-device learning is optional and off until you turn it on. The full details are in the [Privacy Policy](/legal/privacy).

## What Lima keeps on your Mac
| What | For how long | Where to change it |
| --- | --- | --- |
| Notes and their history | Until you delete them | The Notebook |
| Browsing Rewind, with thumbnails | 30 days | **Thumbnails** and **Clear** in Browsing Rewind |
| Clipboard history (off until you turn it on; open it with ⌃⌘V) | 7 days by default | Settings → Privacy & Security → Clipboard history |
| What connected apps did | 30 days | Settings → Integrations → Activity |
| Automations and their last 20 runs | Until you delete them | Automations (type it in Lima Search) |
| What your Gmail and Calendar tabs showed (off until you turn it on) | In memory, until you turn it off or quit | Settings → Integrations → Google Mail & Calendar |
| Daily backups of your notes | One week | Settings → Data & Backup |
| Still copies of unloaded tabs' pages (off until you turn it on; never private windows or sensitive pages) | Until the tab closes; at most 80 | Settings → Browsing → Instant Restore for Unloaded Tabs |
| Pages you read, the text in their pictures, and paragraph fingerprints (each off until you turn it on) | 30, 90 or 365 days | Settings → Privacy & Security → Remember what you read |
| A tab's snapshots (off until you turn it on) | With the tab, or with Browsing Rewind's closed pages | Settings → Privacy & Security → Remember what you read |

## On-device learning

Settings → **Privacy & Security** → **Learn from how I organize** lets Lima learn, on your Mac only, from things you do on purpose: the folders you file tabs and notes into, the tags you give notes, the results and commands you choose in Lima Search, the tabs you come back to, the pages you bring back from Browsing Rewind, whether you keep Mini Lima pages from each app, and where you read each site's links (Glance, Mini Lima or a full tab). It then files similar tabs when you click the broom, ranks what you choose higher, suggests a folder or tag for a note, lets tabs you often return to stay loaded a little longer, opens Mini Lima pages Kept from apps you usually keep them from, and asks "Glance?" or "Mini Lima?" in the address field on a site you usually read there. It only ever asks: nothing moves until you choose it, and **Not for This Site** stops it asking. It's off until you turn it on.

- It's not generative AI: it keeps small tables like "allrecipes.com → Cooking", and nothing leaves your Mac.
- **Folder Rules always win**, and it never closes, deletes or archives anything.
- When it files a tab where you didn't want it, move the tab, or Undo the Cleanup: that teaches it too.
- Private windows never teach it.
- **What Lima has learned** lists it in words, each with **Forget**; **Undo** takes back the last thing it learned; **Reset…** deletes it all. Turning it off stops it learning and using what it learned.
- What it learned fades unless you keep doing it: half of it goes in three weeks to six months, depending on the kind.
- [What you teach Lima Search](/help/command-palette#teach-search-what-you-meant) on purpose (a result you put first, or one you said Not This to) is listed with it, under **What you taught Search**. It's your instruction, so it works whether or not learning is on and doesn't fade; **Forget** or **Reset…** removes it.

Notes, the timeline and clipboard history are encrypted with a key that never leaves your Mac. Sign-ins (Google, and servers you signed in to) are in a separate secrets file with a key of its own. Lima keeps those two keys in your Mac's data protection keychain under Lima's own signature: only Lima can read them, they never sync, and nothing ever asks you to allow it or type a password. That's the only thing Lima keeps in a keychain. Development builds of Lima, which aren't signed for it, seal the keys to your Mac's Secure Enclave in Lima's data folder instead (Settings → About Lima → Diagnostics and support → Diagnostics shows which, under **Where Lima's keys are kept**). What earlier versions kept in your Keychain moved into Lima's own files the first time a newer version opened, and was then removed from the Keychain.

## Remember what you read

Settings → **Privacy & Security** → **Remember what you read** has five switches. Each is off until you turn it on, and each stays on your Mac, encrypted.

- **Remember pages I read**: pages you spend time on (20 seconds on screen, or 10 with a scroll) are kept as text, so Lima Search finds them again by what they said, like “that article about Postgres vacuum from last month”. Words find them, and so does meaning: a search for “obsolete records in SQL databases” finds the article about VACUUM. Choose the result and the page opens at that passage. Keep them for 30 days, 90 days or a year.
- **Read text in pictures**: your Mac reads the text in larger pictures on pages you read, only while it's plugged in and you're away from it for a moment, and that text becomes searchable too, pointing back to the page.
- **Show what changed since my last visit**: on the sites you choose (or every site you come back to), paragraphs that changed since your last visit get a soft lime underline, with a small bar at the bottom left to show each one or dismiss them. Lima keeps a short fingerprint of each paragraph, not the page. In Lima Search, **Show What Changed on This Site** adds or removes a site.
- **Search inside open tabs**: Lima Search finds words inside your open tabs, not just their titles, and choosing one jumps to the tab and the line. This is kept in memory only and never saved.
- **Keep a past for each tab**: each tab keeps up to 24 snapshots as you browse, with a small picture, where you'd scrolled and what you'd typed into forms. Hold **Back**, right-click the tab and choose **Scrub Through This Tab's Past…**, or search for it, then drag the slider and choose **Go Back to This**: the tab goes back to that page with its scroll and form as they were. Snapshots go with the tab; when you close it, its last eight stay with Browsing Rewind's closed pages.

Never remembered: private windows, the vault, containers you exclude, sites you list under **Never remember**, sign-in, banking, mail and health pages, and any page with a password field. **What Lima remembers** lists each site with **Forget**, **Forget Everything** deletes it all, and in Lima Search **Forget This Page** and **Never Remember This Site** do what they say. Clearing History clears it too.

## What leaves your Mac
- **Websites** you visit, like any browser.
- **Your search engine** gets your searches, and what you type while **search suggestions** are on (Settings → Browsing). Never from private windows.
- **Open-Meteo** gets the place you chose for Today's weather, rounded to about a kilometre, when Today shows it (see [Today, Gmail and Calendar](/help/today-and-google)). No place, no request.
- **Google** gets nothing from Lima. With the Google connection on, Lima only reads what your open Gmail and Calendar tabs already show.
- **The European Central Bank** is asked for its public exchange rates only when you type something that looks like money.
- **Update checks** download Lima's signed updates, including new ad-blocking lists, without sending anything that identifies you.
- **Apps you connect** get only what you allowed when you signed off for them: they read, and create or edit notes, canvases and research boards, but never control the browser. Only if you turn them on: they arrange folders and files in the folders you choose (with Undo, never deleting), and read a page's key sentences, picked on your Mac. You can block or limit each one (see [Connect an AI app](/help/connect-an-ai-app)).
- **Lima's report service** gets a problem report only when you press **Send** in Report Issue (below): exactly the lines you saw in the preview. Otherwise Lima sends nothing about you.

## Report Issue
When something goes wrong, open **Settings → About Lima → Report Issue…** (or type "report a bug" in Lima Search, or choose **Help → Report Issue…**).

1. Say what happened. Add your email if you'd like a reply.
2. Choose what to include: **the last 30 minutes of Lima's activity**, **logs and crash notes**, **diagnostics**, **this page** (when you reported from a website: how it answered, its failed requests by site, and the protections on it, such as the ad blocker and DNS over HTTPS), and, if it helps, **a screenshot of this window** (off unless you tick it; it can show what's on the page).
3. **Preview** shows every line that would be sent. Web addresses are cut to the site's name ("switched to a tab on github.com"), and email addresses, tokens and your home folder are removed. Hover over a line and click **×** to delete it.
4. **Send** uploads exactly that and shows a reference like **LIMA-7K3QFM**, with **Copy**. Quote it if you write to us.

Lima's activity is kept in memory only, for 30 minutes, and never from private windows: commands and how they went, Cleanup, Clear All and Undo, tabs by site name, downloads, and errors in Lima itself. It isn't saved when Lima quits, except inside a freeze or crash report on your Mac (Settings → About Lima → Freezes). Reports you send are kept privately for 90 days, then deleted. If sending doesn't work, **Save Report** keeps the same text on your Mac and **Email Instead** opens a draft to lima.issues@gmail.com.

## A site that won't load
When a page answers with an error like 503, or the same site fails twice in a row, Lima offers **Try Again with Fewer Protections** above the page (or type "site not working" in Lima Search). For that site only, it turns tracking and cookie protection off and uses your Mac's normal DNS instead of DNS over HTTPS, starts fresh connections, then reloads. If uBlock Origin might be the cause, turn it off for the site from its button.

- If the site loads, Lima keeps those changes for that site and says so. The site panel (the controls at the end of the address field) lists them, with a switch that restores them.
- If it still fails, Lima puts its protections back at once. Report Issue's **This page** then says what was tried, which helps us find the cause.

To keep a few facts for that report, Lima remembers each open tab's recent failures in memory: the site's name, the error, the protocol and the server's name, never the address or the page's contents. They go when the tab closes.

## Inspect a page (⌘I)
Press **⌘I** (or choose **Inspect Page…** in the site panel, **Tools → Inspect Page**, or type "page info" in Lima Search) to open Lima's inspector over the page. Press ⌘I or Esc to close it. It answers plainly first:

- **Security:** one line, such as "Secure · Let's Encrypt · expires in 41 days", and what certificate memory knows ("Same certificate Lima saw last time").
- **Who this page talks to:** the other sites it asked for something, and the trackers that were blocked.
- **Weight:** how long it took to load, its size, how many requests it made, and how hard it's working now.
- **Storage** and **Health:** its cookies and stored data, and "2 failed requests · 1 script error".

The sections go further. **Network** lists requests by site with their size, status and protocol, and marks failures, slow requests and a site that keeps answering 503; **Reload and Capture** records every request's status and headers while the inspector is open. **Console** groups the page's errors and warnings and says what the common ones mean (a blocked script, insecure content, another site refusing its data, a missing file, full storage), with **Copy for Developer**. **Page** shows the title, description, outline and what the page is (an article, product, recipe or event), with its links, pictures and tables. **Technology** names the server, CDN, HTTP version and frameworks. **Storage** lists permissions, cookies, local storage, databases, offline caches, service workers and the cache, and removes any one of them. **Media** lists pictures and video and saves each.

**More** exports the network log (HAR), the console, page data, tables as CSV, lists of links and pictures, the page as one HTML file, a PDF, a screenshot of the whole page and an accessibility summary (pictures without a description, hard-to-read text, the heading outline and unlabeled fields). Files go to your Downloads folder. **Diagnostics Bundle…** puts them in one zip: you see each part with its size and untick what you don't want, then **Save Zip** or **Send to Lima**, which adds it to Report Issue, where the preview lists it before anything is sent.

Exports leave out cookies, sign-in headers, sign-in tokens in addresses and anything typed into the page's forms, unless you tick **Include cookies and sign-in headers** or **Include what's typed in forms**. The inspector watches a tab's requests only while it's open on that tab, keeps them in memory, and forgets them when it closes. Firefox's own Page Info window is under **More → Firefox Page Info**.

## Lock Lima
Lima has one lock. Press **⌃⌘H** (or choose **Lock Lima** in Lima Search, in **⋯** at the bottom of the sidebar, or **Lock Now** in Settings → Privacy & Security → Lock) and your pages, Lima's own pages, the sidebar and the toolbar blur, and everything is locked: nothing can be clicked, typed into, scrolled or swiped sideways (so a swipe can't go back a page). It's for sharing your screen, working in public or stepping away. Censor Mode and App Lock used to be separate; they're this one Lock now, and your settings from both carried over.

Lima can also lock by itself. In Settings → Privacy & Security → Lock:
- **Lock when Lima opens** (needs a PIN): Lima opens locked until you unlock it. If you used Touch ID last time, Lima's unlock card asks for it as Lima opens.
- **Lock after you're away for** a minute, 5 or 15 minutes, or an hour.
- **Lock when your Mac sleeps.**

**Your PIN sits in the middle of the window**, and it's the only thing that takes the keyboard: just type the four digits and Lima unlocks on the fourth, even if you clicked the blurred page first. There's no Return or button.
- **Four dots.** The PIN shows as four dots, never the digits. Paste works too, digits only. Once in a while, unlocking comes with a little lime celebration; it never slows the unlock, and never plays under Reduce Motion. A wrong PIN shakes the dots (under Reduce Motion they turn red instead) and clears them.
- **Touch ID or your Mac's password.** Under the dots, after "or", click **Use Touch ID** (or **Use Mac Password**). Lima's own unlock card appears over the window with the fingerprint in it; it also has **Use Mac Password** and **Use PIN**, which brings you back to the dots. ⌃⌘H while Lima is locked brings up the unlock you used last.
- **No PIN?** Then Touch ID or your Mac's password unlocks Lima. The first time you lock Lima without a PIN, the card offers to set one (4 digits typed twice) or to use Touch ID. Set, change or remove the PIN in Settings → Privacy & Security → Lock.
- **Forgot the PIN?** Use Touch ID, or your Mac's password in the same card. Your Mac's password always unlocks Lima.
- **Wrong PINs.** After four wrong tries Lima makes you wait: 30 seconds, then longer each time, up to an hour. Your Mac's password still works while you wait.
- Tab goes round the card and never leaves it. Quit, Hide and Minimize still work.
- **Connected apps** can't use Lima while it's locked, and can't unlock it. They carry on once you unlock.
- **It survives a restart**: quit and reopen Lima and it opens locked. Lima keeps whether it's locked in its encrypted store, not in a setting you could change in about:config, so the only way in is to unlock.
- Lima keeps only a salted hash of your PIN and how many digits it has, never the PIN itself, and remembers only which way you unlocked last.
- **A PIN from before Lima 6.2** might be longer than 4 digits. It still works: the card shows a dot for each digit once Lima knows how many there are (the first time, press Return when you're done). After it unlocks, Lima asks once to set a new 4-digit PIN: **Set New PIN** or **Later**.

Locking only changes what you see and what you can reach. Pages keep running underneath: a call stays connected, music keeps playing, and nothing you typed or a website saved changes. New tabs open blurred while Lima is locked.

## Private windows
Private windows (⇧⌘P) leave nothing behind: no History, no Browsing Rewind entry or picture, nothing in Remember what you read, no recent commands in Lima Search, nothing in the Notebook, and nothing in clipboard history (macOS is told what you copy there is private). They don't ask for search suggestions, are invisible to connected apps, and their site permissions end when they close.

## The site panel
The lime button at the end of the address field opens the site panel for the page you're on. Click it, or press Return or Space when it has focus; the arrow keys move through the panel and Esc closes it. The button shows a small amber dot when the page isn't secure, a red one when its certificate looks wrong, and a breathing red dot while the page uses your camera, microphone, screen or location. VoiceOver reads the same.

- **The site and its connection**: **Secure** (and who verified it, with **Certificate** to see it), **Not secure** for a page without encryption, or **Certificate changed** when certificate memory noticed something, with **Details…** and **It's Expected**. A tab in a container shows the container's chip.
- **Share**, **Capture** (the whole page, ready to mark up), **Bookmark**, **Notebook** (Save Page to Notebook, ⌥⌘S) and **Inspect** (⌘I).
- **Permissions**: what you allowed or blocked for this site (camera, microphone, location, notifications, pop-ups, autoplay and the rest), each with a switch. Turning one off blocks it, and stops a camera or microphone in use. Reload the page for a change to apply.
- **Privacy**: **Tracking protection** for this site (turning it off reloads the page), what uBlock Origin blocked on the page with **uBlock Origin…** for its own switch for the site, **Hide on Pages** (what Lima hid on a search page, with a switch to show it on this site), **Fewer protections on this site** after a site needed them, **Forget when closed**, and **Remember what you read** when you use it (off means Lima never keeps this site's pages).
- **This page**: **Translate**, **Pop Out Part…** and **Watch Part…**.
- **Site data and settings**: **Clear Site Data** clears the site's cookies, storage and cache in this window's kind and container, and **Undo** puts its cookies back so you're signed in again. **Reset Site Settings** puts your permissions, zoom and cleanup choice for the site back to their defaults. **Reset Fingerprint Noise** gives the site new noise. **All Site Settings…** opens Settings → Privacy & Security → Site permissions filtered to the site.
- **Check Connection** and **Report a Problem…** (Try Again with Fewer Protections, or Report Issue with the page attached).

Private windows show the same panel without Forget when closed, Remember what you read, the Notebook, Pop Out, Watch and All Site Settings… (a private window forgets its permissions when it closes). While Lima is locked, the button does nothing.

## Site permissions
Settings → **Privacy & Security** → **Site permissions** lists every site you've allowed or blocked something for: camera, microphone, notifications, location, pop-ups, autoplay, cookies and more. Change one from its menu, remove it with **×** so the site asks again, or **Reset** a site. Type in the filter, like "notifications", to see only those. In Lima Search: **Site Permissions**.

**New sites** sets what every site gets until you choose: camera, microphone, notifications and location (Ask or Block), autoplay, and tracking protection (Standard or Strict). Lima leaves blocking trackers to uBlock Origin and keeps each site's cookies to that site; Strict turns Firefox's own blocking on as well and can break some sites.

The site panel, at the end of the address field, has **Forget when closed**, **Clear Site Data** and **All Site Settings…**. Turn on **Forget when closed** for shopping sites and one-off sign-ins: when the last tab on that site closes (in any window), Lima clears its cookies, site data, caches and history, and Browsing Rewind keeps none of its pages. A small notice says so. Its permissions and saved passwords stay. Also in ⌘K: **Forget This Site When Closed**. Forget clears that site's cookies, storage and caches, so you're signed out there; History and permissions stay. Under **Advanced**, **Sites storing data** lists them all, largest first, each with **Forget…**.

## Ad blocking
Lima blocks ads and trackers with **uBlock Origin**, set up the way you'd set it up yourself. Lima adds it the first time it opens, with EasyList, EasyPrivacy and its other standard lists. After that it's uBlock Origin's own: it keeps its lists up to date, and you change it from its button beside the address or its dashboard. Everything runs on your Mac.

- **One site:** if a site doesn't work, click uBlock Origin's button beside the address and turn it off for that site (the big power button), then reload.
- **Settings:** Settings → **Privacy & Security** → **Ad blocking** turns uBlock Origin on or off, and **Open uBlock Origin Settings** opens its dashboard: lists, the sites it's off for, your own filters. In Lima Search: **uBlock Origin Settings**.
- **Firefox's own tracker blocking is off**, since uBlock Origin's privacy lists block the same trackers and two blockers broke more sites. Each site's cookies are still kept to that site (Total Cookie Protection). You can turn Firefox's blocking back on in Settings → Privacy & Security → Tracking protection (Advanced).
- **Removed it?** Lima doesn't put it back. Add it again from Firefox Add-ons.
- **From Lima 6.3 or earlier:** the first time this version opens, Lima hands uBlock Origin its own settings back. Sites you'd allowed stay allowed, now in uBlock Origin's own list, and its button comes back beside the address.

## Pages Lima tidies
Three switches are on from the start, and each one changes how some websites look. Lima only hides parts of the page on your Mac: your searches, results and videos stay the same, and nothing is sent anywhere.

- **Hide AI answers:** AI overviews and answer boxes (Google AI Overviews, Bing Copilot answers, DuckDuckGo Assist, Brave and Yahoo AI answers) don't show on search results.
- **Hide sponsored results:** ads at the top and bottom of search results, and shopping ads, don't show.
- **Hide YouTube Shorts:** Shorts shelves and the Shorts tab disappear, and a Shorts link plays as a normal video on its watch page. YouTube's menu keeps its Shorts entry, dimmed with a padlock, so you can see Lima turned it off.

To turn one off, go to Settings → **Browsing** → **Search**: **Search result pages** has the two search switches and the engines they apply to (Google, Bing, DuckDuckGo, Yahoo and Brave Search), and **YouTube** has the Shorts switch. Lima Search finds each by name too ("Hide AI Answers", "Hide Sponsored Results", "Hide YouTube Shorts"). For one site only, open the site panel (the controls at the end of the address field) and turn **Search-page cleanup on this site** off; the page shows everything again. If a results page ever looks wrong, turn its engine off in Settings and reload it.

## Extensions
When you add an extension that can **read and change every website** or **change Lima's own pages** (it has privileged access), Lima says so right away in plain words, with what it can see (your history, cookies, every tab's address…), **Remove** and **Review**. Settings → **Privacy & Security** → **Extensions** lists every extension the same way, warnings first, with **Turn Off** and **Remove**. uBlock Origin, which Lima includes, is described without a warning: it checks every page to block ads, on your Mac.

## Certificates and connections
- **Certificate memory:** for secure sites you open in regular windows, Lima remembers who issued the site's certificate and its key's fingerprint, on your Mac only, under a scrambled form of the site's name. If the certificate changes unexpectedly (a different issuer while the old one was still valid, an older certificate, or one from an authority that only your Mac or network trusts, as captive portals and company proxies use), the site panel (the padlock) says so, with **Details…** and **It's Expected**. Routine renewals stay quiet. Private windows are never remembered; clearing your history clears it; Settings → Privacy & Security → **Remember Site Certificates** turns it off.
- **Check Connection** (Lima Search, or the site panel) says what's between you and the site in sentences: whether your network's DNS and Lima's encrypted DNS agree ("Your company DNS knows this site; Lima's encrypted DNS doesn't."), the certificate, the HTTP version, a proxy or VPN, uBlock Origin and tracking protection, and the tab's container. When only your network's DNS knows a site, **Use Network DNS for This Site** fixes it for that site alone, with Undo; the site panel lists it with Restore. The check makes two DNS lookups and nothing else.
- **Fingerprint noise:** Firefox's fingerprinting protection is on in every window. Readings sites use to tell devices apart (like drawing on a canvas) get slight noise where Firefox chooses, so ordinary sites keep working. The noise stays the same for a site in one container, and differs between containers, so sites can't link them. **Reset Fingerprint Noise** in Lima Search gives every site new noise; the site panel's **Reset Fingerprint Noise** does it for one site.
- **Files are opened in a locked-down helper:** archives, Word and other documents, pictures, PDFs you share to Lima, link previews and screen text are read by a separate Lima process that can't reach the network or any other file, and is stopped if it takes too long or uses too much memory.

## Blocked sites
Add sites to **Blocked sites** (Privacy & Security → Advanced), one per line. Lima shows a Blocked page instead of them and their subdomains, with **Allow for 15 Minutes** and **Allow for Today**. Those exceptions end when you quit Lima. The list is empty until you add a site.

## See and revoke everything
Settings → **Privacy & Security** also says whether AI apps are on and how many are connected, with a link to Integrations. Apps' access is separate from site permissions: a website never gets an app's access, and an app never gets a site's. Advanced has a link to the browser's own privacy settings.

## Delete one kind of data
Settings → **Data & Backup** → **Delete data** shows each kind of data Lima keeps, with what it holds now: notes, Browsing Rewind, clipboard history, automation history, the connected apps' log, caches and recent commands. **Delete…** removes that one kind after you confirm. Before deleting notes Lima makes a backup, so **Restore** brings them back.

## Backups
Lima backs up its encrypted store once a day and keeps a week of backups. Most days it saves only what changed since the day before, and a picture or PDF you've attached to several notes is kept once, so backups take little space. Restoring one still brings back the whole store as it was that day. **Verify** opens a backup with this Mac's key and checks every record and attachment, without changing anything, so you know it's good before you **Restore** it. **Export…** saves your notes as Markdown in their Notebook folders, with their images, plus your automations and a README saying what's where.

## Moving from an older Lima
If you used AI chats in an earlier version, they stay on your Mac; export them as Markdown in Settings → Data & Backup. Activity that earlier versions recorded is offered once as a Markdown export when you upgrade, then deleted.

## Touch ID without macOS's sheet
When Lima asks for Touch ID (the lock screen, Censor Mode, turning off your PIN, a locked note, the vault) it shows its own small card over the window you're in, not macOS's grey sheet. Touch the sensor while the fingerprint in the card is showing. **Use Mac Password** lets you type your Mac's password into the card instead, and **Use PIN** goes back to the PIN dots. The card appears without animation under Reduce Motion. A locked note opened with your Mac's password is the one time macOS's own password sheet still appears: only macOS may check a password for that kind of key.

Lima never asks you to allow the Keychain or sign in to it. Its sign-ins are in its own encrypted files; the two keys that open them are in your Mac's data protection keychain, which only Lima can read and which never shows a prompt. Card numbers saved before Lima 6.4 were locked with a Keychain item, which Lima no longer reads, so enter them again the next time a site asks; an old "Zen Encrypted Storage" item can be deleted in Keychain Access. Certificates your company added to the Mac are used only if you turn on **Trust Certificates Added to This Mac** in Settings → Privacy & Security → Security.
