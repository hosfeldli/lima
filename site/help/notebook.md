---
title: The Notebook
summary: Write notes, save pages and selections, and find them again from search.
---
The Notebook keeps your notes on your Mac, encrypted, with no account. Notes open in ordinary tabs, so you can pin a note, put it in a folder or view it beside a page in split view.

## Write a note
- Press **⌥⌘N** anywhere for a Quick Note. A blank note opens with the cursor ready; the first line becomes its title.
- Or open the Notebook from **Notes** in the sidebar's utility bar, or run **Open Notebook** or **New Note** from Lima Search.

## Save a page or selection
Press **⌥⌘S** on any web page. Lima saves the page's title and address to the Notebook, or, if you've selected text, the text with a link back to where it came from. You can also right-click a page, a selection, an image or a PDF and choose **Save to Notebook**. The same menu offers **Save Readable Article** on article pages, and **Send To ▸** with **Append to Note…** to add to a note you already have. To save a whole folder of links, right-click the folder and choose **Save to Notebook**; folders inside it stay nested in the note.

## Send To
Right-click a page or a selection and choose **Send To ▸**:

- **New Note** or **Append to Note…**
- **Reminders**, now or in an hour, this evening or tomorrow morning
- **Calendar**: an event named after the selection; a time in it, like "Fri 3pm" or "Dec 9 2pm", sets when
- **QR Code**, to open the page on your phone
- **Calculator** for a sum, **Format JSON and Copy** for JSON, and **Copy as Markdown Link** for a page

Right-click a tab for **Remind Me ▸**. macOS asks once before Lima can add to Reminders or Calendar. In Lima Search: **Send to Reminders**, **Send to Calendar** and **Show QR Code**.

## More ways in
- **A note's links**: right-click a note's tab, or run **Open This Note's Links** in Lima Search, to open every link in it as one temporary tab group.
- **Downloads**: in the Downloads panel, an image or PDF has **Save to Notebook**.
- **Browsing Rewind**: **Save as Note** on a session makes a research note of its pages, grouped by site.
- **Calculations**: in Search, press → on an answer and choose **Save to Notebook**; the note keeps the expression.
- **Clipboard history**: press → on an item and choose **Save to note**.
- **Other apps**: choose **Share → Lima** in Safari, Finder, Notes, Photos and other apps to save a page, text, an image, a PDF or a text file (up to 25 MB) to your Notebook's Inbox. It works while Lima is closed: what you share waits, encrypted, and appears in the Inbox the next time you open Lima (straight away if Lima is open). If Lima isn't in the Share menu, turn it on under **Edit Extensions…** at the bottom of the menu, or in System Settings → General → Login Items & Extensions → Sharing.
- **Apple Shortcuts**: **New Lima Note**, **Find Lima Notes**, **Append to Lima Note** and **Search Lima Notes** (see [Lima Search](/help/command-palette)).

Private windows never save to the Notebook.

## Save a recipe
When a page is a recipe, a card at the bottom of the sidebar says so, with **Save to Notebook** and **Print** (once a day for each site; it never covers the page). When the card goes, after about 12 seconds or when you dismiss it, a small **Recipe** button waits in the address field with the same choices. A saved recipe opens as the recipe; choose **Cook along** when you're ready for the step-by-step view. You can also right-click and choose **Save Recipe to Notebook**, or run **Save Recipe to Notebook** from Lima Search. Lima reads the recipe on your Mac, from the data the site publishes for search engines or from the page's own Ingredients and Method, and files it under **Recipes** with its photo.

A saved recipe shows the key facts, ingredients you can tick off and rescale (Metric or US), and the method with a timer on every time a step mentions: click one to start it, again to pause, and the arrow to reset. Timers keep running when you switch tabs or reload, and when one finishes Lima plays a soft chime and shows a notice without taking focus (run **Recipe Timer Sound** from Lima Search to turn the chime off or on). **Cook along** takes you through the steps one at a time and moves on when a step's timer ends. The **Timeline** shows the whole recipe in timer on one line, each as long as it takes, with hands-off waits hatched and the step you're cooking in lime, and the **Appendix** keeps notes, storage and make-ahead tips, swaps, equipment, nutrition and the recipe's details.

## Find a note
Press **⌘T** and type any word from the note. Type `@notes` first to search only notes.

