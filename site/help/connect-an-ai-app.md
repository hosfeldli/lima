---
title: Connect an AI app over MCP
summary: Connect Claude, Codex, OpenCode or Cursor with one click and one sign-off, then let it use your tabs, pages and notes and build canvases.
---
Lima has no generative AI, cloud models or agents of its own (its optional on-device learning only files and ranks things). If you use an AI app such as Claude, Codex, OpenCode or Cursor, you can let it work with your browser over MCP (the Model Context Protocol). Nothing connects until you turn it on and sign off for that app.

## Connect an app with one click
1. Open Settings → **Integrations**.
2. Turn on **Let apps connect to Lima**.
3. Lima lists the AI apps it finds on your Mac: **Claude Desktop**, **Claude Code**, **Codex** (the app, the command line and the editor extension share one setting), **OpenCode** and **Cursor**. Choose **Connect…** next to one.
4. Read what the app will be able to do and what it never can, and the exact lines Lima will add to the app's own MCP settings file. Choose **Connect**.
5. Restart the app (or start a new session) so it picks Lima up.

Lima saves a backup next to the app's settings file before it changes it, changes only its own `lima` entry, and shows you what it added. If the file has comments or isn't valid, Lima leaves it alone and shows you the lines to add yourself.

To connect another app, open **Other apps** and choose **Copy Configuration**, then paste it into that app's MCP settings. The first time it connects, Lima asks you to sign off in a small sheet.

## One sign-off, then it just works
You sign off once per app, when you connect it. The app can then:
- see your open tabs and read the pages in them;
- read your notes, and create and change notes, canvases and research boards;
- organize, open, close and move tabs and folders, and go to pages;
- use bookmarks, history, clipboard text and Lima's calculators and formatters.

It never asks again, and it works while Lima is in the background, minimized or on another Space: it doesn't switch your tab or bring Lima forward. Closing more than five tabs at once still shows you a preview first.

An app that calls Lima many times in a few seconds is slowed down and told when to try again, so a runaway agent can't flood your tabs or notes. An app that sends the same request twice with the same idempotency key gets the first answer back instead of acting twice. Lima speaks the newest MCP version (2026-07-28) and the earlier ones apps still use.

Some things no app can ever have, whatever it asks: your **passwords** and **passkeys**, **cookies**, **private windows**, **shell commands** and files, Lima's **settings** and **updates**.

## Canvases and research boards
A connected app can build a whole canvas in your Notebook: frames, sticky notes, shapes, text, images, research cards and arrows between them, in Lima's colours. It can lay them out, restack, edit and delete them, and read the board back. Each change is one step you can undo, in the canvas or under **Activity**.

## See what it did, and undo it
Open the app in Settings → Integrations and expand **Activity** to see each call from the last 30 days: when, which tool, on what, and whether it worked. Choose **Undo** next to a change that can be reversed, such as tabs it closed or a note or canvas it changed.

## Take access away
- **Disconnect:** choose **Disconnect** next to the app. Lima takes its entry out of the app's settings (after another backup) and turns the app off.
- **Turn an app off:** switch it off in Settings → Integrations. Its live sessions end at once and its sign-off is removed; turning it back on asks again.
- **Take back one kind of access:** Settings → Privacy & Security → **App access** lists what each app was allowed, each with **Revoke**. The app is then told it can't, without asking you again.
- **Turn it all off:** switch off **Let apps connect to Lima**.

## Older connections to MCP servers
Lima no longer adds connections to other MCP servers. Connections you made in earlier versions keep working: their tools stay in ⌘K and in Automations. Settings → Integrations → **Older connections to other MCP servers** lists them, each with **Diagnose** and **Remove**.

- **Diagnose** shows each step of reaching the server, with how long it took and what went wrong: connecting (and the MCP version it speaks), then its tools, resources and prompts.
- What you enter in a tool's form is checked against the tool's description before Lima sends it, and results that don't match what the server promised arrive with a warning.
- A server that fails three times in a row is paused for a minute (longer if it keeps failing), so it can't hold up ⌘K or an automation. Diagnose still works while it's paused.
- A request that takes longer than 75 seconds stops. Pressing Esc or closing the form cancels it.
