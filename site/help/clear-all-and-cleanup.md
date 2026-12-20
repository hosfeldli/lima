---
title: Clear All and Cleanup
summary: Close every temporary tab at once, or let the broom tidy them, and undo either.
---
Both live on the **Tabs** header in the sidebar, which appears when you have temporary tabs. The small number after "Tabs" is how many temporary tabs you have, so you can see what Clear All would close before you click. Neither touches Essentials, pinned tabs or folders.

## Clear All
Click **Clear All** to close every temporary tab and group in this window, including tabs that are playing, loading or downloading. A message says how many closed, for example "17 tabs cleared". Click **Undo** to bring them all back in the same order and groups, with any text you'd typed.

Clear All keeps only:
- the tab you're looking at (and the other side of its split view);
- a tab in a live camera, microphone or screen-sharing call, so a meeting never ends by accident. The message then adds "1 call kept", and the tab shows a small lock for a moment.

To keep pages you've typed into as well (a half-written message or form), turn on **Keep pages you've typed into** in Settings → Organization → Advanced. It's off to start, because Undo brings back what you typed anyway.

Missed the Undo? Run **Undo Last Cleanup or Clear All** from Lima Search, or choose **Restore Last Clear All** from the arrow next to the broom, even after you quit Lima: your tabs come back in their order and groups, with their history, names and typing. Cleared tabs also stay in [Browsing Rewind](/help/timeline) under **Cleared**. To close temporary tabs in every window, run **Close Temporary Tabs in All Windows…** from Lima Search; it asks first.

## Cleanup (the broom)
Click the **broom** for a one-click tidy. It:
- closes duplicate pages and new tabs you never used. Two addresses are the same page when they differ only by tracking or sharing bits, a redirect link (Google's, Facebook's, Reddit's) or a jump to a heading, or when they're the same article: the page names the other address as its own (its canonical or sharing address, on the same site), or the two have nearly the same words and title on the same site. Lima reads that from the pages on your Mac when you click the broom, and keeps nothing. Different searches, different accounts (such as /u/1/ in Google), an app's own views (Gmail's Inbox and Sent) and tabs in different containers are never duplicates, and a copy of a web app that has its own place in the app is only offered in Review;
- closes a loose copy of a page you already keep pinned or in a folder;
- groups two or more related tabs under a sensible name, such as the site ("YouTube") or a topic ("News"), and folds the new groups closed;
- puts tabs that fit no site or topic with the group they're most like, or gathers them by meaning under a word their titles share ("Lisbon");
- removes empty groups;
- files tabs into folders whose [Folder Rules](/help/tabs-and-folders) you turned on. A page that's already in the folder isn't filed twice: the loose copy closes as a duplicate.

Cleanup never moves tabs you arranged by hand, and it leaves tabs that fit nowhere where they are. When it's done, one message says what happened, for example "21 tabs in 7 groups · 9 tabs closed", and **Undo** puts everything back exactly. A new group's row glows lime twice as it appears, so you can see where your tabs went.

## The arrow next to the broom
The broom and its arrow are one button. The arrow opens:
- **Review Cleanup…**, below;
- **Group Tabs**, which only gathers related temporary tabs into groups and closes nothing;
- **Archive Inactive Tabs**, which closes temporary tabs you haven't opened for 14 days (they stay in Browsing Rewind, and Undo brings them back);
- **Cleanup Settings…**, which opens Settings → Organization.

## Review Cleanup
Choose **Review Cleanup…** from the arrow and the window's suggestions slide out in a panel beside the sidebar, the same panel as [Clean Up This Folder…](#clean-up-one-folder): approve or dismiss each one, or **Approve All**. Its **Review…** button opens the full Review Cleanup page, which shows every change before it happens, side by side. Review also offers things the one click doesn't do:
- archive tabs you haven't opened for 14 days;
- close sign-in and confirmation pages you've finished with;
- shorten long titles;
- merge duplicate folders;
- unload heavy tabs in the background.

Pick what you want and apply it. Lima makes the changes you reviewed, checking each one again first: a tab you've started using, moved to another page or closed since is left as it is, and the message says how many. You can also run **Clean Up Tabs** or **Review Cleanup** from Lima Search (try typing "tidy").

## Clean up one folder
Right-click a folder and choose **Clean Up This Folder…** (or run it from Lima Search while you're on a tab in the folder). A small panel slides out beside the sidebar, next to the folder, with its suggestions straight away: copies of the same page, tabs from one site that could have a folder of their own inside it, long titles and heavy tabs. A few more can appear a moment later, once Lima has looked at the pages that are open.

- **✓** makes that one change. Tabs that would share a new folder are one row, so a folder is never made for one tab.
- **✕** dismisses a suggestion; it isn't offered again until you quit Lima.
- **Approve All** makes the rest at once and closes the panel.
- **Review…** opens Review Cleanup for the folder, with Before and After side by side.

Point at a suggestion and the tabs it would change are outlined in the sidebar.

Nothing changes until you approve it. Every approval shows a message with **Undo**, and ⌘Z undoes it too. Esc or a click elsewhere closes the panel.

## Grouping by meaning
To group tabs by what they're about, Cleanup compares their titles and addresses with your Mac's own on-device language model (Apple's), on your Mac only. It isn't generative AI: group names are always words from your tabs' titles or the names of their sites. Nothing is sent anywhere or kept, and private windows are never looked at. To group by sites and shared words only, turn off **Group tabs by meaning** in Settings → Organization → Advanced.

With **Learn from how I organize** on (Settings → Privacy & Security, off until you turn it on), the broom also files tabs the way you do. Move a tab into one of your folders (drag it, or right-click → Move to Folder) and the next Cleanup puts similar tabs (from the same site, or with the same words in their titles) there too, after your Folder Rules, which always win. If it gets one wrong, move the tab or Undo the Cleanup and it learns from that. It never makes folders or files into live folders, and the only tab it closes is a loose copy of a page already in the folder it would go to. See [Privacy](/help/privacy).
