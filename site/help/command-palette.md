---
title: Lima Search
summary: One place to go anywhere and do anything. ⌘T, ⌘K, ⌘L and ⌘Space all open it.
---
## One place for everything
**⌘T**, **⌘K**, **⌘L** and **⌘Space** all open Lima Search, the same panel with the same list. Start typing. Lima looks through:
- addresses and the sites you visit most;
- your open tabs (choose one to switch to it);
- bookmarks, history and notes;
- every command, setting and tool, and the tools of apps you connected;
- suggestions from your search engine, if suggestions are on.

Everything is in one list, best first. A command ranks by how well its name matches what you typed, so `clear all` puts **Clear All Tabs** first and `new note` puts **New Note** first, with no special mode. The only difference between the shortcuts is where a page opens:
- **⌘L** starts with the address of the page you're on, selected, and opens what you choose in this tab.
- **⌘T**, **⌘K** and **⌘Space** open it in a new tab. (macOS keeps ⌘Space for Spotlight until you change Spotlight's shortcut; see [Search from any app](#search-from-any-app-space).)

With nothing typed, Lima Search shows your recent places and recent commands together, at most eight. If you've selected text, the commands that suit it come first. Until you've run a command, it suggests a few first steps instead: **Import Bookmarks**, **Make Lima the Default Browser**, **Show the Welcome Tour** and **Open Settings**.

## The list and the preview
Lima Search shows your results on the left and the one you've selected on the right, so you can see what you'd get before you open it. Move with **↑** and **↓** and the preview follows:
- **An open tab:** the picture Lima kept of it (it never loads a tab to take one), its site and folder, and when you last looked. **Switch to tab**, **Duplicate** or **Move to folder…**.
- **A note:** its first lines, its folder, when you last edited it and what links to it. **Open note**, **Open beside this tab** or **Copy link**.
- **A recipe:** its picture, time and servings, and what goes in it. **Open in Cookbook**, **Start Cook along** or **Add to shopping list**.
- **A file:** a Quick Look picture, its folder, kind, size and when it changed. **Open in Lima**, **Open in its own app** or **Show in Finder**.
- **A page from history or a bookmark:** Browsing Rewind's picture of it, where there is one. **Open** or **Open in new tab**.
- **A command:** what it does and its shortcut. **Run**.

The first button always does what **↩** does. Press **→** to move to the buttons, and **←** or **esc** to come back to the list. **⌘↩** opens the selected page in a new tab and **⌘L** in this tab; **⇧↩** opens it in split view beside this page. **esc** closes Lima Search and leaves the page as it was, as the address field does (with the buttons or a form open, it goes back to the list first). **⌘⌫** clears what you typed.

If nothing matches, Lima Search offers what to try instead: searching the web, searching inside your open tabs (**⌥⌘F**), searching older history and, with [Remember what you read](/help/privacy#remember-what-you-read) on, pages you read, by meaning.

## Teach Search what you meant
When what you were looking for isn't in the list, or is far down it, go to the end of the results: the last row asks **Not what you're looking for?** Choose it (or arrow down to it and press **↩**) and Lima Search looks wider for the words you typed: every open tab in every window and Space, all your history and bookmarks, [Browsing Rewind](/help/timeline), your notes by meaning and, with [Remember what you read](/help/privacy#remember-what-you-read) on, pages you read. Change the words if you need to, or paste or drop the page's address. With nothing typed it lists your open tabs to pick from.

Choose the one you meant and press **↩** (**Teach Lima**). You're back at your results with it first, marked **taught**, so **↩** opens it. From then on, searching those words puts it first: the same words in any order, plurals (`taxes` for `tax`), one slip in a longer word, and the words while you're still typing them. An address you type or an answer like `2 + 2` still comes first. The notice says what Lima was taught ("Taught: “tax” → Notes ▸ 2026 taxes") and has **Undo**.

A result that's wrong for what you typed? Press **→** on it and choose **Not This**: it goes below everything else for those words, marked **not this**, and never takes the top row. **Show Again** puts it back, and **Forget What You Taught** takes a first place back.

What you teach Search is your instruction, not something Lima guessed, so it works whether or not [on-device learning](/help/privacy#on-device-learning) is on, and it doesn't fade. It stays on this Mac, encrypted. Settings → Privacy & Security lists it under **What you taught Search**, each with **Forget**; Today's **What Lima learned** shows what you taught since yesterday; **What You Taught Search** in Lima Search goes straight there. Private windows don't offer it and don't use it.

In a window narrower than 900 points the preview steps aside and Lima Search is a single list; **→** then lists a result's choices in place.

Each row shows what kind of result it is, and a command shows its keyboard shortcut. Long titles lose their middle, so the end that tells them apart stays.

Results that match your words have those words marked. A note or page found by what your words mean rather than the words themselves says **by meaning**, quietly, next to its name. (Finding by meaning uses your Mac's own language model; nothing is sent anywhere.)

Lima Search is the only search bar in Lima. If ⌘Space opens Spotlight instead, macOS is keeping the shortcut: turn it off in System Settings → Keyboard → Keyboard Shortcuts → Spotlight, or choose ⌥Space in Lima's Settings → Shortcuts.

The top row answers simple questions right away:
- **Calculations:** `12% of 340`, `(18 + 24) / 3`.
- **Units:** `5 km in miles`, `350 f in c`.
- **Currency:** `40 eur in usd`. Rates come from the European Central Bank's daily file, fetched only when you type something that looks like money.
- **Time zones and dates:** `time in tokyo`, `days until dec 25`.
- **Colours:** `#7c9a2e` shows the colour and its other notations.
- **Text:** `sha256 hello`, `md5 hello`, `base64 hello`, `base64 decode aGVsbG8=`, `url decode a%20b`, `snake case First Name`, `unix 1700000000`.

Press **→** on an answer for **Save to note**, which keeps the answer with what you typed. If exchange rates haven't loaded yet (you're offline, or search suggestions are off), Search says so rather than guessing; once loaded, the answer shows the date of the rate.

To narrow a search, type `@` and pick a scope such as `@tabs`, `@notes`, `@cookbook`, `@history`, `@bookmarks`, `@reading` or `@undo`, or press **⇥** (and **⇧⇥**) to step through them. While you type `@`, the preview shows the scopes and the keys. The chosen scope shows in the field, and the list says how many it found ("Notes · 3"). Type `>` first to see only commands and settings. Neither is ever needed. Private windows search tabs, the web, this page and commands, without history, notes or recipes.

Search matches every word you type, in any order, so `lima github` finds "GitHub - lima". In notes, it also finds words inside longer words (`script` finds JavaScript) and words with one slip (`recipie`), after the exact matches. Add a time to the start or end to search history and notes from then too: `github yesterday`, `recipes last week`, `invoice 3 days ago`, `this morning`. With [Remember what you read](/help/privacy#remember-what-you-read) on, Search also finds pages you read by what they said (`that article about Postgres vacuum from last month`) and words inside your open tabs, and choosing one opens it at that passage.

## Website shortcuts and keywords
A website shortcut is a keyword that opens a site: type `gh` and Return opens github.com, or `gh/hosfeldli/lima` for a page on it (on search sites the part after the slash is a search). Put `%s` in the address and the words after the keyword fill it in: `w lima` with `w en.wikipedia.org/wiki/%s` opens Wikipedia's page for Lima. Add them in Settings → Browsing → Universal Search, one per line, or with **Add Website Shortcut…** in Lima Search. Search engine keywords (such as `@wikipedia lima`) and keywords you gave bookmarks work too. Your own shortcuts come first.

Settings → Browsing → Universal Search chooses where Search looks (tabs, bookmarks and history, notes, files on this Mac), whether it shows calculations, recent places and search suggestions, and how much it dims the page behind it.

## Search from any app (⌘Space)
Press **⌘Space** in any app while Lima is open, and Lima Search comes up in your Lima window. What you pick opens in Lima; **Esc** takes you back to the app you were in.

macOS uses ⌘Space for Spotlight. While it does, macOS keeps the shortcut for Spotlight, and Settings → Shortcuts says so. Either change Spotlight's shortcut (**Open Keyboard Shortcuts…** takes you to System Settings → Keyboard → Keyboard Shortcuts → Spotlight), or choose another shortcut for Lima, such as **⌥Space**. You can also turn it off there.

## Paste as plain text (⇧⌘V)
Press **⇧⌘V** to paste what you copied as plain text, on any page and in Lima's own fields. Lima removes formatting, Markdown (`**bold**`, `# headings`, `[links](…)`, list markers), invisible characters such as zero-width spaces, and odd spacing, and joins lines that were wrapped in the middle of a sentence. In a one-line field, everything goes on one line. Undo takes it back. A site with its own ⇧⌘V keeps it.

Clipboard history opens with **⌃⌘V**: in Lima, and in any app while it's on. You can also type `@clipboard` in Lima Search or choose **Clipboard History** there. **⇧⌘V** pastes as plain text, and **⌥⌘V** is Zen's vertical split view.

## Check grammar (⌃⌘G)
Lima checks spelling and grammar with Harper, an open source checker that runs on your Mac: nothing you write leaves it, and nothing is written for you.
- **In Lima**, words to fix get a wavy underline as you type in a text field: red for spelling, amber for grammar. Click one, or move the caret onto it, to see the fix; choose it to make it (⌘Z undoes it), or **Ignore**. Passwords, emails and code editors are never checked. Turn it off in Settings → Shortcuts → Grammar.
- **In any app**, select some text (or just click into a text field) and press **⌃⌘G**. Lima shows each issue with its fix; choose **Apply Fixes** and Lima puts the corrected text back. Reading other apps needs Accessibility (System Settings → Privacy & Security → Accessibility). ⌘G stays Find Next everywhere, which is why the shortcut adds ⌃. You can change it in Settings → Shortcuts.

If your Lima doesn't include the grammar engine, Settings → Shortcuts → Grammar says so.

## Scan text on screen (⇧⌘2)
Choose **Scan Text on Screen** in Lima Search or the sidebar's **More** menu, or press **⇧⌘2** in any app, then drag over any part of the screen. Lima reads the text there, on your Mac, and shows it in a small card near where you let go, with **Copy**, **Seand **Save to Notebook** and **Translate** (Firefox's own translation, on your Mac). **More…** shows tables, links, QR codes and numbers it found. The card closes as soon as you choose any of them, or after 10 seconds; the thin lime line along its foot is the time left, and it stops while the pointer is on the card. Change the shortcut in Settings → Shortcuts; Lima Search shows it beside the command. Lima's toasts follow the same rule: they close when you act on them, otherwise after 10 seconds.

The first time, Lima explains that macOS needs **Screen Recording** for Lima to read other apps' windows. Turn it on in System Settings → Privacy & Security → Screen Recording, then quit and reopen Lima. You can change or turn off the shortcut in Settings → Shortcuts.

## Screenshots
In Lima Search, choose **Take Screenshot of an Area**, **of a Window** or **of the Screen** (pick the display when you have several), or **Capture Full Page** for the whole page you're on, top to bottom. The picture opens in a Lima tab where you can mark it up before you use it:
- **Crop**, **Arrow**, **Rectangle**, **Highlight**, **Text** and **Numbered callout** (each click adds the next number).
- **Redact** blacks out anything private. It's permanent: what you copy or save has no trace of what was underneath.
- **Undo** takes back the last mark.

Then **Copy** (the usual next step), **Save PNG**, **Save to Notebook** or **Copy text…**. Screenshots stay in memory until you save one, and they're gone when Lima closes. Screen captures need **Screen Recording** in System Settings → Privacy & Security; Capture Full Page doesn't.

## Pick a colour, reminders and calendar
- **Pick Colour from Screen** shows macOS's magnifier. Point at any pixel on any display; Lima shows its hex, RGB and HSL, ready to copy.
- **Remind Me About This Tab** adds a reminder to the Reminders app with a link back to the page (or the text you selected), with an optional time.
- **Add Selection to Calendar** reads the date and time in the text you selected ("lunch Friday at 1pm") and adds an event to your default calendar.

macOS asks the first time Lima uses Reminders or Calendar.

## Clipboard history: Copy as…
In clipboard history, **Copy as…** offers the item changed the way you need: UPPERCASE, lowercase, Title Case, camelCase and snake_case, one line, lines sorted or without repeats, formatted or compact JSON, URL-decoded or encoded, a link without tracking, and Base64. Only the changes that make a difference are listed, each with a preview.

## Lima stays in the background
Lima never takes you away from the app you're using. Updates, tips, downloads, automations and requests from connected apps wait until you come back to Lima. Lima comes forward only when you ask: a Lima shortcut such as ⌘Space, or a link you open from another app.

## Calculator (Calculator in Lima Search, or `=`)
Type a sum and see the answer as you type; your recent calculations show underneath. Start with an operator to continue from the last answer: `+ 15`, `× 2`, `/ 4`. Or write `ans` anywhere: `ans^2 + 1`. Whole numbers show exactly up to 9,007,199,254,740,991; everything else rounds away floating-point noise (`0.1 + 0.2` is `0.3`).

## Reading
- **Read Later** (⌘K, or right-click a page) saves the page to your **Reading List**, a bookmarks folder, and closes the tab. **Open Reading List** in ⌘K, or `@reading` in Search, shows it, with the pages you're partway through underneath. Press **→** on an item for **Mark as Read**. While the list is empty, Return saves the page you're on to it.
- **Saved for offline:** Read Later also keeps a readable copy of the page, with its pictures, on your Mac. With no connection (on a plane), opening it from the Reading List shows that copy, with **Open Original** for when you're back online; **→ Read Saved Copy** opens it any time. Mark as Read deletes the copy, and clearing history deletes them all.
- **Continue reading:** when you open a long page you'd read part of before, a notice offers **Continue Reading** and takes you back to where you were. Lima keeps only the place and title, on your Mac, never for private windows, and forgets them when you clear history.
- **Go to Heading…** lists the page's headings; pick one to jump there.
- **Copy Links in Selection** lists every link in the text you selected, with **Open All** and **Save to Notebook**.
- **Read Aloud** reads the selection, or the article, in your Mac's voice; **Stop Reading Aloud** or Undo stops it.
- **Reader View** shows an article without clutter, with type size, width, spacing and colours you choose from its toolbar.
- **Key Sentences** shows the page's most important sentences, picked on your Mac from its Reader View text, word for word and in order, with Copy. Nothing is written by an AI, and lines aimed at AI readers are left out.
- **Look Up in Dictionary** opens the selected word in the macOS Dictionary.
- **Copy Link** (⇧⌘C) copies the address without tracking parameters such as `utm_source` and `fbclid`; the card says when it removed some. **Copy as Markdown** on the card, **Copy as Markdown Link** in Lima Search and a folder's **Copy Links** leave them off too.

## Formatting and converting text
Select text on a page or in a note, press **⌘K** (or ⌘T), and the text tools come first. Or run one and paste the text into its form. Everything runs on your Mac; nothing is sent anywhere, and SQL and HTML are only re-indented, never run.
- **Format JSON**, **Minify JSON**, **Validate JSON** (says the line and column of a mistake), **Inspect JSON** (a tree you can fold)
- **Convert JSON to YAML**, **Convert YAML to JSON**, **Format XML** (checks every tag closes), **Format HTML**, **Format SQL**
- **View CSV as a Table**, with a filter for long tables
- **Compare Text**: what changed between two texts, line by line
- **Change Case** (camelCase, snake_case, kebab-case, Title Case and more), **Trim Whitespace**, **Sort Lines**, **Remove Duplicate Lines**, **Count Words**
- **Test Regular Expression**: matches and groups, or a replacement; a pattern that runs too long is stopped after two seconds
- **Encode Base64**, **Decode Base64**, **Encode URL Component**, **Decode URL**, **Inspect Link**, **Remove Tracking from Link**
- **Hash Text** and **Hash a File…** (SHA-256, SHA-1 and MD5), **Make QR Code**, **Convert Timestamp**

In clipboard history, press **→** on an item to see the tools that suit it: JSON offers Format and Inspect, a link offers Remove Tracking and Make QR Code. Connected AI apps can use the same tools through Lima's MCP server (`utils_transform_text`).

## Commands
Type what you want to do in plain words. For example:
- **Clear All Tabs**, **Clean Up Tabs**, **Review Cleanup**
- **New Note**, **Save Page to Notebook**, **Browsing Rewind**
- **Generate Password**, **Format JSON**, **Emoji & Symbols**, **Calculator**
- **Copy Link**, **Move Tab to Folder…**, **Save Tabs to Notebook**, **Undo Last Cleanup**, **Read Later**
- **Change Audio Output**, **Play or Pause Music**
- **Use Dark Appearance**, **Open Settings**

Each command shows its shortcut and a one-line description. You don't need the exact name: "tidy" finds Cleanup and "incognito" finds New Private Window. Settings show up too, so typing "tab size" or "clipboard" takes you to the setting itself.

Commands that need something from you, such as a password length, open a small form right in Lima Search. Press Return to run it with the defaults. Results offer **Copy** and **Save to Notebook**.

Your pinned and recent commands show when Lima Search is empty. Press **→** on a command and choose **Pin to the Top** to keep it there. Every item in the sidebar's menus has a command too, so anything you can click you can also type.

## Undo history
Type `undo` and choose **Undo History** (or type `@undo`) to see the last 20 things Lima did, newest first, each with its own **Undo**: tabs and windows you closed, Clear All, Cleanup, moving and grouping tabs, snoozes, highlights and the changes connected apps made to your notes and canvases. You don't have to catch the toast in time. What you've undone says **Undone**. The list lives only while Lima is open; connected apps' changes come from their activity log, so they stay for 30 days.

**⌘Z** works through the same list when you're not typing: click the sidebar (or anywhere that isn't a text field) and press ⌘Z to reopen the tab you just closed, in its folder and with its history, or to bring back what Clear All or Cleanup changed. A toast says what came back. **⌘⇧Z** closes a reopened tab again. While you type, in a page or in Lima, ⌘Z undoes your typing as always. **⇧⌘T** still reopens the last closed tab.

## Translate a page
Type `translate` and choose **Translate This Page**, or choose **Translate from…** in the site panel, to read a page in another language in yours. Firefox's translation runs on your Mac: the page's text never leaves it. The first time you translate from a language, Firefox downloads that language's model from Mozilla, once. **Show Original Page** (or Undo) puts the page back. Firefox also offers to translate a page in another language on its own.

## The Welcome Tour
Type `tutorial`, `tour`, `onboarding`, `welcome` or `help`, and **Show the Welcome Tour** is the first row. It's also in Settings → About Lima → Help. The tour points at the real controls, one at a time: Lima Search (with a chance to type one thing), the sidebar's Shelf, pinned tabs and folders, the broom and Clear All, and Save to Notebook. **Next**, **Back** and **Skip** move through it, and it skips anything that isn't on screen. It never changes a setting.

## Tools from connected apps
Type **search history**, **search closed tabs** or **search bookmarks** for Lima's own data as a table, the same read-only searches connected AI apps use.

If you added MCP servers in an earlier version of Lima (see [Connect an AI app](/help/connect-an-ai-app)), their tools still appear in Lima Search as plain forms, with the server's name after them. Lima checks what you enter against the tool's own description before sending it, shows lists and tables as tables, and offers **Save to Notebook** for the result.

## Apple Shortcuts
Lima's actions are in the Shortcuts app under **Lima**: **Open Address in Lima**, **Open Folder in Lima**, **New Lima Note**, **Find Lima Notes**, **Append to Lima Note**, **Search Lima Notes**, **Save Lima Page to Notebook**, **Clean Up Lima Tabs**, **Clear All Lima Tabs** and **Run Lima Automation**. You can also ask Siri, for example "New Lima note" or "Clean up Lima tabs".

**Find Lima Notes** hands the notes it finds to the next action, so you can pass one to **Append to Lima Note**, which adds text to the end of the note (⌘Z in the note takes it back). Locked notes are never offered.

Actions that need a window open Lima if it isn't open. Only **Open Address** and **Open Folder** bring Lima forward; the others work while you stay in your app. Clean Up and Clear All keep their Undo in Lima's toast. Shortcuts can't reach anything else in Lima, and they wait while Lima is locked.