To find a note from Spotlight too, choose **Show in Spotlight** in its ⋯ menu. Only notes you choose are added, with their title and text, to your Mac's Spotlight index (it stays on your Mac); opening the result opens the note in Lima. **Remove from Spotlight** takes it out, and so do locking or deleting the note. Locked notes and canvases can't be shown in Spotlight.

## The new editor
Lima 6 brings a new note editor with Markdown shortcuts as you type (`#` for a heading, `-` for a list, `[]` for a checklist, `>` for a quote, three backticks for code), a **/** menu for blocks, **⌘F** to find within a note and **⌘/** to see and edit the note as Markdown.

It's on for everyone, and your notes keep exactly the same format. For one release you can still switch back under Settings → Notes → **Advanced** → **Use the classic editor**.

Type `[[` to link another note; when several notes share a title, each shows its folder and the link names it (`[[Work/Plan]]`) so it opens the one you chose; notes that link here are listed under **Linked from** at the bottom. **⌘F** finds in a note with Lima's find pill and **⌥⌘F** opens it with a Replace row: **Replace** changes the current match and **All** changes every match as one change, so one ⌘Z brings them all back (with **.\***, `$1` puts back what a group matched), and the outline button lists its headings. **Open Today's Note** in Lima Search opens a daily note from a template you can edit in Notes settings.

## Writing tools
- **Code blocks** have a language menu, a **Copy** button and quiet highlighting.
- **Tables**: point at a cell and a small handle appears on its column's header and at its row's left edge. The column's handle sorts, filters, sets the column's type, inserts a column on either side, moves it or deletes it; the row's handle inserts, moves, duplicates or deletes the row. Right-click a cell (or press **⇧F10** in it) for both, with its formula. Columns keep their width while you type; drag a column's edge to size it. **Tab** moves between cells, and cells you copy paste into a spreadsheet. Paste cells from a spreadsheet, or choose **Table from a CSV file…** in the Insert menu, to make a table.
- **Typed tables and views**: the table's corner menu, above its right end, holds the views, **Filter**, **Column Types…**, CSV and **Delete Table**. **Column Types…** makes a column a number, date, choice or checkbox (**Detect** guesses from the cells): checkboxes tick, choices show as coloured pills, numbers line up and say when a cell isn't one. Sorting reorders the rows (⌘Z puts them back) and marks the column's header with an arrow, a filter shows only some rows until you choose **Show All Rows** and puts a dot on its column, and the CSV items export the table, copies it or adds rows from a file (a CSV file you insert gets its column types guessed). Show the rows as a **List**, a **Board** (cards in lanes by a choice column: drag a card to another lane) or a **Calendar** (by a date column: drag to another day). **/ → Board** and **/ → Calendar** start one. The table stays a Markdown table, with its types on a `<!-- lima:table … -->` line above it.
- **Checklists** can nest; an item with to-dos under it shows how many are done.
- **Bold and italic** combine, and a link's words can be bold or italic.
- **Blocks**: point at a block and drag the handle at its left to move it; hold **⌥** as you drop to copy it instead. Drop it at another block's left or right edge to put the two side by side in columns (a third can join). Click the handle for Duplicate (**⌘D**), Move Up and Down (**⌥⇧↑**, **⌥⇧↓**, or **⇧⌘↑** and **⇧⌘↓**), Copy Embed Link and Delete.
- **Live embeds**: **Copy Embed Link** in a block's menu gives the block an id (`^ab12cd`) and copies `![[Note title#^ab12cd]]`. Paste it on its own line in another note, or choose **/ → Embed a block…** and pick a note and a line. The block shows in both notes; click it to edit, and the note it comes from changes too. `![[Note title]]` shows a whole note, read-only.
- **Web page previews**: an embedded web page shows a preview Lima reads itself (title, description and picture), with **Open Side by Side**. A page on your Mac or its network, such as `localhost`, shows **Load Preview** instead: Lima fetches it only when you click, so a note someone else wrote can't make Lima reach it.
- **Math**: type `$x^2$` and a space for math in a line, or `$$` and Return (or **/ → Math**) for an equation of its own. Write TeX; a preview shows as you type, and Lima draws it itself, offline. Something it can't read shows in red with what's wrong. Prices like "$5 and $10" stay text.
- **Code blocks** show line numbers beside the code; copying copies the code alone.
- **Fold a section**: the arrow beside a heading hides what's under it.
- **Outline and backlinks**: the **Outline** button (⌃⌘O) opens a pane beside the note with its headings (the one you're in marked, a filter, and folding) and, under **Backlinks**, every note that links to this one, embeds a block of it or mentions it, with the line that does.
- **Mentions**: type **@** to mention an open tab, a tab folder or a note. A mention shows what it's like now (a tab's title, whether it's open, asleep or closed; a folder's tab count; a note's open to-dos), and clicking it goes there. Keep typing after **@** to narrow the list; values and formulas are in the same list.
- **Go to a note**: **⌘O** anywhere in the Notebook finds a note by a few letters of its title, the ones you opened lately first. Return opens it, ⌘Return opens it in a new tab. (⌘P still prints the note.)
- **Due dates**: a to-do can have a date: **/ → Due date…**, or type `📅 2026-12-12` (or `due:2026-12-12`) at its end. It shows as Today, Tomorrow or Overdue; click it to change it, remove it or **Send to Reminders**. macOS asks the first time whether Lima may add reminders; if you said no, Lima tells you where to change it in System Settings. Today lists what's due this week, with **Done**.
- **Table of contents**: type `/contents` for a list of the note's headings that stays current.
- **Focus Mode** (⇧⌘F, or the note's ⋯ menu) hides everything but your writing, dims all but the paragraph you're in and keeps the line you're writing in the middle of the window, like a typewriter. Escape leaves it.
- **Status line**: under the note, its words (or the selection's), about how long it takes to read, and when it was last edited.
- **Templates**: start a note from **From Template…** in the Notebook or **New Note from Template…** in Lima Search: Meeting, Project plan, Reading notes, and three that calculate as you type (Budget, Comparison and Planning). **Save as Template** in a note's ⋯ menu adds your own. A template can ask questions when you use it: write `{ask:Client}`, `{ask:Owner=Me}` (with an answer filled in) or `{ask:Priority|High|Low}` (a choice), and `{date}`, `{weekday}`, `{time}`, `{title}` or `{date+7}` fill in themselves. Client kickoff is one to try.
- **Daily notes** have **Previous Day**, **Today** and **Next Day** under their title.

## Values, formulas and tables that calculate
Type **@** to add a value, slider, switch, choice or date, or a result computed from them. Inputs can carry a currency, percent or unit (`{{price := 12 as $}}`), and results can change colour with a rule (`{{balance as $ | red < 0 | green >= goal}}`). Units, percentages and dates use the same calculator as Search: `{{5 km in mi}}`, `{{15% of 80}}`, `{{days until dec 25}}`. In a table, a cell that starts with `=` calculates: `=qty * price` uses the row's cells by column name, `=A2*B2` by column letter and row, and `=sum(C2:C9)` a range. To build one without typing, put the cursor in a cell and right-click the cell and choose **Formula for This Cell…**: pick the row's columns, a column's sum or average, the cell above, and operators, and see the result before you insert it. Changing a cell recalculates only the cells that use it. A result that can't be worked out says why, and names the cells in a loop (`Circular: A2 → B2 → A2`). Charts can be bars, lines or a pie. Everything you change in a note undoes with ⌘Z, and exports and printing keep the computed values.

## Scripts in a note
Type **/** and choose **Script** to add a small JavaScript program to a note. It runs in a sandbox: on its own it can only compute. Each `function` you write works as a formula in the note's tables (`function vat(x) { return x * 0.21 }`, then `=vat(B2)` in a cell; the cell shows **…** until the answer arrives), and a `render(state)` function draws controls under the script: buttons, sliders, inputs, choices, charts, tables and text. `onOpen()` runs when the note opens, `onTableChange()` when you change one of its tables, and **Run a Note Script** in Automations runs `onSchedule()` (or a function you pick) on a schedule.

- **Permissions**: a script asks before it does anything beyond computing, in plain words: **Read this note's tables**, **Change this note's tables**, **Copy to the clipboard** or **Fetch from api.github.com**. What you allow belongs to that note, on this Mac; see or revoke it in the script's **⋯ → Permissions**, or in **Settings → Notes → Scripts**. Lima itself fetches for a script, without your cookies or sign-ins, only from the sites you allowed, and only JSON.
- **Limits**: a run stops after 2 seconds of work or 16 MB of memory, and says so.
- **Scripts from elsewhere wait for you**: a note someone shares with you, one that comes from your other Mac, one an app writes, or one you import shows its scripts paused, with the code and what it asks for. **Run Scripts** lets them run with the permissions you leave ticked; **Keep Paused** doesn't. If anyone else changes a script later, it pauses again.
- **Writing scripts**: type `lima.` for the list of what a script can use (Tab or Return takes one). An error shows under the code with its line, **Console** shows what the script logged, and **⋯ → Earlier Versions** brings back an older version of the script. **⋯ → Save to Script Library** keeps one to insert from **/** in any note; a **global** script's functions work in every note's tables.

## Version history
**Version History…** in a note's ⋯ menu lists earlier versions: one before each burst of writing, and one before an app or a restore changes the note. Choose one to compare it with the note now, paragraph by paragraph, with the words that changed struck out or underlined. **Restore Paragraph** puts back just that paragraph (or **Remove** takes out one added since), and **Restore This Version** puts back the whole version. ⌘Z takes either back. If Lima couldn't save your last edits, for example because the note changed in another window, the note offers them back the next time you open it.

## Lock a note
**Lock Note…** in a note's ⋯ menu encrypts its text with its own key, which only opens with Touch ID or your Mac's password. The title stays visible in the Notebook; the text stays out of search, links and apps you've connected, and its earlier versions are deleted. A locked note locks again when you close it or Lima. **Remove Lock** puts it back to normal.

## Organize
- The Notebook has an **Inbox** for notes not in a folder yet, plus Favorites, Recent, Folders and Trash.
- Drag notes onto a folder, and folders onto each other to nest them. Tick notes (or ⌘-click them) to move, pin, archive or delete several at once; one Undo puts them back.
- **Pin** keeps a note at the top of its folder.
- Add **tags** under a note's title. Filter the Notebook with words, `#tag`, `in:Folder`, `edited:7d`, `is:pinned` or `is:favorite`, and **Save Filter** keeps a filter as a collection.
- **Check Links** lists `[[links]]` to notes that don't exist, with the closest match to link to or a button to create the note. **Graph** shows your notes as one map: choose a note to stand on it, and its links, backlinks and notes related by meaning (dashed) come forward, with the accent only on that note. Double-click a note, or **Open** on its card, to open it.
- **Merge into Another Note…** moves a note's text into another under its title, points links at the note it joined, and moves it to the trash, with Undo.
- **Empty Trash** deletes everything in the trash for good.

## Canvases
A canvas is an open board. Choose **New Canvas** in the Notebook, then:

- **Write**: double-click anywhere and type. Return with nothing selected starts a text in the middle. Double-click a block (or select it and press Return) to change its words.
- **Add**: the toolbar adds text, sticky notes, shapes, frames, connectors and drawings (V, H, T, S, R, F, C and P). **Insert** adds a picture, a link, a note, code, a web page preview or a diagram from a few lines of text.
- **Paste and drop**: paste (⌘V) or drop a picture, an address, text, a tab from the sidebar or notes from the Notebook. A link shows its page's title; a note becomes a link that opens it.
- **Connect**: point at a block and drag one of the dots on its edges to another block. Let go on empty space and a new connected block appears there. Click a connector to select it, double-click it to label it.
- **Select and move**: click a block, ⇧-click to add more, or drag a box around blocks (it takes everything it touches); ⌘A selects all. Drag to move, drag the corner to resize (⇧ keeps the shape). Blocks snap to a grid and line up with their neighbours (hold ⌥ to move freely, or turn off **Snap to Grid** in **Arrange**); the arrow keys nudge.
- **Change**: right-click a block for its colour, shape, text size, bold and alignment, Bring to Front, Send to Back, Group in a Frame and Delete. Right-click a connector for its label, colour, dashes and arrows.
- **Arrange**: **Arrange** tidies up or lays out everything (or what you've selected) in a grid, a row, a column or along the arrows, and restacks and groups. **⌘G** puts the selection in a frame; moving a frame moves what's in it.
- **Copy, delete and undo**: ⌘C, ⌘X, ⌘V and ⌘D copy, cut, paste and duplicate. ⌫ deletes, and the note that says so has **Undo**; ⌘Z and ⇧⌘Z work too.
- **Mind maps**: select a block and press **Tab** to add a connected idea, or **⇧Return** for a sibling.
- **Move around**: scroll with two fingers to pan, pinch or ⌘-scroll to zoom; **Fit** (⇧1) shows everything.
- **Keyboard**: ⇧F10 opens the same menu as a right-click; the arrow keys and Return choose.

**Export** saves the canvas as an SVG or PNG picture, or prints it.

## Research boards
A research board is a canvas of cards: sources, products, comparisons, charts, questions, tasks and conclusions, with a **Document** view that reads them as a report. Choose **New Board** in the Notebook. Double-click empty space for a note card, or right-click for any kind of card where you clicked. Paste or drop an address or a tab for a source card, text for a note card, a note from the Notebook, or a picture. Drag the dot on a card's right edge to another card to connect them. Double-click a card to edit it; ⌫ deletes it, with **Undo**. **Arrange** puts cards in their columns. An AI app you connect can build the same boards; a card you changed keeps your version and shows the app's as a suggestion.

## Highlights on web pages
Select text on a page and choose **Highlight** from the right-click menu or Lima Search. The highlight comes back whenever you return to the page, even after it changes a little. Click a highlight to write a note on it, change its colour, add it to a note or remove it. **Save Highlights to Notebook** makes a note of a page's highlights, each with a link that opens the page at that passage. Highlights are kept only on your Mac, and private windows never have them.

## More ways to capture
- Saved pages and selections keep where they came from: the site, the author and publication date when the page says, and when you saved it. Code you select keeps its language, and a passage from a PDF keeps its page number.
- A PDF in a note shows its pages right in the note, in the same viewer Lima uses for PDFs on the web; **Download** saves a copy.
- **Save Screenshot to Notebook** saves what you see of the page as a picture; **Save Page Snapshot to Notebook** keeps the whole page as a PDF that opens offline.
- **Append to Note…** lists the notes you added to lately first, and finds notes by title or text.
- Saving something that's already in your Notebook says so and offers **Save Again**.
- A note icon appears in the address field when one of your notes mentions the page you're on. Click it to open the note.
- In a note, **Open Links as a Group** opens its web links together as a tab group.
- Saving a folder keeps its folders as nested lists.

## Quick Note
**⌥⌘N** opens a Quick Note in split view next to the page you're reading; **⌘W** closes just the note. In Settings → Notes you can have it open in its own tab or in a small floating window that stays above other apps. **Quick Note from any app** there gives it a shortcut that works everywhere; it's off until you choose one, and Lima comes forward only when you press it.

## Share a note
Choose **Share…** from a note's **⋯** menu. Pick how it goes, and the sheet shows what the reader will see and says plainly what's left out:
- **Link**: a read-only page anyone with the link can open. The note travels inside the link (after the #, which browsers never send to a server), so small copies of its images come along while the link stays under its size limit.
- **PDF**, **Markdown** or **HTML**: a file in Downloads, with images included.
- **macOS Share**: AirDrop, Messages, Mail and Notes, through the Mac's own Share menu. The note goes as a PDF.
- **Copy**: rich text with formatting and images, for pasting into email or documents.

Each way finishes within a few seconds, or the note's status line says what went wrong; a link whose images are slow to read is made without them. A locked note can't be shared until you remove its lock.

## On all your Macs
Settings → Data & Backup → **Sync the Notebook between your Macs** keeps your notes the same on every Mac you use, through iCloud Drive. It's off until you turn it on. The first Mac shows a code; type it on your next Mac to join. Your notes are encrypted on your Mac with that code before they reach iCloud, so Apple sees only encrypted files. Notes you change on two Macs at once keep both sets of edits, and so does a note an AI app changes while you're writing in it. Locked notes don't sync. Lima catches up when you open the Notebook or a note; nothing runs while Lima is closed.

Without iCloud, **Move a Notebook by hand** exports every note's history to one encrypted file for AirDrop or a disk; import it on the other Mac with its code. Importing merges and never replaces a note.

If Lima closes in the middle of an edit, the note offers the edits back the next time you open it: **Keep Them** or **Discard**.

## Export and back up
Open a note's menu to export it as Markdown, PDF, HTML or plain text. Settings → Data & Backup exports every note as Markdown files with their images, and lists the daily encrypted backups Lima keeps for a week. **Check** confirms a backup opens with your Mac's key and has the pictures its notes use, without changing anything.
