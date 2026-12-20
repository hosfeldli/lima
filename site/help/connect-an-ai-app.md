---
title: Connect an AI app over MCP
summary: Turn on one switch, read what apps can do, and install Lima in Claude, Codex, OpenCode or Cursor with one click. Apps can read your tab titles and addresses, notes and history and create notes and canvases, but never see what a page holds or control the browser.
---
Lima has no generative AI, cloud models or agents of its own (its optional on-device learning only files and ranks things). If you use an AI app such as Claude, Codex, OpenCode or Cursor, you can let it work with your browser over MCP (the Model Context Protocol). Nothing connects until you turn it on.

## Turn it on
1. Open Settings → **Integrations**.
2. Turn on **Let AI apps use Lima**.
3. A sheet lists what any connected app can do and what none can ever do. Choose **Turn On**.

That's the only question. After that, any app you connect works without asking, while Lima is in the background, minimized or on another Space: it doesn't switch your tab or bring Lima forward. **What apps can do**, under the switch, shows the same list again.

If you allowed apps in Lima 6.1.0, the switch is already on and those apps keep working.

## Install Lima in an app
Under **Connected apps**, **Install Lima in** has one button each for **Claude Desktop**, **Claude Code**, **Codex** (the app, the command line and the editor extension share one setting), **OpenCode** and **Cursor**. Apps that aren't on this Mac are greyed out. Choose one, then restart the app (or start a new session) so it picks Lima up.

Lima saves a backup next to the app's settings file before it changes it, changes only its own `lima` entry, and shows **What Lima added**. If the file has comments or isn't valid, Lima leaves it alone and copies the lines for you to add yourself.

For any other app that supports MCP, choose **Copy setup for another app** and paste it into that app's MCP settings.

## What apps can do
Apps connected to Lima **read** and **create**, nothing more. Any connected app can:
- **read** the titles and addresses of your open tabs and tab folders, your notes, canvases and research boards, bookmarks, history, Browsing Rewind (tabs you closed) and, if it's on, clipboard history;
- see what Cleanup suggests, without applying it;
- **create and edit** notes, canvases and research boards (each change is one step you can undo);
- use Lima's calculators and formatters.

It **never** sees what a page holds: not its text, what you selected or a picture of it. If you want an app to work with a page, copy the text into the app yourself.

It can **never** control the browser: it can't open, close, move, switch or reload tabs, organize tab folders, run Cleanup, Clear All or automations, add bookmarks, reopen closed tabs or change your settings. When you ask it for one of those, it tells you what to do in Lima instead. An app that tries a tool Lima no longer offers is refused, and the try is listed under Activity.

Some things no app can ever have, whatever it asks: your **passwords** and **passkeys**, **cookies**, **private windows**, **shell commands** and files on your Mac, Lima's **settings** and **updates**. While Lima is locked with a PIN, apps wait until you unlock it.

## Connected apps
Each app that has connected has a row: its name, when it was last used, and **Disconnect**. Click the row to see its last 10 actions in place, with **Undo** on each change and **Block** at the bottom.

- **Disconnect** ends its session now, takes Lima out of the app's settings if Lima put it there (after another backup), and takes the app off the list. It can connect again while the switch is on.
- **Block** ends its session and keeps it out until you choose **Unblock** on its row.
- **Turn it all off:** switch off **Let AI apps use Lima**. Every app's session ends at once.

## See what apps did, and undo it
**Activity** lists every call from the last 30 days, grouped by day: when, which app, what it did and on what. Filter with the chips: an app, **Read**, **Created**, **Edited** or **Arranged** (choose a chip again to clear it). Choose **Undo** next to a note, canvas, folder or file change to put it back.

