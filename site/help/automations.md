---
title: Automations
summary: Steps Lima runs for you, from Lima Search, a shortcut, a schedule, a site you open, or when you come back to your Mac.
---
An automation is a short list of steps you pick from a menu, like "open these three pages, then tidy my tabs". Lima runs them the same way every time. There's no AI and no script.

## Make one
1. Open Settings → Integrations → **Automations**, or type **New Automation** in Lima Search.
2. Name it. The name is how you find it in Lima Search.
3. Choose **when** it runs and add **steps**.
4. Under the steps, **If it ran now** says what each step would do at this moment: which tabs would close, which folder would archive, which step would stop. Press **Try** to run it and see what each step did. Try really runs the steps, so it asks first when a step closes or changes something.
5. Press **Save** (⌘Return).

To start faster, pick one of the starting points under the list: **Start my day**, **Wrap up**, **Stretch**, **Back at my desk** or **Archive on Fridays**.

In the editor, ⌥↑ and ⌥↓ move the step you're in, and Esc closes without saving.

## When it runs
| When | What happens |
| --- | --- |
| From Lima Search | Type its name in Lima Search |
| With a shortcut | Press the keys you chose, such as ⌃⌥1 |
| At a time of day | Every day, on weekdays, or on the days you pick |
| Every few minutes | From every 5 minutes to every 12 hours, counted from midnight, on the days you pick |
| Once, on a date | At the date and time you pick |
| When a site opens | A ⚡ appears in the address field on that site; click it to run the automation. Turn on **Also run by itself** and it runs once per tab when the site opens |
| When Lima opens | A few seconds after Lima starts |
| When you come back to your Mac | After your Mac slept, or you were away for 10 minutes |

**Schedules run only while Lima is open.** A time that passes while Lima is closed is skipped, and runs again at the next one. If your Mac wakes within 15 minutes of a time, it still runs.

The list in Settings shows what's **Coming up** next, and each automation has an on/off switch.

## Only when…
Open **Only when…** to limit an automation to some days (say, weekdays) or to times a folder has tabs open. When it comes due and these don't hold, it skips that run, and its History says why. Running it yourself from Lima Search or the ⚡ ignores them.

## From Apple Shortcuts
Shortcuts can run an automation by its name while Lima is open, as if you'd chosen it in Lima Search.

## Steps
- **Open Web Pages** and **Open a Folder**
- **Archive a Folder**: closes its tabs; they stay in History and Browsing Rewind
- **Save Tabs to Notebook**: a note listing the pages open in the window
- **Create Today's Note** from your template, and **Open Today**
- **Clean Up Tabs** and **Clear All Tabs**, each with Undo
- **Run a Connected Tool** from an app you connected, with saved inputs
- **Show a Notice** at the foot of the sidebar (and in Notification Center when Lima is in the background). It never takes focus
- **Wait** up to 10 minutes, and **Copy the Result** of the step before
- **Run a Lima Command**: any command in Lima Search that needs nothing typed, like New Note or Generate UUID

Pages an automation opens on a schedule or on a site open behind the tab you're reading; run by hand, the first one shows.

## When something goes wrong
The first step that fails stops the automation, and a notice says which step and why, with **Retry** and **Edit**. Retry starts again at the step that stopped. Open an automation to see its **History**: its last runs, what started each one, why any stopped or skipped, and **Retry from step N** on a run that stopped. Automations that run every few minutes or by themselves on a site only tell you when something goes wrong.

Automations never run in private windows and never bring Lima to the front.

## Download rules
Settings → Integrations → **Download rules** files finished downloads for you. Choose a kind of file (images, PDFs, documents, archives, disk images, audio or video) or a site, then **Choose Folder…**. When a download that fits finishes, Lima moves it there and says so at the foot of the sidebar, with **Undo** and **Show**. The first rule that fits wins. Downloads from private windows, and anything downloaded before Lima opened, stay where they are.
