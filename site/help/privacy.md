---
title: Privacy
summary: What Lima keeps, where it goes, and the switches that control it.
---
Lima keeps your browsing, notes and bookmarks on your Mac. It has no accounts, no built-in AI and no telemetry, and it doesn't record your activity. The full details are in the [Privacy Policy](/legal/privacy).

## What Lima keeps on your Mac
| What | For how long | Where to change it |
| --- | --- | --- |
| Notes and their history | Until you delete them | The Notebook |
| Browsing Rewind, with thumbnails | 30 days | **Thumbnails** and **Clear** in Browsing Rewind |
| Clipboard history (off until you turn it on) | 7 days by default | Settings → Privacy & Security → Clipboard history |
| What connected apps did | 30 days | Settings → Integrations → the app → Activity |
| Automations and their last 20 runs | Until you delete them | Settings → Integrations → Automations |
| What your Gmail and Calendar tabs showed (off until you turn it on) | In memory, until you turn it off or quit | Settings → Integrations → Google Mail & Calendar |
| Daily backups of your notes | One week | Settings → Data & Backup |

Notes, the timeline and clipboard history are encrypted with a key that only your Mac's Secure Enclave can unlock. Lima never asks for your Keychain to open them.

## What leaves your Mac
- **Websites** you visit, like any browser.
- **Your search engine** gets your searches, and what you type while **search suggestions** are on (Settings → Browsing). Never from private windows.
- **Open-Meteo** gets the place you chose for Today's weather, rounded to about a kilometre, when Today shows it (see [Today, Gmail and Calendar](/help/today-and-google)). No place, no request.
- **Google** gets nothing from Lima. With the Google connection on, Lima only reads what your open Gmail and Calendar tabs already show.
- **The European Central Bank** is asked for its public exchange rates only when you type something that looks like money.
- **Update checks** download Lima's signed updates without sending anything that identifies you.
- **Apps you connect** get only what you allowed when you signed off for them (see [Connect an AI app](/help/connect-an-ai-app)).

## Private windows
Private windows (⇧⌘P) aren't recorded in Browsing Rewind or Recently Cleared, don't save to the Notebook, don't ask for search suggestions, and are invisible to connected apps.

## See and revoke everything
Settings → **Privacy & Security** lists what each connected app was allowed, each with **Revoke**, and links to the browser's own privacy settings for cookies, history and site permissions.

## Moving from an older Lima
If you used AI chats in an earlier version, they stay on your Mac; export them as Markdown in Settings → Data & Backup. Activity that earlier versions recorded is offered once as a Markdown export when you upgrade, then deleted.
