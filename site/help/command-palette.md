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
If you added MCP servers in an earlier version of Lima (see [Connect an AI app](/help/connect-an-ai-app)), their tools still appear in ⌘K as plain forms, with the server's name after them.
