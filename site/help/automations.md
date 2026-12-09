---
title: Automations
summary: Steps Lima runs for you, from Lima Search, a shortcut, a schedule, a site you open, or when you come back to your Mac.
---
An automation is a short list of steps, like "open these three pages, then tidy my tabs". Lima runs them the same way every time. There's no AI and no script. The easiest way to make one is to show Lima once (**Teach Lima**); you can also pick steps from a menu.

Automations are a tool of their own, not a setting. Open them from Lima Search (type **Automations**), **Tools**, or the sidebar's **More** menu.

## Teach Lima
Press **Teach Lima…** in Automations, or type **Teach Lima** in Lima Search. A small bar at the top of the window says **Teaching Lima**. Now do the thing once, the way you always do:

- run commands from Lima Search (Clear All, New Note, Open Today…);
- open the pages you want;
- click and type on a page: a search field, a filter, an **Export** button.

The bar counts the steps as you go. Press **Done** and the automation opens in the editor with those steps, starting at **When should it run?**, so you can put it on a schedule, a shortcut or a site. Change any step, remove a click you didn't mean, or retype what it types, then **Try** and **Save**. **Cancel** keeps nothing.

Clicks and typing become one **Do on a Page** step: when it runs, Lima opens the page (or uses its tab if it's open), then clicks and types in the same places, waiting for the page as it goes. If the page has changed and something isn't there, the run stops and says what it couldn't find. Lima never records what you type in a password field, card numbers or one-time codes, so stay signed in to the site.

## Make one by hand
Press **New Automation** (or type **New Automation** in Lima Search). A short walkthrough asks three things, one page at a time:

1. **When should it run?** Pick one of the choices below; some ask for a time, a shortcut or a site.
2. **What should it do?** Add steps from the list. Each step shows what it needs, such as the pages to open.
3. **Name it and save.** Lima suggests a name from what it does; the name is how you find it in Lima Search. One sentence reads the whole automation back to you, and **If it ran now** says what each step would do at this moment: which tabs would close, which folder would archive, which step would stop. Press **Try** to run it and see what each step did. Try really runs the steps, so it asks first when a step closes or changes something. Then press **Save**.

**Next** (⌘Return) checks the page you're on before going on, and **Back** or the numbers at the top go back. Opening an automation you saved starts at its review, with **Change when** and **Change steps**.

To start faster, pick one of the starting points under the list: **Start my day**, **Wrap up**, **Stretch**, **Back at my desk** or **Archive on Fridays**.

⌥↑ and ⌥↓ move the step you're in, and Esc closes without saving.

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

The Automations list shows what's **Coming up** next, and each automation has an on/off switch.

## Only when…
Automations made with earlier versions can be limited to some days (say, weekdays) or to times a folder has tabs open; their review shows **Only when…**, where you can change or remove it. When it comes due and these don't hold, it skips that run, and its History says why. Running it yourself from Lima Search or the ⚡ ignores them. Setting conditions on new automations is coming in a later version.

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
