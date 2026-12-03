---
title: Privacy Policy
summary: What stays on your Mac, what reaches which service and when, and your choices.
---
Liam Hosfeld publishes Lima. We never see your notes, chats, files or browsing: Lima keeps them on your Mac and has no accounts. We collect no usage statistics, analytics or telemetry.

## What stays on your Mac
Notes, chats, workspace history, recorded activity, Companion memory and the personal details you enter are kept in an encrypted store whose key is in your macOS Keychain. There is no cloud copy. Lima keeps a week of daily backups of that store on your Mac, still encrypted, and an export you make goes only where you save it. Private windows are never recorded or shown to agents.

The same encrypted store keeps what newer features record, all on your Mac:
- **Clipboard history**, only if you turn it on: what you copy, for 7 days by default. Password managers, items apps mark as passwords or one-time codes, and text that looks like a key or token are never kept. Agents can't read it unless you allow them.
- **The agent activity journal**: what agents did and, for notes and workspace files they changed, the earlier version so you can restore it.
- **Browsing Rewind**: pages you closed, cleared or archived, with the space and folder they were in, for 30 days; and a small picture of pages you looked at or closed, encrypted on your Mac within the space you choose (200 MB to start, oldest first). You can turn pictures off; they're never taken on sign-in, payment, bank, mail or health pages, and clearing History deletes them. Private windows are never recorded.
- **Automations** you teach Lima, with their run history, and your **Daily Briefings**.

Text extraction, recipe import, tab cleanup and note relationships are computed on your Mac; nothing is uploaded for them.

Problem reports stay on your Mac too. When you create one in Settings, Lima writes it to a file (recent logs with email addresses, tokens and your home folder removed) and opens an email draft; nothing is sent unless you send that email yourself.

## Where data goes, and when

| Recipient | What it receives | When |
| --- | --- | --- |
| Your AI provider (Anthropic, OpenAI or your OpenCode provider) | Your messages and attachments, plus what agents read while working for you: pages and files they open, notes they read, and screenshots or location you approve. Page text is marked as untrusted, so a page can't instruct the agent | When you use AI features, under that provider's terms |
| Your AI provider (Companion memory) | Your requests and recorded activity since its last update, to write short notes about you | Once a day while Companion memory is on (on by default; Settings turns it off) |
| Your search engine (Google by default for new installs) | What you search for, and what you type into Lima Search for suggestions | When you search, outside private windows; you can change the engine or turn suggestions off in Settings |
| Lima's update storage (Google Cloud Storage) | Ordinary download requests, with no identifiers: the update feed, and the parts of an update your copy of Lima doesn't already have | Update checks every few hours; when an update is staged over a day, your Mac's random place in that day never leaves it |
| Websites | What any browser sends | When you visit them; link previews and note images are fetched once, without cookies, when you add them. A live value in a note asks the site you named for its data, without cookies, only when you press refresh (Lima asks you first for each site). Automations you taught Lima visit their website when they run |
| Google (Gmail and Calendar) | Read-only access you grant | Only if you connect them; counts, meetings and mail previews stay on your Mac |
| Apple | Audio if you choose Apple Speech dictation; location requests through Location Services | Only when you use those features; default dictation runs on your Mac |
| Your AI provider (Messages) | Texts an agent reads from Messages on your Mac, and the text it sends | Only if you turn Messages on in Integrations; you approve reading once per task and every message sent |
| Mozilla's add-ons site, then Apple Passwords | A download request for Apple's iCloud Passwords add-on. Once installed, the add-on fills and saves passwords through the Passwords helper on your Mac (iCloud Keychain), under Apple's terms | Once, when Lima first starts on a Mac with Apple's Passwords helper (macOS 14 or later); turn it off in Settings → General → Passwords and it stays off |
| Firefox safety services | Standard browser safety checks such as Safe Browsing | As in Firefox; Firefox telemetry is turned off |

Shared note links carry the note itself after the "#" of a lima.liamhosfeld.com/n link. Browsers don't send that part to our server, so nothing is uploaded; anyone with the link can read the note.

## What we never do
We don't sell or share personal data, show ads, build profiles of individuals, or use your content to train models.

## Your choices and rights
You can turn off Companion memory, search suggestions, location and each integration in Settings, and delete everything Lima keeps by deleting its data on your Mac. Depending on where you live (for example under the GDPR or the CCPA), you may have rights to access, correct or delete personal data or to object to processing. Because we hold no personal data about you, there is usually nothing on our side to act on; contact lima.issues@gmail.com with any request.

## Children
Lima isn't directed to children under 13, or under 16 in the EEA and UK.

## Security
Local data is encrypted at rest, and updates are signature-checked before they install. Report security issues under the Vulnerability Disclosure Policy.

## Changes
We announce material changes in the release notes and on this website before they take effect.

## Contact
Liam Hosfeld · lima.issues@gmail.com
