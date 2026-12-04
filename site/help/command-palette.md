---
title: Search and ⌘K
summary: Search goes somewhere; ⌘K does something. Every command, setting and tool is one keystroke away.
---
## Search (⌘T)
Press **⌘T** and start typing. Lima looks through:
- addresses and the sites you visit most;
- your open tabs (choose one to switch to it);
- bookmarks, history and notes;
- suggestions from your search engine, if suggestions are on.

The top row answers simple questions right away:
- **Calculations:** `12% of 340`, `(18 + 24) / 3`.
- **Units:** `5 km in miles`, `350 f in c`.
- **Currency:** `40 eur in usd`. Rates come from the European Central Bank's daily file, fetched only when you type something that looks like money.
- **Time zones and dates:** `time in tokyo`, `days until dec 25`.
- **Colours:** `#7c9a2e` shows the colour and its other notations.
- **Text:** `sha256 hello`, `md5 hello`, `base64 hello`, `base64 decode aGVsbG8=`, `url decode a%20b`, `snake case First Name`, `unix 1700000000`.

Press **→** on an answer for **Save to note**, which keeps the answer with what you typed. If exchange rates haven't loaded yet (you're offline, or search suggestions are off), Search says so rather than guessing; once loaded, the answer shows the date of the rate.

To narrow a search, type `@` and pick a scope such as `@tabs`, `@notes`, `@history`, `@bookmarks` or `@reading`.

Search matches every word you type, in any order, so `lima github` finds "GitHub - lima". In notes, it also finds words inside longer words (`script` finds JavaScript) and words with one slip (`recipie`), after the exact matches. Add a time to the start or end to search history and notes from then too: `github yesterday`, `recipes last week`, `invoice 3 days ago`, `this morning`.

## Website shortcuts and keywords
A website shortcut is a keyword that opens a site: type `gh` and Return opens github.com. Put `%s` in the address and the words after the keyword fill it in: `w lima` with `w en.wikipedia.org/wiki/%s` opens Wikipedia's page for Lima. Add them in Settings → Browsing → Universal Search, one per line, or with **Add Website Shortcut…** in ⌘K. Search engine keywords (such as `@wikipedia lima`) and keywords you gave bookmarks work too. Your own shortcuts come first.

Settings → Browsing → Universal Search chooses where Search looks (tabs, bookmarks and history, notes, files on this Mac), whether it shows calculations, recent places and search suggestions, and how much it dims the page behind it.

## Search from any app (⌘Space)
Press **⌘Space** in any app while Lima is open, and Lima Search comes up in your Lima window. What you pick opens in Lima; **Esc** takes you back to the app you were in.

macOS uses ⌘Space for Spotlight. While it does, macOS keeps the shortcut for Spotlight, and Settings → Shortcuts says so. Either change Spotlight's shortcut (**Open Keyboard Shortcuts…** takes you to System Settings → Keyboard → Keyboard Shortcuts → Spotlight), or choose another shortcut for Lima, such as **⌥Space**. You can also turn it off there.

## Paste as plain text (⇧⌘V)
Press **⇧⌘V** to paste what you copied as plain text, on any page and in Lima's own fields. Lima removes formatting, Markdown (`**bold**`, `# headings`, `[links](…)`, list markers), invisible characters such as zero-width spaces, and odd spacing, and joins lines that were wrapped in the middle of a sentence. In a one-line field, everything goes on one line. Undo takes it back. A site with its own ⇧⌘V keeps it.

Clipboard history, when it's on, opens with **⌥⌘V** in any app. In Lima itself, ⌥⌘V stays Zen's vertical split; open clipboard history with `@clipboard` in Search or **Clipboard History** in ⌘K.

## Scan text on screen (⇧⌘2)
Choose **Scan Text on Screen** in ⌘K or the sidebar's **More** menu, or press **⇧⌘2** in any app, then drag over any part of the screen. Lima reads the text there, on your Mac, and shows it in a small card with **Copy** and **Save to Notebook**. **More…** shows tables, links, QR codes and numbers it found.

The first time, Lima explains that macOS needs **Screen Recording** for Lima to read other apps' windows. Turn it on in System Settings → Privacy & Security → Screen Recording, then quit and reopen Lima. You can change or turn off the shortcut in Settings → Shortcuts.

## Lima stays in the background
Lima never takes you away from the app you're using. Updates, tips, downloads, automations and requests from connected apps wait until you come back to Lima. Lima comes forward only when you ask: a Lima shortcut such as ⌘Space, or a link you open from another app.