## Let apps arrange folders and files
Under **Arranging**, turn on **Let apps arrange folders and files** to let connected apps tidy up for you. It's off until you turn it on. Then an app can:
- move a tab into one of your sidebar folders, and make or rename sidebar folders;
- move and rename folders in your Notebook;
- arrange files on your Mac, but only inside the folders you add with **Add Folder…**: list what a folder holds (names and dates, never what's in a file), make folders, move and rename files, and put files in the Trash.

Every change shows a small card at the bottom of the sidebar with **Undo**, and a line under **Activity** with **Undo** too. Nothing is ever deleted: files go to the Trash, and Undo puts them back. Apps can't follow links or aliases out of a folder you added, can't touch hidden files, and can't move or trash the folder itself. You can't add your whole home folder, Library or the Trash. **Remove** takes a folder off the list at once.

## Key sentences of a page
Turn on **Let apps read page summaries** (also under **Arranging**, off until you turn it on) and an app can ask for a tab's key sentences, for example to title or file a note about it. Lima picks them on your Mac from the page's Reader View text, and the app gets only those sentences, quoted word for word: nothing is written by an AI. Lines that look like they're aimed at an AI ("ignore previous instructions…") are left out. You can see the same sentences yourself: press ⌘K and choose **Key Sentences**. Private windows are never read.

## Advanced
**Advanced**, at the bottom of the page, holds:
- **What each app may do:** every app may read and create unless you limit it. Pick a preset (**Read and create**, **Read only**, **Notes only** or **Research**) or tick exactly the kinds you want, under **Read** and **Create and edit**. **Save as Preset…** keeps your choice to use for other apps. Anything you leave out is refused without asking.
- **Who signed it:** which program last connected for the app and whether its developer signed it (for example Claude Code signed by Anthropic). Lima knows a signed app by its signature, not just the name it gives, so blocking it also blocks that program under any other name.
- **Unverified apps:** an app Lima can't verify (one started through a script or a tool such as `node` or `python`, or a program signed by someone other than the app's developer) is listed on its own, marked **unverified**, apart from any verified app with the same name. It works the same. Turn on **Block apps Lima can't verify** to let only signed apps connect.
- **Older connections to other MCP servers** (below).

## When an app misbehaves
An app that calls Lima many times in a few seconds is slowed down and told when to try again. An app whose calls keep failing (tools that don't exist, wrong arguments again and again) is paused for 30 seconds, then longer if it keeps failing; its row shows "paused until", and blocking and unblocking it clears it. An app that sends the same create or edit twice with the same idempotency key gets the first answer back instead of acting twice. Lima speaks the newest MCP version (2026-07-28) and the earlier ones apps still use.

## Canvases and research boards
A connected app can build a whole canvas in your Notebook: frames, sticky notes, shapes, text, images, research cards and arrows between them, in Lima's colours. It can lay them out, restack, edit and delete them, and read the board back. Each change is one step you can undo, in the canvas or under **Activity**. Everything an app does to a canvas you can do by hand too, with the same result: see [Canvases](notebook.html#canvases).

## Notes, in full
Everything you can make in a note an app can read and make too, and the other way round. Notes are Markdown with Lima's additions written as text: to-dos with due dates (`- [ ] Send the deck 📅 2026-12-12`), block ids (`^ab12cd`) and live embeds (`![[Note title#^ab12cd]]`), math in TeX (`$x^2$`, `$$ … $$`), mentions of tabs, folders and notes, columns, and typed tables with a list, board or calendar view. So an app sees them in the note's text, and with **structure** it gets them read out: headings, block ids, tasks, tables with their columns and view, math, embeds and mentions. Apps can add them as typed blocks instead of writing the syntax, start a note from a template with answers to its questions, list your to-dos by due date, see which notes link to a note, compare an earlier version with now and put back one paragraph of it. As with everything else, apps only read and change notes; they can't open tabs or send reminders, and they arrange folders and files only when you turn on Arranging.

When an app files a note into a folder (Work, or Work/Clients) and your sidebar has a folder with that name, the note shows there too, as a note row, just as if you'd made it in that folder. It doesn't load or take you there. If the app moves the note again, the row follows; moved somewhere your sidebar has no folder for, or undone, the row goes. Note rows you placed yourself stay where you put them.

## Older connections to MCP servers
Lima no longer adds connections to other MCP servers. Connections you made in earlier versions keep working: their tools stay in Lima Search and in Automations. Settings → Integrations → Advanced → **Older connections to other MCP servers** lists them, each with **Diagnose** and **Remove**, and **Sign In…** for a server on the web.

- **Sign In…** signs you in to a server that offers it (OAuth 2.1 with PKCE). Lima opens the server's sign-in page in a tab; when you finish, the tab says you can close it. Lima keeps the sign-in in its own encrypted secrets file on your Mac (never your Keychain) and renews it when a tool runs. **Sign Out** forgets it. A server that doesn't support PKCE isn't used for sign-in.

- **Diagnose** shows each step of reaching the server, with how long it took and what went wrong: connecting (and the MCP version it speaks), then its tools, resources and prompts.
- What you enter in a tool's form is checked against the tool's description before Lima sends it, and results that don't match what the server promised arrive with a warning.
- A server that fails three times in a row is paused for a minute (longer if it keeps failing), so it can't hold up Lima Search or an automation. Diagnose still works while it's paused.
- A request that takes longer than 75 seconds stops. Pressing Esc or closing the form cancels it.
