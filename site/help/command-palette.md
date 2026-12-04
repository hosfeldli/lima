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

To narrow a search, type `@` and pick a scope such as `@tabs`, `@notes`, `@history` or `@bookmarks`.

Settings → Browsing → Universal Search chooses where Search looks (tabs, bookmarks and history, notes, files on this Mac), whether it shows calculations, recent places and search suggestions, and how much it dims the page behind it.

## Search from any app (⌘Space)
Press **⌘Space** in any app while Lima is open, and Lima Search comes up in your Lima window. What you pick opens in Lima; **Esc** takes you back to the app you were in.

macOS uses ⌘Space for Spotlight. While it does, macOS keeps the shortcut for Spotlight, and Settings → Shortcuts says so. Either change Spotlight's shortcut (**Open Keyboard Shortcuts…** takes you to System Settings → Keyboard → Keyboard Shortcuts → Spotlight), or choose another shortcut for Lima, such as **⌥Space**. You can also turn it off there.

## Paste as plain text (⇧⌘V)
Press **⇧⌘V** to paste what you copied as plain text, on any page and in Lima's own fields. Lima removes formatting, Markdown (`**bold**`, `# headings`, `[links](…)`, list markers), invisible characters such as zero-width spaces, and odd spacing, and joins lines that were wrapped in the middle of a sentence. In a one-line field, everything goes on one line. Undo takes it back. A site with its own ⇧⌘V keeps it.

Clipboard history opens with **⌃⌘V**: in Lima, and in any app while it's on. You can also type `@clipboard` in Search or choose **Clipboard History** in ⌘K. **⇧⌘V** pastes as plain text, and **⌥⌘V** is Zen's vertical split view.

## Scan text on screen (⇧⌘2)
Choose **Scan Text on Screen** in ⌘K or the sidebar's **More** menu, or press **⇧⌘2** in any app, then drag over any part of the screen. Lima reads the text there, on your Mac, and shows it in a small card with **Copy** and **Save to Notebook**. **More…** shows tables, links, QR codes and numbers it found.

The first time, Lima explains that macOS needs **Screen Recording** for Lima to read other apps' windows. Turn it on in System Settings → Privacy & Security → Screen Recording, then quit and reopen Lima. You can change or turn off the shortcut in Settings → Shortcuts.

## Screenshots
In ⌘K, choose **Take Screenshot of an Area**, **of a Window** or **of the Screen** (pick the display when you have several), or **Capture Full Page** for the whole page you're on, top to bottom. The picture opens in a Lima tab where you can mark it up before you use it:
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

## The command palette (⌘K)
Press **⌘K** and type what you want to do in plain words. For example:
- **Clear All Tabs**, **Clean Up Tabs**, **Review Cleanup**
- **New Note**, **Save Page to Notebook**, **Browsing Rewind**
- **Generate Password**, **Format JSON**, **Emoji & Symbols**, **Calculator**
- **Change Audio Output**, **Play or Pause Music**
- **Use Dark Appearance**, **Open Settings**

Each command shows its shortcut and a one-line description. You don't need the exact name: "tidy" finds Cleanup and "incognito" finds New Private Window. Settings show up too, so typing "tab size" or "clipboard" takes you to the setting itself.

Commands that need something from you, such as a password length, open a small form right in the palette. Press Return to run it with the defaults. Results offer **Copy** and **Save to Notebook**.

When the palette is empty, it shows your recent and pinned commands first.

## Tools from connected apps
If you added MCP servers in an earlier version of Lima (see [Connect an AI app](/help/connect-an-ai-app)), their tools still appear in ⌘K as plain forms, with the server's name after them. Lima checks what you enter against the tool's own description before sending it, shows lists and tables as tables, and offers **Save to Notebook** for the result.

## Apple Shortcuts
Lima's actions are in the Shortcuts app under **Lima**: **Open Address in Lima**, **Open Folder in Lima**, **New Lima Note**, **Search Lima Notes**, **Save Lima Page to Notebook**, **Clean Up Lima Tabs**, **Clear All Lima Tabs** and **Run Lima Automation**. You can also ask Siri, for example "New Lima note" or "Clean up Lima tabs".

Actions that need a window open Lima if it isn't open. Only **Open Address** and **Open Folder** bring Lima forward; the others work while you stay in your app. Clean Up and Clear All keep their Undo in Lima's toast. Shortcuts can't reach anything else in Lima, and they wait while Lima is locked.
