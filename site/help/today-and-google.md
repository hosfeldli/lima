---
title: Today, Gmail and Calendar
summary: A calm page for the start of your day, and your unread mail and next meetings, from your open tabs or by signing in to Google.
---
**Today** is a page for the start of your day: the date, the weather where you are, today's meetings with **Join** buttons, your unread mail, the notes you've been working on and the tabs you left open. Open it any time from Lima Search: type **Today**.

## Today, each morning
Today is off until you turn it on: tick **Show Today each morning** on the Welcome page's last screen, or turn on **Show Today on your first Lima window each day** in Settings → Integrations → Today.

Today appears once a day (a day starts at 4 AM): when you open Lima, or when you come back to your Mac after it slept or you were away. The first time, it covers the whole window for a moment: the date, **Good morning** (or afternoon, or evening) rising in, and the day at a glance (the weather, how many meetings and when the next one is, your unread mail). Then it shrinks into Today's tab in the sidebar. Click anywhere or press **Esc** to skip it, or choose **Open Today** to go straight to the page. With Reduce Motion on, it fades in and out without moving.

It never brings Lima to the front. If you're in another app, Today waits as the selected tab, and the greeting plays when you switch to Lima. If you're already using Lima, the greeting plays and Today waits in its tab without taking you from what you were doing.

## What Lima learned
When **Learn from how I organize** is on (Settings → Privacy & Security), Today has a **What Lima learned** card: a few plain lines about what it learned or grew surer of since yesterday ("New: github.com pages go to Development"), each with **Forget** and **Undo**, and how many tabs it filed your way. Beside them, a small network shows the habits it knows, with every kind of habit in it (where you file tabs, how you keep Mini Lima pages, where you read links and the rest): what it noticed on the left, where it leads on the right, with links that thicken as you confirm a habit and new ones marked in lime. It moves for a few seconds when you open Today, then rests (Reduce Motion shows it still). Everything comes from what Lima actually learned on this Mac. When learning is off, the card says so, with one switch to turn it on.

## Weather
Choose **Use My Location** (macOS asks first) or search for a city in Settings → Integrations → Today. If macOS has Location Services off, or blocks Lima, Today says so and opens the right page in System Settings. Lima keeps the place rounded to about a kilometre and asks [Open-Meteo](https://open-meteo.com) for the forecast, without cookies or anything else about you. Offline, Today shows the last forecast it had, or says it's unavailable. Choose **Remove** and Lima asks for no weather at all.

## Gmail and Google Calendar
Turn on **Gmail and Google Calendar** in Settings → Integrations → Google Mail & Calendar. Lima then shows:

- **Gmail**: the inbox's unread count, on your Gmail tile on the Shelf and in Today, and the newest unread messages (sender, subject and, from a tab, a line of preview). New mail never pops up in the sidebar. The count is a small grey badge, and a Gmail or Calendar tab you aren't on never pulls you to it: no dots when its title changes, no spinner while it reads, and a message it pops up waits in that tab until you go there.
- **Google Calendar**: the next two days of meetings. The Calendar tile on the Shelf shows the minutes to your next meeting within the hour, and a reminder appears ten minutes before, with **Join** when the meeting has a Google Meet, Zoom, Teams or Webex link.

Lima gets these one of two ways.

**From your open tabs** (no sign-in). Lima reads what your Gmail and Calendar tabs already show, on your Mac. Keep them on the **Shelf** (right-click a tab → Add to Shelf) and Lima keeps them loaded so the count stays current. Any open Gmail or Calendar tab works too; Lima reads it as it is and never wakes it.

**By signing in to Google.** Then the badges, the reminder and Today work without Gmail or Calendar open. Choose **Sign in with Google**. Lima uses Google's own command-line tool, `gws`, and does all the work itself: it comes with Lima (or Lima downloads it once, with a progress bar, if your copy doesn't have it), Lima starts its sign-in in the background, and Google's page opens in a Lima tab. A small sheet says **Waiting for Google…**, then shows a check mark and your account, and the tab closes, putting you back on the tab you were on. There's nothing to copy and no Terminal. **Cancel** stops it; **Try Again** starts over.

Lima runs only a few fixed, read-only commands: your inbox's unread count, your newest messages' senders and subjects, and your next two days of events. It never sees the text of your messages and can't send, delete or change anything. While Lima is open it asks at most every two minutes; it never runs in the background. Lima keeps `gws`'s sign-in in its own encrypted secrets file, never in your Keychain, and hands it to `gws` only while a command runs. If you already use `gws` in Terminal, Lima borrows its Google client the first time, and you sign in once in Lima; your Terminal sign-in is left as it is. **Sign Out** runs `gws auth logout`. You can also remove access from your Google Account's security settings at any time.

`gws` itself needs a Google sign-in client on your Mac. If it has none yet, the sheet says so: set one up for `gws` (its `gws auth setup`), or use your own client under **Advanced** below.

Either way, the readings are kept in memory only, and forgotten when you turn the connection off or quit Lima.

## Sign in with your own Google client (Advanced)
Instead of `gws`, Lima can sign in with OAuth using a Google client you create. It's under **Advanced** in the Google card. It's free and takes a few minutes:

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project (or pick one).
2. In **APIs & Services → Library**, enable the **Gmail API** and the **Google Calendar API**.
3. In **APIs & Services → OAuth consent screen** (Google Auth Platform), set the app up as **External**, add yourself as a **test user**, and add the scopes `gmail.metadata` and `calendar.events.readonly`.
4. In **APIs & Services → Credentials**, choose **Create Credentials → OAuth client ID**, application type **Desktop app**.
5. Copy the **Client ID** and **Client secret** into Settings → Integrations → Google Mail & Calendar → **Advanced**, then choose **Save** and **Sign In with This Client…**.

Google treats a desktop app's client secret as public, so it's kept as an ordinary setting. Developers can set `LIMA_GOOGLE_CLIENT_ID` and `LIMA_GOOGLE_CLIENT_SECRET` in Lima's environment instead. While the app is in testing, Google may ask you to sign in again every week.

## The Calendar app
Turn on **Also use the Calendar app** to see today's events from the calendars on your Mac (iCloud, Exchange and others you've added to Calendar). macOS asks first. Lima only reads them. If you said no, allow Lima in System Settings → Privacy & Security → Calendars.
