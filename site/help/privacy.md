| Your PIN, as a salted hash (only if you set one) | Until you turn it off | Settings → Privacy & Security → Lock Lima |
---
title: Privacy
summary: What Lima keeps, where it goes, and the switches that control it.
---
Lima keeps your browsing, notes and bookmarks on your Mac. It has no accounts, no generative AI and no telemetry, and it doesn't record your activity. The full details are in the [Privacy Policy](/legal/privacy).

## What Lima keeps on your Mac
| What | For how long | Where to change it |
| --- | --- | --- |
| Notes and their history | Until you delete them | The Notebook |
| Browsing Rewind, with thumbnails | 30 days | **Thumbnails** and **Clear** in Browsing Rewind |
| Clipboard history (off until you turn it on; open it with ⌃⌘V) | 7 days by default | Settings → Privacy & Security → Clipboard history |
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

## Lock Lima with a PIN
Turn on **Require a PIN to open Lima** in Settings → Privacy & Security → Lock Lima. Choose 4 to 12 digits. From then on Lima opens to a lock screen, and your pages, tabs and menus stay hidden until you enter the PIN. You can also have Lima lock after you've been away for a while or when your Mac sleeps, and lock it yourself with **Lock Lima** in ⌘K.

- **Forgot the PIN?** Click **Use Touch ID or Password** on the lock screen. Your Mac's password always unlocks Lima.
- **Wrong PINs.** After four wrong tries Lima makes you wait: 30 seconds, then longer each time, up to an hour. Your Mac's password still works while you wait.
- **Connected apps** can't use Lima while it's locked. They carry on once you unlock it.
- Lima keeps only a salted hash of your PIN, never the PIN itself. To change it or turn it off, go back to Lock Lima; you'll need the PIN or your Mac's password.

## Censor Mode
Censor Mode turns every letter and number on screen into random ones, so you can share your screen or work in public without anyone reading it. Pages, Lima's own pages and the names of your tabs and folders are scrambled; form fields, the address bar and text you're editing are blurred instead. Turn it on and off with ⌃⌘H, **Censor Mode** in ⌘K, or **⋯** at the bottom of the sidebar. The green **Censor Mode** button at the foot of the sidebar shows it's on; click it to turn it off.

Censor Mode only changes what's drawn. What you type, what websites save and what you copy stay real: ⌘C copies the original text. It lasts until you turn it off or quit Lima, and new tabs open censored while it's on. Text inside pictures, videos and canvases isn't changed.

## Private windows
Private windows (⇧⌘P) aren't recorded in Browsing Rewind or Recently Cleared, don't save to the Notebook, don't ask for search suggestions, and are invisible to connected apps.

## See and revoke everything
Settings → **Privacy & Security** lists what each connected app was allowed, each with **Revoke**, and links to the browser's own privacy settings for cookies, history and site permissions.

## Moving from an older Lima
If you used AI chats in an earlier version, they stay on your Mac; export them as Markdown in Settings → Data & Backup. Activity that earlier versions recorded is offered once as a Markdown export when you upgrade, then deleted.