## Calculator (⌘K → Calculator, or `=` in Search)
Type a sum and see the answer as you type; your recent calculations show underneath. Start with an operator to continue from the last answer: `+ 15`, `× 2`, `/ 4`. Or write `ans` anywhere: `ans^2 + 1`. Whole numbers show exactly up to 9,007,199,254,740,991; everything else rounds away floating-point noise (`0.1 + 0.2` is `0.3`).

## Reading
- **Read Later** (⌘K, or right-click a page) saves the page to your **Reading List**, a bookmarks folder, and closes the tab. **Open Reading List** in ⌘K, or `@reading` in Search, shows it, with the pages you're partway through underneath. Press **→** on an item for **Mark as Read**.
- **Continue reading:** when you open a long page you'd read part of before, a notice offers **Continue Reading** and takes you back to where you were. Lima keeps only the place and title, on your Mac, never for private windows, and forgets them when you clear history.
- **Go to Heading…** lists the page's headings; pick one to jump there.
- **Copy Links in Selection** lists every link in the text you selected, with **Open All** and **Save to Notebook**.
- **Read Aloud** reads the selection, or the article, in your Mac's voice; **Stop Reading Aloud** or Undo stops it.
- **Reader View** shows an article without clutter, with type size, width, spacing and colours you choose from its toolbar.
- **Look Up in Dictionary** opens the selected word in the macOS Dictionary.
- **Copy Link** (⇧⌘C) copies the address without tracking parameters such as `utm_source` and `fbclid`; the card says when it removed some.

## Formatting and converting text
Select text on a page or in a note, press **⌘K**, and the text tools come first. Or run one and paste the text into its form. Everything runs on your Mac; nothing is sent anywhere, and SQL and HTML are only re-indented, never run.
- **Format JSON**, **Minify JSON**, **Validate JSON** (says the line and column of a mistake), **Inspect JSON** (a tree you can fold)
- **Convert JSON to YAML**, **Convert YAML to JSON**, **Format XML** (checks every tag closes), **Format HTML**, **Format SQL**
- **View CSV as a Table**, with a filter for long tables
- **Compare Text**: what changed between two texts, line by line
- **Change Case** (camelCase, snake_case, kebab-case, Title Case and more), **Clean Up Whitespace**, **Sort Lines**, **Remove Duplicate Lines**, **Count Words**
- **Test Regular Expression**: matches and groups, or a replacement; a pattern that runs too long is stopped after two seconds
- **Encode Base64**, **Decode Base64**, **Encode URL Component**, **Decode URL**, **Inspect Link**, **Remove Tracking from Link**
- **Hash Text** and **Hash a File…** (SHA-256, SHA-1 and MD5), **Make QR Code**, **Convert Timestamp**

In clipboard history, press **→** on an item to see the tools that suit it: JSON offers Format and Inspect, a link offers Remove Tracking and Make QR Code. Connected AI apps can use the same tools through Lima's MCP server (`utils_transform_text`).

## The command palette (⌘K)
Press **⌘K** and type what you want to do in plain words. For example:
- **Clear All Tabs**, **Clean Up Tabs**, **Review Cleanup**
- **New Note**, **Save Page to Notebook**, **Browsing Rewind**
- **Generate Password**, **Format JSON**, **Emoji & Symbols**, **Calculator**
- **Copy Link**, **Move Tab to Folder…**, **Save Tabs to Notebook**, **Undo Last Cleanup**, **Read Later**
- **Change Audio Output**, **Play or Pause Music**
- **Use Dark Appearance**, **Open Settings**

Each command shows its shortcut and a one-line description. You don't need the exact name: "tidy" finds Cleanup and "incognito" finds New Private Window. Settings show up too, so typing "tab size" or "clipboard" takes you to the setting itself.

Commands that need something from you, such as a password length, open a small form right in the palette. Press Return to run it with the defaults. Results offer **Copy** and **Save to Notebook**.

When the palette is empty, it shows your recent and pinned commands first. Press **→** on a command and choose **Pin to the Top** to keep it there. Every item in the sidebar's menus has a command too, so anything you can click you can also type.

## Tools from connected apps
If you added MCP servers in an earlier version of Lima (see [Connect an AI app](/help/connect-an-ai-app)), their tools still appear in ⌘K as plain forms, with the server's name after them.
