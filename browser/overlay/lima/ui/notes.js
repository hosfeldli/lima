/* Notes: index (organized by the bookmark tree), classic editor and canvas. */
import { bar, bridge, call, debounce, el, errorText, hydrateEmbeds, imageCache, icon, installEmbedActions, markdown, noteEmbed, onEvent, prefs, relativeTime, setPage, viewTransition } from "./lib.js";
import { openShareSheet } from "./note-share.js";
import { BOARD_TEMPLATES, COLLECTIONS, DAILY_TEMPLATE, boardLanes, fillTemplate, graphNeighbors, lineDiff, matchesSmart, meaningEdges, parseFilter, showsNote, sortNotes, TEMPLATES } from "./notebook.sys.mjs";
import { confetti } from "./mascot.js";
import { EDITOR_PREF, loadProseMirror, renderStructured, structuredEditorOn } from "./note-editor.js";
import { scriptSettings } from "./note-scripts.js";
import { askTemplate, switcherKey } from "./note-panels.js";
import { renderCanvasBoard } from "./canvas.js";
import { readTransfer } from "./canvas-input.sys.mjs";
import { linkTarget } from "./markdown-link.sys.mjs";
import { closeCanvasMenu, showCanvasMenu } from "./canvas-menu.js";
import { toast } from "./components.js";
import { artifactFromBlock, CALCULATOR_TEMPLATE, evaluateFormula, linkedValues, renderers, noteFacts, noteScope, parseValueSource, valueChip, valuesInMarkdown, wireValues } from "./rich-content.js";

installEmbedActions();

const attachmentCache = imageCache(60);
function attachmentURL(id) {
  const pdf = id.endsWith(".pdf");
  const attachmentId = pdf ? id.slice(0, -4) : id;
  return attachmentCache(id, () => call("notes.attachment.get", { id: attachmentId })
    .then(result => ({ type: pdf ? "application/pdf" : "image/png", data: result.data })));
}

// MARK: Index

/** Excerpt without Markdown syntax. */
const plain = text => String(text).split(/\n+/).map(line => line.replace(/[#*_`>~]|\[( |x)\]|^\s*[-+]\s/g, "").trim()).filter(Boolean).join(" · ");

/** Notes help: the value-block syntax, with live examples. */
export function renderNotesHelp(app) {
  setPage("Values & formulas", "calc");
  const body = markdown(NOTES_HELP);
  body.classList.add("page-body", "notes-help-body");
  app.replaceChildren(el("main", { class: "page narrow notes-help" }, el("h1", { text: "Values & formulas in notes" }), body));
}

const NOTES_HELP = "Light grey blocks make a note live: change a value and everything that uses it updates. Type **@** in a note to add one, or write them yourself between double braces. Try the examples below; they're live.\n\n## Values you can change\n\n| Write | You get |\n| --- | --- |\n| `{{budget := 120}}` | A number: {{budget := 120}} |\n| `{{guests := 4 in 1..12}}` | A slider: {{guests := 4 in 1..12}} |\n| `{{vegan := yes}}` | A switch (1 on, 0 off): {{vegan := yes}} |\n| `{{size := medium in small=1, medium=1.5, large=2}}` | A choice: {{size := medium in small=1, medium=1.5, large=2}} |\n\n## Results\n\n| Write | You get |\n| --- | --- |\n| `{{budget / guests}}` | {{budget / guests}} |\n| `{{each = budget / guests as $}}` | A named result: {{each = budget / guests as $}} |\n| `{{each * size as $}}` | Uses the result above: {{each * size as $}} |\n| `{{if(vegan, 0, guests * 2) as int}}` | {{if(vegan, 0, guests * 2) as int}} eggs |\n\nAfter **as**, show a result as money (`$`, `\u20ac`, `\u00a3`), a percent (`%`), with set decimals (`0`, `0.0`, `0.00`) or with a unit (`kg`, `min`).\n\n## Formulas\n\nUse `+ - * / % ^` and parentheses, comparisons `< <= > >= == !=` (1 when true, 0 when false), `and`, `or`, `not(x)`, and `if(test, then, else)`. Functions: `round(x, digits)`, `ceil`, `floor`, `min`, `max`, `sum`, `avg`, `abs`, `sqrt`, `pow`, `clamp(x, low, high)`, `pct(part, whole)`, `log`, `ln` and `exp`, plus `pi`, `yes` and `no`.\n\n## Facts about the note\n\nEvery note offers these without writing anything:\n\n- `tasks` and `done` count its checklist: {{done}} of {{tasks}} done, {{done / tasks * 100 as %}}.\n- Each table column of numbers gives `<column>_sum`, `_avg`, `_min`, `_max` and `_count`.\n\n- [x] Try a slider\n- [ ] Add a value with @\n\n| Item | Cost |\n| --- | --- |\n| Flour | 4.50 |\n| Berries | 12.25 |\n\nThe table above adds up to {{cost_sum as $}}.\n\n## Calculators\n\nFor a block of inputs and rows, choose **Insert \u2192 Calculator**, then **Edit** it. Inputs can be numbers, sliders or switches, and rows can use any value in the note.\n\n```calculator\n{\"title\": \"Pancakes\", \"inputs\": [{\"id\": \"servings\", \"label\": \"Servings\", \"type\": \"slider\", \"value\": 4, \"min\": 1, \"max\": 12}], \"rows\": [{\"label\": \"Flour\", \"value\": \"servings * 50\", \"unit\": \"g\", \"decimals\": 0}, {\"label\": \"Eggs\", \"value\": \"ceil(servings / 2)\", \"decimals\": 0}]}\n```\n\nIf a block shows **?**, point at it to see why, for example a name that isn't defined yet.";

const SMART_PREF = "notesSmartCollections";
const smartCollections = () => { try { const list = JSON.parse(prefs.get(SMART_PREF, "[]")); return Array.isArray(list) ? list.slice(0, 12) : []; } catch { return []; } };

/** Makes a note from a template (built in, or a note tagged `template`). */
export async function noteFromTemplate(template) {
  // Its questions ({ask:Client}) first; Cancel makes nothing.
  const asked = await askTemplate(template, { title: template.name });
  if (asked === null) return null;
  const markdown = fillTemplate(asked, { title: template.name });
  const note = await bridge.browser("createNote", { kind: "classic", title: template.title ?? "", markdown });
  bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
  return note;
}

/** Your own templates: notes tagged `template`, by name. */
async function savedTemplates() {
  const notes = await call("notes.list").catch(() => []);
  return notes.filter(note => !note.trashed && note.kind === "classic" && (note.tags ?? []).includes("template"))
    .sort((a, b) => (a.title ?? "").localeCompare(b.title ?? ""));
}

export async function renderIndex(app) {
  // Notebook sync (if on): what your other Macs changed, merged as the Notebook opens.
  bridge.browser("noteHistory", { action: "pull" }).catch(() => {});
  setPage("Notebook", "note");
  let collection = "all";
  let smart = null;
  let redraws = 0;
  const selected = new Set();
  const segment = (id, label, extra = {}) => el("button", { type: "button", "data-collection": id, "aria-pressed": String(id === collection), onclick: () => choose(id, extra.rule ?? null) }, label);
  const collections = el("div", { class: "segmented notebook-collections", role: "group", "aria-label": "Notes to show" });
  const archive = segment("archive", "Archive");
  archive.hidden = true;
  function paintCollections() {
    collections.replaceChildren(...COLLECTIONS.map(([id, label]) => segment(id, label)), archive,
      ...smartCollections().map((entry, index) => {
        const button = segment(`smart:${index}`, entry.name, { rule: entry.filter });
        button.title = `${entry.filter} — right-click to remove`;
        button.addEventListener("contextmenu", event => {
          event.preventDefault();
          if (!confirm(`Remove the “${entry.name}” collection? Its notes stay.`)) return;
          prefs.set(SMART_PREF, JSON.stringify(smartCollections().filter((_, at) => at !== index)));
          if (collection === `smart:${index}`) collection = "all";
          paintCollections();
          load();
        });
        return button;
      }));
    for (const button of collections.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.collection === collection));
  }
  // Switching lists crossfades (a view transition, where Gecko has them).
  function choose(id, rule) {
    viewTransition(() => {
      collection = id;
      smart = rule;
      selected.clear();
      paintCollections();
      return load();
    });
  }
  const body = el("div", { class: "page narrow notes-index" });
  const filter = el("input", { type: "search", placeholder: "Filter notes (#tag, in:Folder, edited:7d)", "aria-label": "Filter notes", style: { minWidth: "260px" } });
  const saveFilter = el("button", { type: "button", class: "ghost", hidden: true, title: "Keep this filter as a collection", onclick: () => {
    const name = prompt("Name this collection", filter.value.trim().slice(0, 40));
    if (!name?.trim()) return;
    prefs.set(SMART_PREF, JSON.stringify([...smartCollections(), { name: name.trim().slice(0, 40), filter: filter.value.trim() }]));
    filter.value = "";
    saveFilter.hidden = true;
    choose(`smart:${smartCollections().length - 1}`, smartCollections().at(-1).filter);
  } }, "Save Filter");
  const moveStatus = el("span", { class: "muted", role: "status" });
  let lastMove = null;
  let moving = false;
  const undoMove = el("button", { type: "button", class: "ghost", hidden: true, onclick: () => undoIndexMove() }, "Undo");
  const templates = el("select", { class: "ghost", "aria-label": "New note from a template", onchange: async () => {
    const value = templates.value;
    templates.value = "";
    if (!value) return;
    if (value.startsWith("note:")) {
      const source = await call("notes.get", { id: value.slice(5) });
      return noteFromTemplate({ name: source.title, markdown: source.markdown });
    }
    const template = TEMPLATES.find(entry => entry.id === value);
    if (template) noteFromTemplate(template);
  } }, el("option", { value: "", text: "From Template…" }));
  savedTemplates().then(list => {
    templates.append(...TEMPLATES.map(template => el("option", { value: template.id, text: template.interactive ? `${template.name} (interactive)` : template.name })));
    if (list.length) templates.append(el("optgroup", { label: "Yours" }, list.map(note => el("option", { value: `note:${note.id}`, text: note.title }))));
  });
  // Bulk actions for the notes you ticked.
  const bulkCount = el("span", { class: "muted" });
  const bulkFolder = el("select", { "aria-label": "Move the selected notes to a folder", onchange: () => bulk("move", bulkFolder.value) });
  const bulkBar = el("div", { class: "notebook-bulk", role: "toolbar", "aria-label": "Selected notes", hidden: true },
    bulkCount, bulkFolder,
    el("button", { type: "button", class: "ghost", onclick: () => bulk("pin") }, "Pin"),
    el("button", { type: "button", class: "ghost", onclick: () => bulk("archive") }, "Archive"),
    el("button", { type: "button", class: "ghost danger", onclick: () => bulk("trash") }, "Move to Trash"),
    el("button", { type: "button", class: "ghost", onclick: () => { selected.clear(); load(); } }, "Done"));
  // ⌘K → New Note from Template… opens here with the templates ready.
  if (new URLSearchParams(location.search).get("templates")) requestAnimationFrame(() => { templates.focus(); try { templates.showPicker(); } catch {} });
  app.replaceChildren(
    bar("Notebook",
      filter, saveFilter,
      el("button", { onclick: () => createNote("classic") }, "New Note"),
      templates,
      el("button", { class: "ghost", onclick: () => createNote("canvas") }, "New Canvas"),
      el("button", { class: "ghost", title: "A canvas of sources, products and conclusions, with a Document view", onclick: () => createNote("research") }, "New Board"),
      el("button", { class: "ghost", onclick: newFolder }, "New Folder"),
      el("button", { class: "ghost", title: "How your notes link to each other", onclick: () => bridge.openTab("about:lima?view=graph") }, "Graph"),
      el("button", { class: "ghost", title: "Links to notes that don't exist", onclick: () => checkLinks() }, "Check Links"),
      moveStatus, undoMove),
    el("div", { class: "prism-rule" }),
    el("div", { class: "notebook-views" }, collections),
    bulkBar,
    body
  );
  paintCollections();

  async function createNote(kind) {
    const note = kind === "research" ? await call("research.create", { title: "Research" })
      : await bridge.browser("createNote", { kind, title: kind === "canvas" ? "Untitled Canvas" : "" });
    bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
  }

  async function newFolder() {
    const title = prompt("Folder name");
    if (title) { await bridge.browser("createFolder", { title }); load(); }
  }

  /** One undo for the last change made here: a move, a bulk action. */
  function remember(label, undo) {
    lastMove = { undo };
    undoMove.hidden = false;
    moveStatus.textContent = label;
  }

  async function moveInIndex(noteId, destination) {
    if (moving) return;
    moving = true;
    try {
      const before = await bridge.browser("noteLocation", { noteId });
      if (!before || before.guid === destination) return;
      await bridge.browser("moveNote", { noteId, folderGuid: destination, expectedGuid: before.guid });
      remember("Note moved", () => bridge.browser("moveNote", { noteId, folderGuid: before.guid, expectedGuid: destination }));
      load();
    } catch (error) { moveStatus.textContent = errorText(error); }
    finally { moving = false; }
  }

  async function moveFolder(guid, parentGuid) {
    try {
      const before = await bridge.browser("moveFolder", { guid, parentGuid });
      remember("Folder moved", () => bridge.browser("moveFolder", { guid, parentGuid: before.parentGuid }));
      load();
    } catch (error) { moveStatus.textContent = errorText(error); }
  }

  async function undoIndexMove() {
    if (!lastMove || moving) return;
    moving = true;
    try {
      await lastMove.undo();
      lastMove = null;
      undoMove.hidden = true;
      moveStatus.textContent = "Undone";
      load();
    } catch (error) { moveStatus.textContent = errorText(error); }
    finally { moving = false; }
  }

  async function bulk(action, value) {
    const ids = [...selected];
    if (!ids.length) return;
    const undo = [];
    try {
      for (const noteId of ids) {
        if (action === "move" && value) {
          const before = await bridge.browser("noteLocation", { noteId });
          if (!before || before.guid === value) continue;
          await bridge.browser("moveNote", { noteId, folderGuid: value, expectedGuid: before.guid });
          undo.push(() => bridge.browser("moveNote", { noteId, folderGuid: before.guid, expectedGuid: value }));
        } else if (action === "archive") {
          await bridge.browser("archiveNote", { noteId });
          undo.push(() => bridge.browser("unarchiveNote", { noteId }));
        } else if (action === "trash") {
          await bridge.browser("trashNote", { noteId });
          undo.push(() => bridge.browser("restoreNote", { noteId }));
        } else if (action === "pin") {
          await call("notes.apply", { id: noteId, edits: [{ setPinned: { _0: true } }], author: "user" });
          undo.push(() => call("notes.apply", { id: noteId, edits: [{ setPinned: { _0: false } }], author: "user" }));
        }
      }
      const words = { move: "moved", archive: "archived", trash: "moved to the trash", pin: "pinned" }[action];
      remember(`${undo.length} ${undo.length === 1 ? "note" : "notes"} ${words}`, async () => { for (const step of undo.reverse()) await step(); });
    } catch (error) { moveStatus.textContent = errorText(error); }
    selected.clear();
    load();
  }

  /** A change to one note, then a redraw; a failure is said, not lost. */
  async function change(run) {
    try { await run(); moveStatus.textContent = ""; } catch (error) { moveStatus.textContent = errorText(error); }
    load();
  }

  async function checkLinks() {
    let broken = [];
    try { broken = await call("notes.brokenLinks", {}); } catch (error) { moveStatus.textContent = errorText(error); return; }
    const list = el("ul", { class: "list" });
    const section = el("section", { class: "folder broken-links" }, el("h3", {}, "Links to missing notes", el("span", { class: "count", text: String(broken.length) })), list);
    if (!broken.length) list.append(el("li", { class: "muted", text: "Every [[link]] names a note that exists." }));
    for (const item of broken) {
      list.append(el("li", {},
        el("span", { class: "grow" }, el("strong", { text: `[[${item.target}]]` }), " in ",
          el("a", { href: "#", text: item.noteTitle || "Untitled", onclick: event => { event.preventDefault(); bridge.openTab(`about:lima?note=${encodeURIComponent(item.noteId)}`); } })),
        item.suggestion ? el("button", { type: "button", class: "ghost", onclick: async () => {
          const note = await call("notes.get", { id: item.noteId });
          const markdown = retargetLink(note.markdown, item.target, item.suggestion);
          await call("notes.apply", { id: note.id, baseRevision: note.revision, author: "user", edits: [{ setMarkdown: { _0: markdown } }] });
          moveStatus.textContent = `Now links to “${item.suggestion}”`;
          checkLinks();
        } }, `Link to “${item.suggestion}”`) : null,
        el("button", { type: "button", class: "ghost", onclick: async () => {
          const made = await bridge.browser("createNote", { kind: "classic", title: item.target });
          bridge.openTab(`about:lima?note=${encodeURIComponent(made.id)}`);
          checkLinks();
        } }, "Create Note")));
    }
    body.querySelector(".broken-links")?.remove();
    body.prepend(section);
  }

  // Rows on screen by note id, so a note saved elsewhere updates its own
  // row instead of the whole list being rebuilt.
  let rowsById = new Map();
  let lastRule = null;
  async function load() {
    const redraw = ++redraws;
    const rendered = new Map();
    try {
      const [tree, notes] = await Promise.all([bridge.browser("noteFolders"), call("notes.list")]);
      if (redraw !== redraws) return;
      archive.hidden = collection !== "archive" && !notes.some(note => note.archived) && !tree.folders.some(folder => folder.archived && folder.notes.length);
      const byId = new Map(notes.map(n => [n.id, n]));
      const typed = parseFilter(filter.value);
      const rule = smart ? { ...parseFilter(smart), ...typed, query: [parseFilter(smart).query, typed.query].filter(Boolean).join(" ") || undefined } : typed;
      const q = (rule.query ?? "").toLowerCase();
      saveFilter.hidden = !filter.value.trim();
      // Full text: notes whose content matches, from Lima's search index.
      const found = q ? new Set((await call("search.query", { query: q, limit: 200 }).catch(() => ({ results: [] }))).results
        .filter(result => result.source === "note").map(result => result.action?.payload?.id)) : null;
      if (redraw !== redraws) return;
      const structured = rule.tag || rule.folder || rule.days || rule.pinned || rule.favorite;
      lastRule = { q, structured: !!structured };
      const match = (n, folderPath) => {
        const summary = byId.get(n.id);
        if (structured && !matchesSmart({ ...rule, query: "" }, { summary, folderPath, tags: summary?.tags ?? [] })) return false;
        return !q || n.title.toLowerCase().includes(q) || (summary?.excerpt ?? "").toLowerCase().includes(q) || found.has(n.id);
      };
      const content = [];
      const narrowed = collection !== "all" && collection !== "folders";
      const listCollection = collection.startsWith("smart:") ? "all" : collection;
      const folderChoices = tree.folders.filter(folder => !folder.archived).sort((a, b) => (a.path ?? "").localeCompare(b.path ?? ""));
      bulkFolder.replaceChildren(el("option", { value: "", text: "Move to…" }), ...folderChoices.map(folder => el("option", { value: folder.guid, text: folder.path ?? folder.title })));
      // Folders in path order, so a folder's folders sit under it.
      const ordered = [...tree.folders].sort((a, b) => (a.guid === tree.defaultGuid ? -1 : b.guid === tree.defaultGuid ? 1 : (a.path ?? "").localeCompare(b.path ?? "")));
      for (const folder of ordered) {
        if (listCollection === "folders" && folder.guid === tree.defaultGuid) continue;
        if (listCollection === "inbox" && folder.guid !== tree.defaultGuid) continue;
        if ((q || structured) && folder.archived && collection !== "archive") continue;
        const folderPath = (folder.path ?? "").replace(/^Notes \/ ?/, "").replace(/ \/ /g, "/");
        // A folder whose name matches shows all of its notes.
        const named = q && !structured && folder.title.toLowerCase().includes(q) ? folder.notes : folder.notes.filter(entry => match(entry, folderPath));
        const rows = sortNotes(named.filter(entry => showsNote({ collection: listCollection, summary: byId.get(entry.id),
          folder: { archived: folder.archived, isDefault: folder.guid === tree.defaultGuid } }))
          .map(entry => ({ ...entry, modifiedAt: byId.get(entry.id)?.modifiedAt, pinned: byId.get(entry.id)?.pinned })), { collection: listCollection });
        // An empty folder is somewhere to put notes, except in a narrower view.
        if (!rows.length && (q || structured || narrowed || folder.archived)) continue;
        const list = el("ul", { class: "list" });
        for (const entry of rows) {
          const summary = byId.get(entry.id);
          const tick = el("input", { type: "checkbox", class: "note-select", "aria-label": `Select ${entry.title || "Untitled"}`, checked: selected.has(entry.id),
            onclick: event => event.stopPropagation(),
            onchange: () => { if (tick.checked) selected.add(entry.id); else selected.delete(entry.id); paintBulk(); } });
          const titleNode = el("strong", { text: entry.title || "Untitled" });
          const excerptNode = el("span", { class: "muted", text: summary?.secured ? "Locked" : summary ? plain(summary.excerpt).slice(0, 90) : "(content unavailable)" });
          const timeNode = summary ? el("span", { class: "muted", text: relativeTime(summary.modifiedAt) }) : null;
          const row = el("li", {
            class: `clickable${selected.has(entry.id) ? " selected" : ""}`, draggable: "true", "data-note-id": entry.id,
            ondragstart: e => {
              const ids = selected.has(entry.id) ? [...selected] : [entry.id];
              e.dataTransfer.setData("text/lima-note", ids.join(","));
            },
            onclick: event => {
              // ⌘-click picks notes for a bulk action.
              if (event.metaKey || event.shiftKey) { event.preventDefault(); tick.checked = !tick.checked; tick.dispatchEvent(new Event("change")); return; }
              bridge.openTab(`about:lima?note=${encodeURIComponent(entry.id)}`);
            },
          },
            tick,
            el("img", { src: `resource://lima-ui/icons/${summary?.secured ? "lock" : "note"}.svg`, width: 16, height: 16, alt: summary?.secured ? "Locked" : "" }),
            el("span", { class: "grow" }, titleNode, " ", excerptNode,
              ...(summary?.tags ?? []).filter(tag => !["daily", "research"].includes(tag)).slice(0, 4).map(tag => el("button", { type: "button", class: "note-tag-chip",
                onclick: event => { event.stopPropagation(); filter.value = `#${tag}`; load(); } }, `#${tag}`))),
            summary?.kind === "canvas" ? el("span", { class: "badge", text: "canvas" }) : null,
            timeNode,
            el("button", { class: "ghost icon-only", "aria-pressed": String(!!summary?.pinned), title: summary?.pinned ? "Unpin" : "Pin to the top", "aria-label": summary?.pinned ? "Unpin" : "Pin to the top", onclick: e => {
              e.stopPropagation();
              change(() => call("notes.apply", { id: entry.id, edits: [{ setPinned: { _0: !summary?.pinned } }], author: "user" }));
            } }, icon("pin")),
            el("button", { class: "ghost", "aria-pressed": String(!!summary?.favorite), title: "Favorite", onclick: e => {
              e.stopPropagation();
              change(() => call("notes.apply", { id: entry.id, edits: [{ setFavorite: { _0: !summary?.favorite } }], author: "user" }));
            } }, summary?.favorite ? "★" : "☆"),
            el("button", { class: "ghost danger icon-only", title: "Move to trash", "aria-label": "Move to trash", onclick: async e => {
              e.stopPropagation();
              await bridge.browser("trashNote", { noteId: entry.id });
              remember("Moved to the trash", () => bridge.browser("restoreNote", { noteId: entry.id }));
              load();
            } }, icon("trash")));
          list.append(row);
          if (summary) rendered.set(entry.id, { row, titleNode, excerptNode, timeNode, summary });
        }
        // A new Notebook says how to start; an empty folder in a full one is somewhere to drag notes.
        const anyNotes = tree.folders.some(item => item.notes.length);
        if (!rows.length) list.append(anyNotes ? el("li", { class: "muted", text: "No notes. Drag a note here." })
          : el("li", { class: "muted notebook-first" }, "No notes yet. ⌥⌘N writes one, ⌥⌘S saves the page you're on. ",
            el("button", { type: "button", onclick: () => createNote("classic").catch(error => alert(errorText(error))) }, "New Note")));
        const depth = folder.guid === tree.defaultGuid ? 0 : Math.max(0, (folder.path ?? "").split(" / ").length - 2);
        const heading = el("h3", { draggable: folder.guid === tree.defaultGuid || folder.archived ? null : "true",
          ondragstart: event => event.dataTransfer.setData("text/lima-folder", folder.guid) },
          folder.guid === tree.defaultGuid ? "Inbox" : folder.title, el("span", { class: "count", text: String(rows.length) }));
        content.push(el("section", {
          class: "folder", style: depth ? { marginInlineStart: `${depth * 20}px` } : null,
          ondragover: e => e.preventDefault(),
          ondrop: async e => {
            const ids = e.dataTransfer.getData("text/lima-note");
            const moved = e.dataTransfer.getData("text/lima-folder");
            if (ids) {
              e.preventDefault();
              const list = ids.split(",").filter(Boolean);
              if (list.length === 1) moveInIndex(list[0], folder.guid);
              else { selected.clear(); list.forEach(id => selected.add(id)); bulk("move", folder.guid); }
            } else if (moved && moved !== folder.guid) { e.preventDefault(); moveFolder(moved, folder.guid); }
          },
        }, heading, list));
      }
      const trashed = collection === "trash" ? notes.filter(n => n.trashed && match(n, "")) : [];
      if (collection === "trash") {
        content.push(el("section", { class: "folder" }, el("h3", {}, "Trash",
          trashed.length ? el("button", { type: "button", class: "ghost danger", style: { marginInlineStart: "auto" }, onclick: async () => {
            if (!confirm(`Permanently delete ${trashed.length} ${trashed.length === 1 ? "note" : "notes"} in the trash? This can't be undone.`)) return;
            for (const n of trashed) await call("notes.purge", { id: n.id }).catch(() => {});
            load();
          } }, "Empty Trash") : null),
          el("ul", { class: "list" }, trashed.length ? trashed.map(n => el("li", {},
            el("span", { class: "grow muted", text: n.title }),
            el("span", { class: "muted", text: `trashed ${relativeTime(n.modifiedAt)}` }),
            el("button", { onclick: async () => { await bridge.browser("restoreNote", { noteId: n.id }); load(); } }, "Restore"),
            el("button", { class: "danger", onclick: async () => {
              if (confirm(`Permanently delete “${n.title}”? This cannot be undone.`)) { await call("notes.purge", { id: n.id }); load(); }
            } }, "Delete forever"))) : [el("li", { class: "muted", text: "The trash is empty." })])));
      }
      if (!content.length) content.push(el("p", { class: "muted", text: q || structured ? "No notes match." : "No notes here yet." }));
      const broken = body.querySelector(".broken-links");
      body.replaceChildren(...(broken ? [broken] : []), ...content);
      rowsById = rendered;
      paintBulk();
    } catch (error) {
      if (redraw !== redraws) return;
      body.replaceChildren(el("p", { class: "error", text: errorText(error) }));
    }
  }
  function paintBulk() {
    bulkBar.hidden = !selected.size;
    bulkCount.textContent = `${selected.size} selected`;
  }

  let filterTimer;
  filter.addEventListener("input", () => { clearTimeout(filterTimer); filterTimer = setTimeout(load, 160); });
  const keydown = event => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z" &&
        lastMove && !event.target.closest?.("input, textarea, [contenteditable]")) {
      event.preventDefault();
      undoIndexMove();
    }
    if (event.key === "Escape" && selected.size) { selected.clear(); load(); }
  };
  document.addEventListener("keydown", keydown);
  // A burst of changes (autosave, a bulk move) reloads once.
  let reloadTimer = 0;
  const reloadSoon = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(load, 120); };
  /** A note saved with the same place in the list: only its row changes. */
  const patchRow = note => {
    const shown = note?.id && rowsById.get(note.id);
    if (!shown || collection === "recent" || lastRule?.q || lastRule?.structured || note.trashedAt || note.archived) return false;
    const was = shown.summary;
    const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    if (!same(was.pinned, note.pinned) || !same(was.favorite, note.favorite) || !same(was.tags, note.tags) || !!was.secured !== !!note.secured
      || was.kind !== note.kind) return false;
    shown.titleNode.textContent = note.title || "Untitled";
    shown.excerptNode.textContent = note.secured ? "Locked" : plain(String(note.markdown ?? "")).slice(0, 90);
    if (shown.timeNode && note.modifiedAt) shown.timeNode.textContent = relativeTime(note.modifiedAt);
    shown.summary = { ...was, title: note.title, modifiedAt: note.modifiedAt ?? was.modifiedAt };
    return true;
  };
  const off = onEvent(m => {
    if (m.event === "notes.changed" && patchRow(m.data)) return;
    if (["notes.changed", "notes.deleted", "notes.bookmarks"].includes(m.event)) reloadSoon();
  });
  // ⌘O: go to a note by name (note-panels.js).
  const stopSwitcher = switcherKey();
  window.addEventListener("pagehide", () => { off(); stopSwitcher(); document.removeEventListener("keydown", keydown); }, { once: true });
  load();
}

/** `[[old]]` → `[[new]]` outside code (the runtime's NoteRelations.retarget). */
export function retargetLink(markdown, from, to) {
  const pattern = new RegExp(`\\[\\[\\s*${from.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\]\\]`, "gi");
  let fence = false;
  return String(markdown).split("\n").map(line => {
    if (/^\s*```/.test(line)) { fence = !fence; return line; }
    return fence ? line : line.replace(pattern, () => `[[${to}]]`);
  }).join("\n");
}

// MARK: Note tab

// Image comparisons show note attachments.
renderers.attachment = id => attachmentURL(id);

// Linked values ({{x := from "Other note"}}) read the other note's values.
linkedValues.resolve = async (title, name) => {
  const notes = await call("notes.list");
  const wanted = title.trim().toLowerCase();
  const match = notes.find(entry => !entry.trashed && (entry.title ?? "").trim().toLowerCase() === wanted);
  if (!match) return NaN;
  const other = await call("notes.get", { id: match.id });
  return valuesInMarkdown(other.markdown ?? "")[name] ?? NaN;
};

export async function renderNote(app, id) {
  let note;
  // The editor's library loads while the note is read.
  const structured = structuredEditorOn();
  if (structured) loadProseMirror().catch(() => {});
  try {
    note = await call("notes.get", { id });
  } catch (error) {
    setPage("Missing note", "note");
    app.replaceChildren(el("div", { class: "page narrow" }, el("p", { class: "error", text: `This note is not available: ${errorText(error)}` })));
    return;
  }
  if (note.kind === "canvas") return (note.tags ?? []).includes("research") ? renderResearch(app, note) : renderCanvas(app, note);
  // A locked note opens with Touch ID or your Mac's password.
  if (note.secured) {
    const opened = await lockedNote(app, note);
    if (!opened) return;
    note = opened;
    await loadProseMirror();
    return renderStructured(app, note, { placement, trashedNotice, relatedSection, backlinksSection, attachments: attachmentURL, dateLine, KINDS,
      valueProblem, encodeImage, downloadExport, shareNote, renderNote });
  }
  if (structured) {
    try {
      return await renderStructured(app, note, { placement, trashedNotice, relatedSection, backlinksSection, attachments: attachmentURL, dateLine, KINDS,
        valueProblem, encodeImage, downloadExport, shareNote, renderNote });
    } catch (error) {
      // The classic editor still opens the note; say why.
      console.error("[lima] new editor", error);
      await renderClassic(app, note);
      app.querySelector(".page-wrap")?.prepend(el("div", { class: "notice warn", role: "status",
        text: `The new editor couldn't open this note, so it opened in the classic editor. ${errorText(error)}` }));
      return;
    }
  }
  return renderClassic(app, note);
}

/** The lock screen of a locked note; resolves with the note once opened. */
function lockedNote(app, note) {
  setPage(note.title || "Locked note", "lock");
  return new Promise(resolve => {
    const status = el("p", { class: "muted", role: "status" });
    const open = el("button", { class: "primary", onclick: async () => {
      open.disabled = true;
      status.textContent = "Waiting for Touch ID or your password…";
      try { resolve(await call("notes.open", { id: note.id, frame: { x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight } })); }
      catch (error) { status.textContent = /stayed locked/.test(errorText(error)) ? "The note stayed locked." : errorText(error); open.disabled = false; }
    } }, "Open with Touch ID or Password");
    app.replaceChildren(el("div", { class: "page narrow note-locked" },
      el("div", { class: "note-locked-card" }, icon("lock"), el("h1", { text: note.title || "Locked note" }),
        el("p", { class: "muted", text: "This note is locked. Its text is encrypted with its own key and stays out of search and connected apps." }),
        open, status)));
    open.focus();
  });
}

function trashedNotice(note, rerender) {
  if (!note.trashedAt) return null;
  return el("div", { class: "notice warn" }, "This note is in the trash. ",
    el("button", { onclick: async () => { await bridge.browser("restoreNote", { noteId: note.id }); rerender(); } }, "Restore"));
}

/** A bookmark move and its inverse use the same authoritative folder tree. */
function placement(noteId, status, onLocation = () => {}) {
  const path = el("span", { class: "muted", text: "Notebook" });
  const directories = el("select", { "aria-label": "Move note to folder", hidden: true });
  let lastMove = null;
  let revision = 0;
  let busy = false;
  const undoButton = el("button", { type: "button", class: "ghost", hidden: true, onclick: () => undo() }, "Undo move");
  // A folder Lima suggests from where you file notes (on-device learning,
  // when it's on). It moves the note only when you click it.
  const suggestion = el("button", { type: "button", class: "ghost note-folder-suggested", hidden: true, title: "Suggested from where you file notes" });
  const suggest = async current => {
    const found = await call("learning.noteSuggestions", { noteId, folder: current?.path ?? "" }).catch(() => null);
    const name = found?.folder?.name;
    const tree = name ? await bridge.browser("noteFolders").catch(() => null) : null;
    const target = tree?.folders?.find(folder => (folder.path ?? folder.title) === name && folder.guid !== current?.guid);
    suggestion.hidden = !target;
    if (!target) return;
    suggestion.textContent = `Move to ${name}?`;
    suggestion.onclick = () => { suggestion.hidden = true; change(before => bridge.browser("moveNote", { noteId, folderGuid: target.guid, expectedGuid: before.guid })); };
  };
  let suggested = false;
  const refresh = async () => {
    const snapshot = ++revision;
    const current = await bridge.browser("noteLocation", { noteId });
    if (snapshot !== revision) return current;
    path.textContent = current?.path ?? "Notebook";
    moveButton.hidden = !current;
    undoButton.hidden = !lastMove || lastMove.after !== current?.guid;
    if (current) onLocation(current);
    if (current && !suggested) { suggested = true; suggest(current); }
    return current;
  };
  const attempt = async run => {
    if (busy) return;
    busy = true;
    try { await run(); } catch (error) { status.textContent = errorText(error); }
    finally { busy = false; }
  };
  const change = run => attempt(async () => {
    const before = await refresh();
    if (!before) return;
    await run(before);
    const after = await refresh();
    if (after && before.guid !== after.guid) {
      lastMove = { before: before.guid, after: after.guid };
      undoButton.hidden = false;
      suggestion.hidden = true;
      status.textContent = after.archived ? "Note archived" : `Note moved to ${after.path}`;
      // Where you file notes teaches on-device learning, when it's on.
      if (!after.archived && after.path) call("learning.record", { kind: "noteFiled", noteId, folder: after.path }).catch(() => {});
    }
  });
  const undo = (keyboard = false) => {
    if (!lastMove || undoButton.hidden || busy || (keyboard && lastMove.interveningEdit)) return false;
    attempt(async () => {
      const { before, after } = lastMove;
      await bridge.browser("moveNote", { noteId, folderGuid: before, expectedGuid: after });
      lastMove = null;
      await refresh();
      status.textContent = "Note move undone";
    });
    return true;
  };
  directories.addEventListener("change", () => {
    const folderGuid = directories.value;
    directories.hidden = true;
    moveButton.focus();
    if (folderGuid) change(before => bridge.browser("moveNote", { noteId, folderGuid, expectedGuid: before.guid }));
  });
  const moveButton = el("button", { type: "button", class: "ghost", onclick: () => attempt(async () => {
    const [current, tree] = await Promise.all([refresh(), bridge.browser("noteFolders")]);
    directories.replaceChildren(el("option", { value: "", text: "Choose a folder…" }),
      tree.folders.filter(folder => folder.guid !== current?.guid).map(folder =>
        el("option", { value: folder.guid, text: folder.path ?? folder.title })));
    directories.hidden = false;
    directories.focus();
  }) }, "Move");
  const node = el("div", { class: "note-placement" }, path, moveButton, directories, undoButton, suggestion);
  const off = onEvent(({ event }) => { if (event === "notes.bookmarks" && node.isConnected) refresh().catch(() => {}); });
  window.addEventListener("pagehide", off, { once: true });
  refresh().catch(error => { status.textContent = errorText(error); });
  return { node, change, undo, noteEdited() { if (lastMove) lastMove.interveningEdit = true; } };
}

/* Choosing a kind opens a small form in the picker; Insert turns it into
 * the block's Markdown ({{…}}) and checks it before it goes in. */
const KINDS = {
  number: { label: "Number", detail: "a value you can change", fields: [["name", "Name", "budget"], ["value", "Value", "120"]],
    source: f => `${f.name} := ${f.value}` },
  slider: { label: "Slider", detail: "a number on a range", fields: [["name", "Name", "guests"], ["value", "Value", "4"], ["min", "From", "1"], ["max", "To", "12"], ["step", "Step", "1"]],
    source: f => `${f.name} := ${f.value} in ${f.min}..${f.max}${f.step && Number(f.step) !== 1 ? ` step ${f.step}` : ""}` },
  toggle: { label: "Switch", detail: "on (1) or off (0)", fields: [["name", "Name", "vegan"], ["value", "On", "", "checkbox"]],
    source: f => `${f.name} := ${f.value ? "yes" : "no"}` },
  choice: { label: "Choice", detail: "named options, each a number", fields: [["name", "Name", "size"], ["options", "Options", "small=1, medium=1.5, large=2"]],
    source: f => `${f.name} := ${(f.options.split(",")[0] ?? "").split("=")[0].trim()} in ${f.options}` },
  date: { label: "Date", detail: "a day you can change", fields: [["name", "Name", "trip"], ["value", "Date", "", "date"]],
    source: f => `${f.name} := ${f.value}` },
  button: { label: "Button", detail: "sets a value when pressed", fields: [["label", "Label", "Reset guests"], ["target", "Sets", "guests"], ["formula", "To", "4"]],
    source: f => `button "${f.label.replace(/"/g, "'")}": ${f.target} = ${f.formula}` },
  live: { label: "Live value", detail: "a number from a website, on request", fields: [["name", "Name", "rate"], ["url", "JSON address (https)", "https://api.example.com/rates.json"], ["path", "Number at", "rates.EUR"]],
    source: f => `${f.name} := live "${f.url}"${f.path ? ` at ${f.path}` : ""}` },
  linked: { label: "Linked value", detail: "a value from another note", fields: [["name", "Value name", "budget"], ["note", "From note", "Trip plan"]],
    source: f => `${f.name} := from "${f.note.replace(/"/g, "'")}"` },
  formula: { label: "Formula", detail: "computed from values", fields: [["formula", "Formula", "budget / guests"], ["name", "Name (optional)", "each"], ["format", "Show as (optional)", "$, %, 0.0 or a unit"]],
    source: f => `${f.name ? `${f.name} = ` : ""}${f.formula}${f.format ? ` as ${f.format}` : ""}` },
};

/** Why a value block's form can't be inserted yet, in words, or "". */
function valueProblem(kind, values, parsed, names) {
  if (kind === "button") {
    if (parsed.kind !== "button") return "Give it a label, the value it sets (a name in this note) and a formula.";
  } else if (kind === "live") {
    if (parsed.kind !== "live") return "Give it a name, an https address that returns JSON, and where the number is (like rates.EUR).";
  } else if (kind === "linked") {
    if (parsed.kind !== "linked") return "Give the value's name (letters, digits and _) and the other note's title.";
  } else if (kind !== "formula" && (parsed.kind !== (kind === "toggle" ? "toggle" : kind) || !parsed.name)) {
    return kind === "choice" ? "Give it a name and two or more options written as name=number."
      : kind === "date" ? "Give it a name (letters, digits and _) and pick a date." : "Give it a name (letters, digits and _) and numbers.";
  } else if (kind === "formula") {
    if (values.name && !/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(values.name)) return "A name uses letters, digits and _.";
    else if (parsed.kind !== "result" || parsed.format !== values.format) return "Show as takes $, €, £, %, 0, 0.0, 0.00 or a short unit.";
    else {
      // Only the shape is checked here: names defined later in the note are fine.
      const stand = Object.fromEntries((parsed.formula.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map(name => [name, 1]));
      try { evaluateFormula(parsed.formula, stand); }
      catch (reason) { if (!/isn't a number/.test(reason.message)) return reason.message; }
    }
  } else if (kind !== "button" && kind !== "live" && names.includes(parsed.name)) return `“${parsed.name}” is already used in this note.`;
  return "";
}

async function encodeImage(file) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    let scale = Math.min(1, 2400 / Math.max(image.width, image.height));
    const context = canvas.getContext("2d");
    for (let attempt = 0; attempt < 8; attempt++, scale *= 0.75) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/png").split(",")[1];
      // The bridge accepts a 4 MiB JSON frame, including base64 and metadata.
      if (data && data.length < 3_900_000) return data;
    }
    throw new Error("This image is too large to attach.");
  } finally { image.close(); }
}

/* Export: Markdown keeps every live block as source (it reopens live in
 * Lima); HTML is a snapshot with today's values and no scripts. */
function downloadExport(heading, format, { markdown, body }) {
  const name = (heading || "Untitled").replace(/[\\/:*?"<>|]+/g, "-");
  let blob;
  if (format === "md") blob = new Blob([`# ${heading || "Untitled"}\n\n${markdown()}\n`], { type: "text/markdown" });
  else if (format === "txt") blob = new Blob([`${heading || "Untitled"}\n\n${body.innerText}\n`], { type: "text/plain" });
  else {
    const copy = body.cloneNode(true);
    // Controls stay behind; table formulas export their results.
    for (const node of copy.querySelectorAll(".artifact-actions, .artifact-menu, button.note-value-button, .resize, .fold-toggle, .code-tools, .cell-formula-source, .block-handle")) node.remove();
    for (const node of copy.querySelectorAll(".folded-away")) node.classList.remove("folded-away");
    for (const input of copy.querySelectorAll("input, select, textarea")) {
      const value = input.type === "checkbox" ? (input.checked ? "☑" : "☐") : input.localName === "select" ? input.selectedOptions?.[0]?.textContent ?? "" : input.value;
      input.replaceWith(document.createTextNode(value));
    }
    for (const node of copy.querySelectorAll("[contenteditable]")) node.removeAttribute("contenteditable");
    const escape = text => text.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(heading || "Untitled")}</title>
<style>body{font:16px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#222}.note-value{padding:1px 6px;border-radius:6px;background:#eee;font-weight:600}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 8px}figure{margin:16px 0;padding:12px;border:1px solid #ddd;border-radius:10px}img{max-width:100%}</style></head>
<body><h1>${escape(heading || "Untitled")}</h1>${copy.innerHTML}<p style="color:#888;font-size:12px">Exported from Lima ${escape(new Date().toLocaleString())}</p></body></html>`;
    blob = new Blob([html], { type: "text/html" });
  }
  const link = el("a", { href: URL.createObjectURL(blob), download: `${name}.${format}` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

/* Share…: the share sheet (ui/note-share.js): a link that carries the note
 * itself (compressed, after the #, which browsers never send to a server),
 * PDF, Markdown and HTML files, macOS Share and rich-text Copy. */
async function shareNote(current, status, options = {}) {
  const notebook = options.notebook ?? (async (action, details) => {
    const result = await bridge.browser("notebook", { action, ...details });
    if (action === "pdf") status.textContent = `Exported ${result?.name ?? "PDF"} to Downloads`;
  });
  openShareSheet({ current, status, downloadExport, notebook, note: options.note ?? null, body: options.body ?? null, removeLock: options.removeLock ?? null });
}

// MARK: Page (OneNote-style): title, date, and a WYSIWYG body that
// round-trips to the encrypted Markdown store.

export function toMarkdown(root) {
  const out = [];
  const inline = node => {
    let text = "";
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) { text += child.textContent.replace(/\u00a0/g, " ").replace(/\u200b/g, ""); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.localName;
      if (tag === "ul" || tag === "ol" || (tag === "input" && child.type === "checkbox")) continue;
      const inner = inline(child);
      if (tag === "br") text += "\n";
      else if (tag === "strong" || tag === "b") text += inner.trim() ? `**${inner}**` : inner;
      else if (tag === "em" || tag === "i") text += inner.trim() ? `*${inner}*` : inner;
      else if (tag === "code") text += `\`${child.textContent}\``;
      else if (tag === "s" || tag === "del" || tag === "strike") text += `~~${inner}~~`;
      else if (tag === "a" && child.classList.contains("note-link")) text += `[[${child.dataset.noteTitle ?? child.textContent}]]`;
      else if (tag === "a") text += `[${inner}](${linkTarget(child.getAttribute("href"))})`;
      else if (child.classList?.contains("note-value")) text += `{{${child.dataset.valueSource ?? ""}}}`;
      else if (tag === "img") text += `![${child.alt ?? ""}${child.dataset.width ? `|${child.dataset.width}` : ""}](${child.dataset.src ?? child.getAttribute("src") ?? ""})`;
      else text += inner;
    }
    return text;
  };
  const list = (node, depth) => {
    let n = 1;
    for (const li of node.children) {
      if (li.localName === "ul" || li.localName === "ol") { list(li, depth + 1); continue; }
      if (li.localName !== "li") continue;
      const box = li.querySelector(":scope > input[type=checkbox]");
      if (!inline(li).replace(/\u200b/g, "").trim() && !li.querySelector("ul, ol")) continue; // empty rows aren't saved
      const marker = node.localName === "ol" ? `${n++}.` : "-";
      out.push(`${"  ".repeat(depth)}${marker} ${box ? `[${box.checked ? "x" : " "}] ` : ""}${inline(li).trim()}`);
      for (const nested of li.querySelectorAll(":scope > ul, :scope > ol")) list(nested, depth + 1);
    }
  };
  const block = node => {
    if (node.nodeType === Node.TEXT_NODE) { if (node.textContent.trim()) out.push(node.textContent.trim(), ""); return; }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.dataset.noteEmbed) { out.push("::embed " + node.dataset.noteEmbed, ""); return; }
    if (node.dataset.artifact) { out.push("```" + node.dataset.artifact, node.dataset.artifactSource, "```", ""); return; }
    if (node.classList.contains("note-columns")) {
      out.push(":::columns");
      [...node.querySelectorAll(":scope > .note-column")].slice(0, 3).forEach((column, index) => {
        if (index) out.push(":::column");
        const text = toMarkdown(column).trim();
        if (text) out.push(text);
      });
      out.push(":::end", "");
      return;
    }
    const tag = node.localName;
    if (/^h[1-6]$/.test(tag)) out.push(`${"#".repeat(Number(tag[1]))} ${inline(node).trim()}`, "");
    else if (tag === "ul" || tag === "ol") { list(node, 0); out.push(""); }
    else if (tag === "pre") out.push("```", node.textContent.replace(/\n$/, ""), "```", "");
    else if (tag === "blockquote") out.push(...inline(node).trim().split("\n").map(l => `> ${l}`), "");
    else if (tag === "hr") out.push("---", "");
    else if (tag === "table") {
      const rows = [...node.querySelectorAll("tr")].map(tr => [...tr.children].map(c => inline(c).trim().replace(/\n+/g, " ").replace(/\|/g, "\\|")));
      if (rows.length) {
        const rules = [...node.rows[0].cells].map(cell => ({ right: "---:", center: ":---:" }[cell.style.textAlign] ?? "---"));
        out.push(`| ${rows[0].join(" | ")} |`, `| ${rules.join(" | ")} |`, ...rows.slice(1).map(r => `| ${r.join(" | ")} |`), "");
      }
    } else if (tag === "div" && node.classList.contains("md")) { for (const child of node.childNodes) block(child); }
    else {
      const text = inline(node);
      if (text.trim()) out.push(text.trim(), "");
      else if (out.length && out.at(-1) !== "") out.push("");
    }
  };
  for (const child of root.childNodes) block(child);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

const dateLine = ms => new Date(ms).toLocaleString([], { weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

async function renderClassic(app, note) {
  let dirty = false;
  let editGeneration = 0;
  let editedTitle = false;
  let saving = Promise.resolve();
  let conflicted = false;
  let selectionRange;
  const status = el("span", { class: "page-status", role: "status" });
  const recover = el("button", { class: "ghost", hidden: true, onclick: saveCopy }, "Save a copy");
  const title = el("input", { class: "page-title", value: note.title === "Untitled" ? "" : note.title, placeholder: "Untitled", "aria-label": "Title" });
  const body = el("div", { class: "page-body", contenteditable: "true", spellcheck: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Page", "data-placeholder": "Start writing…" });
  const selectBody = () => {
    const selection = getSelection();
    if (document.activeElement !== body) body.focus();
    if (body.contains(selection.anchorNode)) return;
    if (selectionRange && body.contains(selectionRange.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(selectionRange);
    }
  };
  const tool = (iconOrText, label, fn) => el("button", { class: "fmt", title: label, "aria-label": label,
    onmousedown: event => event.preventDefault(),
    onclick: () => { selectBody(); fn(); markDirty(); } },
    typeof iconOrText === "string" && iconOrText.length < 3 ? el("span", { text: iconOrText }) : iconOrText);
  const exec = (command, value) => () => document.execCommand(command, false, value);
  const addRow = tool("+ Row", "Add row below", () => extendTable("row"));
  const addColumn = tool("+ Column", "Add column after", () => extendTable("column"));
  const removeRow = tool("− Row", "Delete this row", () => shrinkTable("row"));
  const removeColumn = tool("− Column", "Delete this column", () => shrinkTable("column"));
  const removeTable = tool(icon("trash"), "Delete table", () => shrinkTable("table"));
  const tableTools = [addRow, addColumn, removeRow, removeColumn, removeTable];
  const setTableTools = enabled => { for (const button of tableTools) button.hidden = button.disabled = !enabled; };
  setTableTools(false);
  // One style menu instead of three heading buttons.
  const styles = [["p", "Text"], ["h1", "Heading"], ["h2", "Subheading"], ["h3", "Small heading"]];
  const styleSelect = el("select", { class: "fmt-select fmt-style", title: "Text style", "aria-label": "Text style",
    onmousedown: () => { rememberSelection(); },
    onchange: () => { selectBody(); document.execCommand("formatBlock", false, styleSelect.value); markDirty(); } },
    styles.map(([value, text]) => el("option", { value, text })));
  /* A small menu: a toolbar button that opens a list of actions. Items keep
   * the note's selection, like the toolbar buttons. */
  const menus = [];
  const menu = (iconOrText, label, items) => {
    const list = el("div", { class: "fmt-menu", role: "menu", hidden: true });
    const button = el("button", { class: "fmt fmt-menu-button", title: label, "aria-label": label, "aria-haspopup": "menu", "aria-expanded": "false",
      onmousedown: event => { event.preventDefault(); rememberSelection(); },
      onclick: () => toggle(list.hidden) },
    typeof iconOrText === "string" ? el("span", { text: iconOrText }) : iconOrText, icon("chevron", "icon fmt-caret"));
    const toggle = open => {
      if (open) for (const other of menus) if (other !== entry) other.close();
      if (list.hidden === !open) return;
      list.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      if (open) list.querySelector("button")?.focus({ preventScroll: true });
    };
    const fill = () => list.replaceChildren(...items().map(item => item === "-" ? el("i", { class: "fmt-menu-sep", role: "separator" })
      : el("button", { class: "fmt-menu-item", role: "menuitem", disabled: item.disabled ? "" : null,
        onmousedown: event => event.preventDefault(),
        onclick: () => { toggle(false); selectBody(); item.run(); if (item.dirty !== false) markDirty(); } },
      item.icon ? icon(item.icon) : el("span", { class: "fmt-menu-blank" }), el("span", { text: item.label }), item.hint ? el("kbd", { text: item.hint }) : null)));
    const entry = { close: () => toggle(false), fill };
    menus.push(entry);
    button.addEventListener("click", fill, { capture: true });
    list.addEventListener("keydown", event => {
      if (event.key === "Escape") { toggle(false); button.focus(); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const items = [...list.querySelectorAll("button:not([disabled])")];
        const next = items[(items.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
        next?.focus();
      }
    });
    return el("span", { class: "fmt-menu-wrap" }, button, list);
  };
  document.addEventListener("mousedown", event => { if (!event.target.closest?.(".fmt-menu-wrap")) for (const entry of menus) entry.close(); });

  const imageFile = el("input", { type: "file", accept: "image/*", hidden: true, onchange: () => {
    const files = [...imageFile.files];
    imageFile.value = "";
    addImageFiles(files);
  } });
  async function addImageFiles(files, range = selectionRange) {
    for (const file of files) {
      if (file.size > 25_000_000) { status.textContent = "That image is larger than 25 MB."; continue; }
      status.textContent = "Adding image…";
      try {
        const data = await encodeImage(file);
        const { id } = await call("notes.attachment.put", { data });
        if (!body.isConnected) return;
        selectBody();
        if (range && body.contains(range.commonAncestorContainer)) {
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
        insertImage(id, file.name.replace(/\.[^.]+$/, ""));
        const selection = getSelection();
        range = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
        status.textContent = "";
      } catch (error) { status.textContent = errorText(error); }
    }
  }
  const imageFiles = transfer => Array.from(transfer?.items ?? []).filter(item =>
    item.kind === "file" && item.type.startsWith("image/")).map(item => item.getAsFile()).filter(Boolean);
  body.addEventListener("paste", event => {
    const files = imageFiles(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    addImageFiles(files);
  });
  body.addEventListener("dragover", event => {
    if ([...event.dataTransfer.items].some(item => item.kind === "file" && item.type.startsWith("image/"))) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  });
  body.addEventListener("drop", event => {
    const files = imageFiles(event.dataTransfer);
    if (!files.length) return;
    event.preventDefault();
    const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    let range = selectionRange;
    if (caret && body.contains(caret.offsetNode)) {
      range = document.createRange();
      range.setStart(caret.offsetNode, caret.offset);
      range.collapse(true);
    }
    addImageFiles(files, range);
  });
  async function imageFromAddress() {
    const value = window.prompt("Image address (HTTPS) or a file path on this Mac");
    if (!value?.trim()) return;
    status.textContent = "Adding image…";
    try {
      const { id } = await call("notes.image.add", { source: value.trim() });
      selectBody();
      insertImage(id, "");
      status.textContent = "";
    } catch (error) { status.textContent = errorText(error); }
  }
  function insertImage(id, alt) {
    const img = el("img", { "data-src": `lima-attachment:${id}`, alt });
    document.execCommand("insertHTML", false, img.outerHTML + "<p><br></p>");
    hydrateImages();
    markDirty();
  }
  function hydrateImages() {
    for (const img of body.querySelectorAll("img[data-src^='lima-attachment:']:not([src])")) {
      attachmentURL(img.dataset.src.slice("lima-attachment:".length)).then(url => { img.src = url; }).catch(() => {});
    }
  }
  function insertCalculator() {
    const card = artifactFromBlock("calculator", JSON.stringify(JSON.parse(CALCULATOR_TEMPLATE)), el);
    document.execCommand("insertHTML", false, card.outerHTML + "<p><br></p>");
    hydrateArtifacts();
    wireValues(body);
  }
  /** Blocks pasted in as HTML lose their behaviour; rebuild them from their source. */
  function hydrateArtifacts() {
    for (const figure of body.querySelectorAll("figure[data-artifact]")) {
      if (figure.limaLive) continue;
      const live = artifactFromBlock(figure.dataset.artifact, figure.dataset.artifactSource ?? "", el);
      if (live) { live.limaLive = true; figure.replaceWith(live); } else figure.limaLive = true;
    }
  }
  const exportNote = format => downloadExport(title.value, format, { markdown: () => toMarkdown(body), body });
  let archived = false;
  const archivedNotice = el("div", { class: "notice", hidden: true }, "This note is archived. ",
    el("button", { onclick: () => setArchived(false) }, "Restore"));
  const organization = placement(note.id, status, current => {
    archived = current.archived;
    archivedNotice.hidden = !archived;
  });
  function setArchived(value) {
    return organization.change(() => bridge.browser(value ? "archiveNote" : "unarchiveNote", { noteId: note.id }));
  }

  const insertMenu = menu(icon("plus"), "Insert", () => [
    { label: "Table", icon: "table", run: insertTable },
    { label: "Image from a file…", icon: "image", run: () => imageFile.click(), dirty: false },
    { label: "Image from an address…", icon: "globe", run: imageFromAddress, dirty: false },
    { label: "Calculator", icon: "calc", run: insertCalculator },
    { label: "Value or formula (@)", icon: "hash", run: () => { document.execCommand("insertText", false, "@"); openPicker(); }, dirty: false },
    { label: "Values & formulas help", icon: "calc", run: () => bridge.openTab("about:lima?view=notes-help"), dirty: false },
    { label: "Embed a page…", icon: "link", run: insertEmbed },
  ]);
  const columnCount = () => { const columns = currentColumns(); return columns ? columns.querySelectorAll(":scope > .note-column").length : 1; };
  const moreMenu = menu(icon("more"), "More", () => [
    { label: "Strikethrough", run: exec("strikeThrough") },
    { label: "Inline code", run: wrapCode },
    { label: "Numbered list", run: exec("insertOrderedList") },
    "-",
    ...[1, 2, 3].map(count => ({ label: count === 1 ? "One column" : `${count} columns`, disabled: columnCount() === count, run: () => setColumns(count) })),
    "-",
    { label: "Undo", hint: "⌘Z", run: exec("undo") },
    { label: "Redo", hint: "⇧⌘Z", run: exec("redo") },
    "-",
    { label: "Share…", icon: "send", run: () => copyShareLink(), dirty: false },
    { label: "Export as Plain Text", icon: "download", run: () => exportNote("txt"), dirty: false },
    { label: "Export as Markdown", icon: "download", run: () => exportNote("md"), dirty: false },
    { label: "Export as HTML (values as they are now)", icon: "download", run: () => exportNote("html"), dirty: false },
    { label: "Print or save as PDF…", icon: "download", run: () => print(), dirty: false },
    { label: archived ? "Restore from archive" : "Archive note", icon: "archive", run: () => setArchived(!archived), dirty: false },
  ]);
  const copyShareLink = () => shareNote(draft(), status, { body });

  function insertEmbed() {
    const value = window.prompt("Paste an HTTPS or local preview URL");
    if (!value) return;
    const card = noteEmbed(value.trim());
    if (!card) { status.textContent = "Enter an HTTPS or local preview URL."; return; }
    selectBody();
    // One editing transaction, so Undo removes the embed again.
    document.execCommand("insertHTML", false, card.outerHTML + "<p><br></p>");
    hydrateEmbeds(body);
  }
  const toolbar = el("div", { class: "page-tools", role: "toolbar" },
    styleSelect, el("i", { class: "sep" }),
    tool("B", "Bold (⌘B)", exec("bold")), tool("I", "Italic (⌘I)", exec("italic")), tool(icon("link"), "Link (⌘K)", insertLink),
    el("i", { class: "sep" }),
    tool(icon("list"), "Bulleted list", exec("insertUnorderedList")), tool(icon("checkbox"), "To-do", () => insertTodo()),
    ...tableTools,
    el("i", { class: "sep" }),
    insertMenu, moreMenu, imageFile,
    el("span", { class: "spacer" }), status, recover);


  /* @ in the page: a picker of the note's values (calculator boxes and rows,
   * and named values) plus New value and Formula. The choice becomes a light
   * grey block that stays live. */
  const picker = el("div", { class: "value-picker", role: "listbox", "aria-label": "Insert a value", hidden: true });
  let pickerItems = [];
  let pickerIndex = 0;
  function closePicker() { picker.hidden = true; pickerItems = []; delete picker.dataset.mode; }
  // Where the @ was typed. Focusing the page again would put the caret at
  // its start, so the form puts this back before it inserts.
  let pickerRange = null;
  function returnToPicker() {
    body.focus();
    if (!pickerRange || !body.contains(pickerRange.commonAncestorContainer)) return selectBody();
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(pickerRange);
  }
  function insertValue(source) {
    // Replace the @ that opened the picker with the block.
    const selection = getSelection();
    if (selection.rangeCount) {
      const range = selection.getRangeAt(0);
      if (range.collapsed && range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset > 0 &&
          range.startContainer.textContent[range.startOffset - 1] === "@") {
        range.setStart(range.startContainer, range.startOffset - 1);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
    document.execCommand("insertHTML", false, valueChip(source, el).outerHTML + " ");
    hydrateValues();
    markDirty();
  }
  /** Blocks pasted in as HTML lose their behaviour; rebuild them from their source. */
  function hydrateValues() {
    for (const chip of body.querySelectorAll(".note-value")) {
      if (chip.limaLive) continue;
      const live = valueChip(chip.dataset.valueSource ?? "", el);
      chip.replaceWith(live);
    }
    wireValues(body);
  }
  function pickerForm(kind) {
    const spec = KINDS[kind];
    const names = Object.keys(noteScope(body));
    const inputs = {};
    const error = el("p", { class: "value-form-error", role: "alert", hidden: true });
    const insert = () => {
      const values = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.type === "checkbox" ? input.checked : input.value.trim()]));
      const source = spec.source(values);
      const parsed = parseValueSource(source);
      const problem = valueProblem(kind, values, parsed, names);
      if (problem) { error.textContent = problem; error.hidden = false; return; }
      closePicker();
      returnToPicker();
      insertValue(source);
    };
    const form = el("form", { class: "value-form", onsubmit: event => { event.preventDefault(); insert(); } },
      el("p", { class: "value-form-title", text: spec.label }),
      spec.fields.map(([key, label, placeholder, type]) => {
        inputs[key] = el("input", type === "checkbox" ? { type: "checkbox" } : type === "date" ? { type: "date", value: new Date().toISOString().slice(0, 10) }
          : { type: "text", placeholder, autocomplete: "off", spellcheck: "false" });
        return el("label", { class: `value-form-field${type === "checkbox" ? " inline" : ""}` }, el("span", { text: label }), inputs[key]);
      }),
      kind === "formula" && names.length ? el("p", { class: "value-form-hint", text: `Values here: ${names.slice(0, 10).join(", ")}${names.length > 10 ? "…" : ""}` }) : null,
      error,
      el("div", { class: "value-form-actions" },
        el("button", { type: "button", class: "ghost", onclick: () => { closePicker(); returnToPicker(); } }, "Cancel"),
        el("button", { type: "submit", class: "primary" }, "Insert")));
    form.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); closePicker(); returnToPicker(); } event.stopPropagation(); });
    picker.replaceChildren(form);
    picker.dataset.mode = "form";
    Object.values(inputs)[0]?.focus();
  }
  function choosePicker(index) {
    const item = pickerItems[index];
    if (!item) { closePicker(); return; }
    if (item.kind === "slash") { runSlash(item); return; }
    if (item.kind === "use") { closePicker(); selectBody(); insertValue(item.name); return; }
    pickerForm(item.kind);
  }
  function paintPicker() {
    if (picker.dataset.mode !== "slash") delete picker.dataset.mode;
    picker.replaceChildren(...pickerItems.map((item, index) => el("button", { type: "button", role: "option", class: "value-picker-item",
      "aria-selected": String(index === pickerIndex), onmousedown: event => event.preventDefault(), onclick: () => choosePicker(index) },
      el("span", { class: "value-picker-label", text: item.label }), item.detail ? el("span", { class: "value-picker-detail", text: item.detail }) : null)));
  }
  function openPicker() {
    // The note's own values first, then facts (checklist, table columns).
    const scope = noteScope(body);
    const facts = noteFacts(body);
    const entries = Object.entries(scope).sort(([a], [b]) => Number(Object.hasOwn(facts, a)) - Number(Object.hasOwn(facts, b)));
    pickerItems = [
      ...entries.slice(0, 10).map(([name, value]) => ({ kind: "use", name, label: name,
        detail: `${Object.hasOwn(facts, name) ? "note · " : ""}${Math.round(value * 100) / 100}` })),
      ...Object.entries(KINDS).map(([kind, spec]) => ({ kind, label: `${spec.label}…`, detail: spec.detail })),
    ];
    pickerIndex = 0;
    pickerRange = getSelection().rangeCount ? getSelection().getRangeAt(0).cloneRange() : null;
    paintPicker();
    const rect = getSelection().rangeCount ? getSelection().getRangeAt(0).getBoundingClientRect() : body.getBoundingClientRect();
    picker.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - 280))}px`;
    picker.style.top = `${Math.min(rect.bottom + 6, innerHeight - 320)}px`;
    picker.hidden = false;
  }
  /* "/" at the start of a line: the block menu (styles, lists, tables and
   * every interactive block). Typing after the / filters it. */
  const SLASH = () => [
    { label: "Heading", detail: "large title", run: exec("formatBlock", "h1") },
    { label: "Subheading", detail: "section title", run: exec("formatBlock", "h2") },
    { label: "Text", detail: "plain paragraph", run: exec("formatBlock", "p") },
    { label: "Bulleted list", run: exec("insertUnorderedList") },
    { label: "Numbered list", run: exec("insertOrderedList") },
    { label: "To-do", detail: "checklist item", run: () => insertTodo() },
    { label: "Quote", run: exec("formatBlock", "blockquote") },
    { label: "Table", run: () => insertTable() },
    ...Object.entries(KINDS).map(([kind, spec]) => ({ label: `${spec.label}…`, detail: spec.detail, form: kind })),
    { label: "Progress", detail: "how much of the checklist is done", run: () => insertValue("done / tasks as progress") },
    { label: "Show when…", detail: "a section that appears on a condition", run: () => insertFigure("when", { when: Object.keys(noteScope(body))[0] ?? "yes", markdown: "Shown when the condition holds." }, true) },
    { label: "Chart", detail: "bars from values or formulas", run: () => insertFigure("chart", { title: "Chart", values: [{ label: "A", value: 3 }, { label: "B", formula: "tasks" }] }) },
    { label: "Calculator", detail: "inputs and computed rows", run: insertCalculator },
    { label: "Image…", run: () => imageFile.click() },
    { label: "Embed a page…", run: insertEmbed },
  ];
  let slashFrom = null;
  function caretRange() { const selection = getSelection(); return selection.rangeCount ? selection.getRangeAt(0) : null; }
  function blockStart(range) {
    let block = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
    while (block && block !== body && !/^(p|div|li|h[1-6]|blockquote)$/.test(block.localName)) block = block.parentElement;
    const before = document.createRange();
    before.setStart(block ?? body, 0);
    before.setEnd(range.startContainer, range.startOffset);
    return before;
  }
  function openSlash() {
    const range = caretRange();
    if (!range?.collapsed || blockStart(range).toString().replace(/\u00a0/g, " ").trim() !== "/") return;
    slashFrom = range.cloneRange();
    slashFrom.setStart(range.startContainer, Math.max(0, range.startOffset - 1));
    filterSlash();
    const rect = range.getBoundingClientRect();
    picker.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - 280))}px`;
    picker.style.top = `${Math.min(rect.bottom + 6, innerHeight - 320)}px`;
    picker.hidden = false;
  }
  function filterSlash() {
    const range = caretRange();
    if (!slashFrom || !range) return closePicker();
    const typed = document.createRange();
    try { typed.setStart(slashFrom.startContainer, slashFrom.startOffset); typed.setEnd(range.startContainer, range.startOffset); } catch { return closePicker(); }
    const query = typed.toString().slice(1).toLowerCase();
    if (!typed.toString().startsWith("/") || query.length > 24 || /\s\s/.test(query)) return closePicker();
    pickerItems = SLASH().filter(item => !query || item.label.toLowerCase().includes(query) || (item.detail ?? "").includes(query)).map(item => ({ ...item, kind: "slash" }));
    if (!pickerItems.length) return closePicker();
    pickerIndex = 0;
    pickerRange = range.cloneRange();
    paintPicker();
    picker.dataset.mode = "slash";
  }
  function runSlash(item) {
    // Remove the "/…" that opened the menu, then insert the block there.
    const range = caretRange();
    if (slashFrom && range) {
      try {
        const typed = document.createRange();
        typed.setStart(slashFrom.startContainer, slashFrom.startOffset);
        typed.setEnd(range.startContainer, range.startOffset);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(typed);
        document.execCommand("delete");
      } catch {}
    }
    slashFrom = null;
    closePicker();
    if (item.form) { pickerRange = caretRange()?.cloneRange() ?? null; picker.hidden = false; pickerForm(item.form); return; }
    item.run();
    markDirty();
  }
  function insertFigure(kind, spec, edit = false) {
    const card = artifactFromBlock(kind, JSON.stringify(spec), el);
    if (!card) return;
    document.execCommand("insertHTML", false, card.outerHTML + "<p><br></p>");
    hydrateArtifacts();
    wireValues(body);
    if (edit) [...body.querySelectorAll(`figure[data-artifact='${kind}'] .artifact-edit`)].at(-1)?.click();
  }
  body.addEventListener("input", event => {
    if (event.inputType === "insertText" && event.data === "@") openPicker();
    else if (event.inputType === "insertText" && event.data === "/" && picker.hidden) openSlash();
    else if (picker.dataset.mode === "slash") filterSlash();
    else if (!picker.hidden && picker.dataset.mode !== "form") closePicker();
  });
  body.addEventListener("keydown", event => {
    if (picker.hidden || picker.dataset.mode === "form") return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      pickerIndex = (pickerIndex + (event.key === "ArrowDown" ? 1 : pickerItems.length - 1)) % pickerItems.length;
      paintPicker();
    } else if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); choosePicker(pickerIndex); }
    else if (event.key === "Escape") { event.preventDefault(); closePicker(); }
  }, true);
  // Leaving the page closes the picker, but not moving into its form.
  body.addEventListener("blur", () => setTimeout(() => { if (!picker.contains(document.activeElement)) closePicker(); }, 150));

  /* Images: click one to resize it (S, M, L or full width). */
  const sizeSteps = [["25%", "S"], ["50%", "M"], ["75%", "L"], ["100%", "Full"]];
  const resizeHandle = el("button", { type: "button", class: "image-resize-handle", title: "Drag to resize image",
    "aria-label": "Resize image", hidden: true });
  const sizeBar = el("div", { class: "image-size", role: "toolbar", "aria-label": "Image size", hidden: true },
    sizeSteps.map(([width, label]) => el("button", { type: "button", class: "fmt", title: width === "100%" ? "Full width" : `${width} wide`,
      onmousedown: event => event.preventDefault(),
      onclick: () => {
        const img = sizeBar.limaImage;
        if (!img?.isConnected) return;
        setImageWidth(img, width);
      } }, label)));
  function setImageWidth(img, width) {
    img.dataset.width = width;
    img.style.width = width;
    placeSizeBar(img);
    markDirty();
  }
  function placeSizeBar(img) {
    const rect = img.getBoundingClientRect();
    sizeBar.limaImage = img;
    sizeBar.hidden = false;
    resizeHandle.hidden = false;
    resizeHandle.style.top = `${rect.bottom - 14}px`;
    resizeHandle.style.left = `${rect.right - 14}px`;
    sizeBar.style.top = `${Math.max(8, rect.top + 8)}px`;
    sizeBar.style.left = `${rect.left + 8}px`;
    for (const button of sizeBar.children) button.setAttribute("aria-pressed", String(button.title === (!img.dataset.width || img.dataset.width === "100%" ? "Full width" : `${img.dataset.width} wide`)));
  }
  resizeHandle.addEventListener("pointerdown", event => {
    const img = sizeBar.limaImage;
    if (event.button !== 0 || !img?.isConnected) return;
    event.preventDefault();
    const parentWidth = img.parentElement.getBoundingClientRect().width;
    if (!parentWidth) return;
    const original = img.style.width;
    const rect = img.getBoundingClientRect();
    resizeHandle.setPointerCapture(event.pointerId);
    const move = e => {
      const fraction = Math.max(0.25, Math.min(1, (rect.width + e.clientX - event.clientX) / parentWidth));
      img.style.width = `${fraction * 100}%`;
      placeSizeBar(img);
    };
    const finish = e => {
      resizeHandle.removeEventListener("pointermove", move);
      resizeHandle.removeEventListener("pointerup", finish);
      resizeHandle.removeEventListener("pointercancel", finish);
      if (e.type === "pointerup") {
        const snap = Math.max(1, Math.min(4, Math.round((rect.width + e.clientX - event.clientX) / parentWidth * 4)));
        setImageWidth(img, sizeSteps[snap - 1][0]);
      } else { img.style.width = original; placeSizeBar(img); }
    };
    resizeHandle.addEventListener("pointermove", move);
    resizeHandle.addEventListener("pointerup", finish);
    resizeHandle.addEventListener("pointercancel", finish);
  });
  resizeHandle.addEventListener("keydown", event => {
    const img = sizeBar.limaImage;
    if (!img?.isConnected || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const index = sizeSteps.findIndex(([width]) => width === (img.dataset.width ?? "100%"));
    setImageWidth(img, sizeSteps[Math.max(0, Math.min(3, index + (event.key === "ArrowRight" ? 1 : -1)))][0]);
  });
  body.addEventListener("click", event => {
    const img = event.target.closest?.("img[data-src]");
    if (img && body.contains(img)) { placeSizeBar(img); img.classList.add("selected-image"); }
    else sizeBar.hidden = resizeHandle.hidden = true;
    for (const other of body.querySelectorAll("img.selected-image")) if (other !== img) other.classList.remove("selected-image");
  });
  addEventListener("scroll", () => { sizeBar.hidden = resizeHandle.hidden = true; }, { passive: true, capture: true });

  setPage(note.title || "Untitled", "note");
  app.replaceChildren(el("div", { class: "page-wrap" },
    trashedNotice(note, () => renderNote(app, note.id)) ?? "", archivedNotice,
    toolbar, sizeBar, resizeHandle, picker,
    el("article", { class: "page-sheet" }, title, el("div", { class: "page-date", text: dateLine(note.createdAt) }), organization.node, body,
      backlinksSection(note), relatedSection(note))));
  document.execCommand("defaultParagraphSeparator", false, "p");

  function paint() {
    const rendered = markdown(note.markdown, { attachments: attachmentURL, embeds: true });
    for (const box of rendered.querySelectorAll("input[type=checkbox]")) box.disabled = false;
    selectionRange = undefined;
    setTableTools(false);
    body.replaceChildren(...rendered.childNodes);
    body.classList.toggle("empty", !note.markdown.trim());
    wireValues(body);
  }

  function tableCell() {
    const anchor = getSelection().anchorNode;
    const cell = (anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement)?.closest("th, td");
    return cell && body.contains(cell) && !cell.closest('[contenteditable="false"]') ? cell : null;
  }

  function insertTable() {
    if (tableCell()) return;
    const table = el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Column 1" }), el("th", { text: "Column 2" }))),
      el("tbody", {}, el("tr", {}, blankCell("td"), blankCell("td"))));
    document.execCommand("insertHTML", false, table.outerHTML + "<p><br></p>");
  }

  function blankCell(tag) { return el(tag, {}, el("br")); }

  function extendTable(kind) {
    const cell = tableCell();
    if (!cell) return;
    const table = cell.closest("table");
    const row = cell.parentElement.rowIndex;
    const column = cell.cellIndex;
    const next = table.cloneNode(true);
    if (kind === "row") {
      const section = next.tBodies[0] ?? next.createTBody();
      const added = el("tr", {}, Array.from(next.rows[0].cells, () => blankCell("td")));
      if (row === 0) section.prepend(added);
      else next.rows[row].after(added);
    } else {
      for (const [index, line] of Array.from(next.rows).entries()) {
        const added = blankCell(index === 0 ? "th" : "td");
        if (line.cells[column]) line.cells[column].after(added);
        else line.append(added);
      }
    }
    const range = document.createRange();
    range.selectNode(table);
    const selection = getSelection();
    const parent = table.parentElement;
    const index = [...parent.children].indexOf(table);
    selection.removeAllRanges();
    selection.addRange(range);
    // Use Gecko's editing transaction so Undo also restores table structure.
    if (!document.execCommand("insertHTML", false, next.outerHTML)) return;
    const replacement = parent.children[index];
    const target = replacement?.rows?.[row + (kind === "row" ? 1 : 0)]?.cells[column + (kind === "column" ? 1 : 0)];
    if (target) selection.collapse(target, 0);
  }

  /** Swaps a block for new markup as one editing transaction (Undo restores it). */
  function replaceBlock(node, html, focus) {
    const parent = node.parentElement;
    const index = [...parent.children].indexOf(node);
    const range = document.createRange();
    range.selectNode(node);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand("insertHTML", false, html)) return null;
    const replacement = parent.children[index];
    const target = focus?.(replacement);
    if (target) selection.collapse(target, 0);
    return replacement;
  }

  function shrinkTable(kind) {
    const cell = tableCell();
    if (!cell) return;
    const table = cell.closest("table");
    const row = cell.parentElement.rowIndex;
    const column = cell.cellIndex;
    const columns = table.rows[0]?.cells.length ?? 0;
    // The last row or column takes the whole table with it.
    if (kind === "table" || (kind === "row" && table.rows.length <= 1) || (kind === "column" && columns <= 1)) {
      replaceBlock(table, "<p><br></p>", replacement => replacement);
      return;
    }
    const next = table.cloneNode(true);
    if (kind === "row") {
      next.rows[row].remove();
      // Deleting the header row promotes the first body row to header.
      if (row === 0 && next.rows[0]) {
        const promoted = el("tr", {}, Array.from(next.rows[0].cells, c => { const th = el("th"); th.append(...c.childNodes); return th; }));
        next.rows[0].remove();
        (next.tHead ?? next.createTHead()).append(promoted);
      }
    } else for (const line of Array.from(next.rows)) line.cells[column]?.remove();
    replaceBlock(table, next.outerHTML, replacement =>
      replacement?.rows?.[Math.min(row, replacement.rows.length - 1)]?.cells[Math.min(column, (replacement.rows[0]?.cells.length ?? 1) - 1)]);
  }

  // MARK: Columns
  function topBlock() {
    const anchor = getSelection().anchorNode;
    let node = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
    while (node && node.parentElement !== body) node = node.parentElement;
    return node && body.contains(node) ? node : null;
  }
  function currentColumns() {
    const block = topBlock();
    return block?.classList.contains("note-columns") ? block : null;
  }
  function setColumns(count) {
    const block = topBlock();
    if (!block) return;
    const existing = block.classList.contains("note-columns") ? [...block.querySelectorAll(":scope > .note-column")] : null;
    if (existing && existing.length === count) return;
    const blank = "<p><br></p>";
    if (count === 1) {
      if (!existing) return;
      // Back to one column: the columns' content, in order.
      replaceBlock(block, existing.map(column => column.innerHTML.trim() || "").join("") || blank, replacement => replacement);
      return;
    }
    let parts;
    if (existing) {
      parts = existing.map(column => column.innerHTML.trim());
      // Fewer columns: the extra content joins the last one kept.
      while (parts.length > count) { const extra = parts.pop(); parts[parts.length - 1] += extra; }
      while (parts.length < count) parts.push(blank);
    } else {
      parts = [block.outerHTML, ...Array.from({ length: count - 1 }, () => blank)];
    }
    const html = `<div class="note-columns" data-columns="${count}">${parts.map(part => `<div class="note-column">${part || blank}</div>`).join("")}</div>`;
    replaceBlock(block, existing ? html : html + blank, replacement => replacement?.querySelector(".note-column")?.firstElementChild ?? replacement);
  }

  function wrapCode() {
    const selection = getSelection();
    if (!selection.rangeCount || selection.isCollapsed) return;
    const code = document.createElement("code");
    code.textContent = selection.toString();
    document.execCommand("insertHTML", false, code.outerHTML);
  }

  function insertLink() {
    const input = window.prompt("Link address", "https://");
    if (!input) return;
    let url;
    try { url = new URL(input.trim()); } catch { status.textContent = "Enter a valid link address."; return; }
    if (!["https:", "http:"].includes(url.protocol) && !url.href.startsWith("about:lima")) {
      status.textContent = "Enter an HTTPS, HTTP, or Lima link.";
      return;
    }
    selectBody();
    if (getSelection().isCollapsed) {
      const link = el("a", { href: url.href, text: url.href });
      document.execCommand("insertHTML", false, link.outerHTML);
    } else document.execCommand("createLink", false, url.href);
    markDirty();
  }

  function insertTodo() {
    const selection0 = getSelection();
    const current = selection0.anchorNode && (selection0.anchorNode.nodeType === 1 ? selection0.anchorNode : selection0.anchorNode.parentElement)?.closest("li");
    if (current && body.contains(current)) {
      // Already in a list: turn this item into a to-do.
      current.classList.add("task");
      if (!current.querySelector(":scope > input[type=checkbox]")) current.prepend(el("input", { type: "checkbox" }));
      return;
    }
    const li = el("li", { class: "task" }, el("input", { type: "checkbox" }), " ");
    const ul = el("ul", {}, li);
    const selection = getSelection();
    const block = selection.anchorNode && (selection.anchorNode.nodeType === 1 ? selection.anchorNode : selection.anchorNode.parentElement)?.closest("p, h1, h2, h3, li, div.page-body > *");
    if (block && block !== body && body.contains(block)) {
      li.append(...[...block.childNodes]);
      block.replaceWith(ul);
    } else body.append(ul);
    const range = document.createRange();
    range.selectNodeContents(li);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  // Markdown shortcuts at the start of a line: "# ", "## ", "- ", "1. ", "[] ".
  body.addEventListener("keydown", event => {
    if (event.isComposing) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && key === "k") {
      event.preventDefault();
      event.stopPropagation();
      insertLink();
      return;
    }
    const anchor = getSelection().anchorNode;
    if (event.key === "Tab" && (anchor?.parentElement?.closest("li") || anchor?.closest?.("li"))) {
      event.preventDefault();
      exec(event.shiftKey ? "outdent" : "indent")();
      markDirty();
      return;
    }
    if (event.key !== " ") return;
    const selection = getSelection();
    const node = selection.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const block = node.parentElement.closest("p, div, li");
    if (!block || !body.contains(block) || block.textContent !== node.textContent) return;
    const before = node.textContent.slice(0, selection.anchorOffset);
    const actions = { "#": () => exec("formatBlock", "h1")(), "##": () => exec("formatBlock", "h2")(), "###": () => exec("formatBlock", "h3")(),
      "-": () => exec("insertUnorderedList")(), "*": () => exec("insertUnorderedList")(), "1.": () => exec("insertOrderedList")(), "[]": insertTodo, ">": () => exec("formatBlock", "blockquote")() };
    if (!actions[before]) return;
    event.preventDefault();
    selection.setBaseAndExtent(node, 0, node, before.length);
    document.execCommand("delete");
    actions[before]();
    markDirty();
  });

  body.addEventListener("click", event => {
    if (event.target.matches("input[type=checkbox]")) markDirty();
    const link = event.target.closest("a[href]");
    if (link && (event.metaKey || !body.contains(document.activeElement))) { event.preventDefault(); bridge.openTab(link.href); }
  });

  function draft() {
    return { markdown: toMarkdown(body), title: title.value.trim() || "Untitled", editedTitle };
  }

  const save = debounce(() => {
    const current = draft();
    const generation = editGeneration;
    saving = saving.then(async () => {
      if (!dirty || conflicted) return;
      const edits = [];
      if (current.markdown.trim() !== note.markdown.trim()) edits.push({ setMarkdown: { _0: current.markdown } });
      if (current.editedTitle && (note.automaticTitle || current.title !== note.title)) edits.push({ setTitle: { _0: current.title } });
      if (!edits.length) {
        dirty = generation !== editGeneration;
        status.textContent = "";
        return;
      }
      status.textContent = "Saving…";
      try {
        note = await call("notes.apply", { id: note.id, edits, baseRevision: note.revision, author: "user" });
        dirty = generation !== editGeneration;
        if (!dirty) editedTitle = false;
        if (!editedTitle && document.activeElement !== title) title.value = note.title === "Untitled" ? "" : note.title;
        status.textContent = dirty ? "Saving…" : "Saved";
        setPage(note.title, "note");
      } catch (error) {
        conflicted = /changed \(expected revision/.test(errorText(error));
        recover.hidden = !conflicted;
        status.textContent = conflicted
          ? "This note changed elsewhere. Your edits are here. Save a copy to keep them."
          : `Couldn’t save. ${errorText(error)}`;
      }
    });
    return saving;
  }, 300);

  function markDirty() {
    organization.noteEdited();
    dirty = true;
    editGeneration++;
    body.classList.toggle("empty", !body.textContent.trim() && !body.querySelector("img, table, [data-artifact], [data-note-embed]"));
    if (!conflicted) save();
  }

  async function saveCopy() {
    const current = draft();
    try {
      const copied = await bridge.browser("createNote", { kind: "classic", title: current.title + " (copy)" });
      await call("notes.apply", { id: copied.id, edits: [{ setMarkdown: { _0: current.markdown } }], author: "user" });
      status.textContent = "Copy saved";
      bridge.openTab(`about:lima?note=${encodeURIComponent(copied.id)}`);
    } catch (error) { status.textContent = errorText(error); }
  }

  const rememberSelection = () => {
    setTableTools(!!tableCell());
    const selection = getSelection();
    const anchor = selection.anchorNode?.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection.anchorNode?.parentElement;
    const blockTag = anchor && body.contains(anchor) ? anchor.closest("h1, h2, h3, p, li")?.localName : null;
    if (blockTag && document.activeElement !== styleSelect) styleSelect.value = ["h1", "h2", "h3"].includes(blockTag) ? blockTag : "p";
    if (selection.rangeCount && body.contains(selection.anchorNode)) selectionRange = selection.getRangeAt(0).cloneRange();
  };
  document.addEventListener("selectionchange", rememberSelection);
  // Remove on an embed: an undoable delete of just that card.
  body.addEventListener("lima-embed-remove", event => {
    const card = event.target.closest(".note-embed");
    if (!card || !body.contains(card)) return;
    const range = document.createRange();
    range.selectNode(card);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand("delete", false) || body.contains(card)) { card.remove(); markDirty(); }
  });
  // A milestone (a to-do with #milestone) ticked off: a celebration where you ticked it.
  body.addEventListener("change", event => {
    const box = event.target;
    if (!box.matches?.("input[type=checkbox]") || !box.checked) return;
    const item = box.closest("li");
    if (!item || !/#milestone\b|🏁/i.test(item.textContent)) return;
    const rect = box.getBoundingClientRect();
    confetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
  });
  body.addEventListener("input", event => {
    // Typing a number into a calculator isn't an edit of the note (its Save is).
    if (event.target.closest?.("[data-artifact]") && !event.target.matches?.("[data-artifact]")) return;
    for (const li of body.querySelectorAll("li.task")) {
      if (!li.querySelector(":scope > input[type=checkbox]")) li.prepend(el("input", { type: "checkbox" }));
    }
    markDirty();
  });
  title.addEventListener("input", () => { editedTitle = true; markDirty(); });
  title.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); body.focus(); }
  });
  const flush = () => { if (dirty) save.flush(); };
  const onKey = event => {
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key === "z" && !event.shiftKey && !event.defaultPrevented &&
        !event.target.closest?.("input, textarea, select") && organization.undo(true)) {
      event.preventDefault();
    } else if (key === "s") { event.preventDefault(); flush(); }
  };
  document.addEventListener("keydown", onKey);
  body.addEventListener("blur", flush);
  title.addEventListener("blur", flush);
  window.addEventListener("pagehide", () => {
    flush();
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("selectionchange", rememberSelection);
    unsubscribe();
  }, { once: true });

  const unsubscribe = onEvent(message => {
    if (message.event === "notes.changed" && message.data.id === note.id && message.data.revision > note.revision &&
        !dirty && document.activeElement !== body && !body.contains(document.activeElement)) {
      note = message.data;
      if (document.activeElement !== title) title.value = note.title === "Untitled" ? "" : note.title;
      setPage(note.title, "note");
      paint();
    }
  });
  paint();
  if (!document.hidden && !note.markdown.trim() && !title.value) body.focus();
}

// MARK: Canvas

// MARK: Canvas items

/* Shared by canvases and research boards: how a block looks (colour from
 * Lima's palette, shape, text style), what's inside it, and connectors with
 * their colour, dashes and arrowheads (LimaNotes CanvasStyle). */
const SVG_NS = "http://www.w3.org/2000/svg";

function styleBlock(node, block) {
  const style = block.style ?? {};
  if (style.color) node.dataset.color = style.color;
  if (style.shape || block.type === "shape") node.dataset.shape = style.shape ?? "rounded";
  if (style.fontSize) node.style.fontSize = `${style.fontSize}px`;
  if (style.align) node.style.textAlign = style.align;
  if (style.bold) node.style.fontWeight = "650";
  if (block.groupID) node.dataset.frame = block.groupID;
}

function blockContent(block) {
  switch (block.type) {
    case "image": {
      const img = el("img", { alt: block.style?.alt ?? "" });
      attachmentURL(block.content).then(url => { img.src = url; }).catch(() => {});
      return [img];
    }
    case "text":
    case "sticky":
      return [markdown(block.content, { embeds: block.type === "text" })];
    case "shape":
      return [el("span", { class: "shape-label", text: block.content })];
    case "frame":
      return [el("div", { class: "frame-title", text: block.content || "Frame" })];
    case "card": {
      let card = null;
      try { card = JSON.parse(block.content); } catch {}
      return card ? [el("strong", { text: card.title }), card.body ? markdown(card.body) : ""] : [];
    }
    default:
      return [el("span", { class: "block-text", text: block.content })];
  }
}

/** Arrowhead markers that take each connector's own colour. */
function connectorMarkers(svg) {
  const defs = document.createElementNS(SVG_NS, "defs");
  for (const [id, path] of [["lima-arrow-end", "M0,0 L8,4 L0,8 z"], ["lima-arrow-start", "M8,0 L0,4 L8,8 z"]]) {
    const marker = document.createElementNS(SVG_NS, "marker");
    for (const [name, value] of [["id", id], ["viewBox", "0 0 8 8"], ["refX", id.endsWith("end") ? "7" : "1"], ["refY", "4"],
      ["markerWidth", "8"], ["markerHeight", "8"], ["orient", "auto"], ["markerUnits", "userSpaceOnUse"]]) marker.setAttribute(name, value);
    const head = document.createElementNS(SVG_NS, "path");
    head.setAttribute("d", path);
    head.setAttribute("fill", "context-stroke");
    marker.append(head);
    defs.append(marker);
  }
  svg.append(defs);
}

/** Where a line from the centre of `a` towards `b` leaves `a`'s box. */
function edgePoint(a, b) {
  const [cx, cy] = [a.x + a.width / 2, a.y + a.height / 2];
  const [dx, dy] = [b.x + b.width / 2 - cx, b.y + b.height / 2 - cy];
  if (!dx && !dy) return [cx, cy];
  const scale = Math.min(Math.abs(a.width / 2 / (dx || 1e-9)), Math.abs(a.height / 2 / (dy || 1e-9)));
  return [cx + dx * Math.min(1, scale), cy + dy * Math.min(1, scale)];
}

function styleConnector(line, connection) {
  if (connection.color) line.style.stroke = `var(--canvas-${connection.color}-ink)`;
  if (connection.dashed) line.setAttribute("stroke-dasharray", "6 4");
  const arrow = connection.arrow ?? "end";
  if (arrow !== "none") line.setAttribute("marker-end", "url(#lima-arrow-end)");
  if (arrow === "both") line.setAttribute("marker-start", "url(#lima-arrow-start)");
}

function renderCanvas(app, note) {
  return renderCanvasBoard(app, note, { placement, trashedNotice, renderNote, styleBlock, blockContent, connectorMarkers, edgePoint, styleConnector });
}

// MARK: Research board

/* A research board is a canvas of cards (LimaNotes/ResearchBoard.swift):
 * the objective, sources, products, comparisons, charts, conclusions,
 * questions and tasks. Agents add cards while they research; you move,
 * edit, connect and act on them. Canvas and Document show the same cards. */
const CARD_KINDS = [
  ["objective", "Objective", "spark"], ["source", "Source", "globe"], ["product", "Product", "star"], ["comparison", "Comparison", "table"],
  ["chart", "Chart", "activity"], ["conclusion", "Conclusion", "check"], ["question", "Question", "hash"], ["task", "Task", "checkbox"],
  ["note", "Note", "note"], ["image", "Image", "image"], ["file", "File", "file"],
];
const cardLabel = kind => CARD_KINDS.find(([id]) => id === kind)?.[1] ?? "Card";
const cardIcon = kind => CARD_KINDS.find(([id]) => id === kind)?.[2] ?? "note";
const hostOf = url => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } };

async function renderResearch(app, note) {
  const selection = new Set();
  let zoom = 1;
  let view = "canvas";
  let connectFrom = null;
  const status = el("span", { class: "muted", role: "status", text: "" });
  const surface = el("div", { class: "canvas-surface research-surface" });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "canvas-svg");
  const wrap = el("div", { class: "canvas-wrap research-wrap", tabindex: "0", "aria-label": "Research board" }, surface);
  const documentView = el("div", { class: "research-document page narrow", hidden: true });
  const title = el("input", { class: "note-title", value: note.title, "aria-label": "Board title", style: { padding: "10px 16px 4px", fontSize: "18px" } });
  const organization = placement(note.id, status);
  const cards = () => note.blocks.filter(block => block.type === "card").map(block => ({ block, card: parseCard(block) })).filter(entry => entry.card);
  const parseCard = block => { try { return JSON.parse(block.content); } catch { return null; } };

  const addMenu = el("select", { class: "fmt-select", "aria-label": "Add a card", onchange: () => { if (addMenu.value) addCard(addMenu.value); addMenu.value = ""; } },
    el("option", { value: "", text: "+ Card" }), CARD_KINDS.map(([id, label]) => el("option", { value: id, text: label })));
  const zoomLabel = el("span", { class: "muted research-zoom", text: "100%" });
  // Lima's layouts for boards (Explore, Compare, Decide, Review, Plan): the
  // same four columns whoever built the board, an app over MCP or you.
  const LAYOUT_NAMES = { explore: "Explore", compare: "Compare", decide: "Decide", review: "Review", plan: "Plan" };
  const layoutMenu = el("select", { class: "fmt-select", "aria-label": "Board layout", title: "Board layout: names the four columns",
    onchange: () => setLayout(layoutMenu.value) },
  Object.keys(BOARD_TEMPLATES).map(id => el("option", { value: id, text: `${LAYOUT_NAMES[id]} · ${BOARD_TEMPLATES[id].join(", ")}` })));
  async function setLayout(id) {
    const tags = [...(note.tags ?? []).filter(tag => !/^board:/.test(tag)), ...(id === "explore" ? [] : [`board:${id}`])];
    try { await refresh(await call("notes.apply", { id: note.id, edits: [{ setTags: { _0: tags } }], baseRevision: note.revision, author: "user" })); status.textContent = ""; }
    catch (error) { status.textContent = errorText(error); }
  }
  const viewToggle = el("div", { class: "segmented", role: "group", "aria-label": "View" },
    ["canvas", "document"].map(id => el("button", { type: "button", "data-view": id, "aria-pressed": String(id === view), onclick: () => setView(id) }, id === "canvas" ? "Canvas" : "Document")));
  const actions = el("div", { class: "research-actions", role: "toolbar", "aria-label": "Selected cards", hidden: true });

  setPage(note.title || "Research", "canvas");
  app.replaceChildren(
    bar("", addMenu,
      el("button", { title: "Or drag from the dot on a card's right edge to another card", onclick: () => { connectFrom = [...selection][0] ?? null; status.textContent = connectFrom ? "Click another card to connect" : "Select a card first"; } }, "Connect"),
      el("button", { onclick: arrange, title: "Put cards in columns by kind" }, "Arrange"),
      layoutMenu, viewToggle,
      el("button", { class: "ghost", "aria-label": "Zoom out", onclick: () => setZoom(zoom / 1.2) }, "−"), zoomLabel,
      el("button", { class: "ghost", "aria-label": "Zoom in", onclick: () => setZoom(zoom * 1.2) }, "+"),
      el("button", { class: "ghost", onclick: fit }, "Fit"),
      status,
      el("button", { class: "ghost", onclick: () => history("notes.undo") }, "Undo"),
      el("button", { class: "ghost", onclick: () => history("notes.redo") }, "Redo")),
    trashedNotice(note, () => renderNote(app, note.id)) ?? "",
    title, organization.node, wrap, documentView, actions);

  async function refresh(next) { if (next) note = next; else note = await call("notes.get", { id: note.id }); draw(); }
  async function run(method, params, label) {
    try { const result = await call(method, { boardId: note.id, ...params }); status.textContent = label ?? ""; await refresh(); return result; }
    catch (error) { status.textContent = errorText(error); return null; }
  }
  async function history(method) {
    try { await refresh(await call(method, { id: note.id, author: "user" })); status.textContent = ""; } catch (error) { status.textContent = errorText(error); }
  }
  function addCard(kind, at = null, fields = {}, { edit = true } = {}) {
    const defaults = { comparison: { columns: ["", "Option A", "Option B"], rows: [["Price", "", ""]] }, chart: { values: [{ label: "A", value: 1 }, { label: "B", value: 2 }] } };
    return run("research.addCard", { card: { kind, title: cardLabel(kind), ...(defaults[kind] ?? {}), ...fields }, ...(at ? { x: at.x, y: at.y } : {}) }, `Added ${cardLabel(kind).toLowerCase()}`).then(result => {
      if (result?.id) { selection.clear(); selection.add(result.id); selectedLink = null; draw(); if (edit) editCard(result.id); }
      return result;
    });
  }
  // MARK: By hand: paste, drop, double-click, drag to connect, right-click
  let selectedLink = null;
  const toBoard = event => { const rect = surface.getBoundingClientRect(); return { x: Math.max(0, (event.clientX - rect.left) / zoom), y: Math.max(0, (event.clientY - rect.top) / zoom) }; };
  let lastPoint = null;
  wrap.addEventListener("pointermove", event => { lastPoint = toBoard(event); }, { passive: true });
  /** Pasted or dropped things become cards: a link a source, text a note, a note a note that links to it, a picture an image. */
  async function bringCards(items, at) {
    let offset = 0;
    for (const item of items.slice(0, 30)) {
      const spot = at ? { x: at.x + offset, y: at.y + offset } : null;
      offset += 24;
      if (item.kind === "link") await addCard("source", spot, { title: item.title || hostOf(item.url), url: item.url }, { edit: false });
      else if (item.kind === "text") {
        const [first, ...rest] = item.text.split("\n");
        await addCard("note", spot, { title: first.slice(0, 120), ...(rest.join("\n").trim() ? { body: rest.join("\n").trim() } : first.length > 120 ? { body: item.text } : {}) }, { edit: false });
      } else if (item.kind === "note") {
        const linked = await call("notes.get", { id: item.id }).catch(() => null);
        if (linked) await addCard("note", spot, { title: linked.title || "Untitled", body: `[[${linked.title || "Untitled"}]]` }, { edit: false });
      } else if (item.kind === "image") {
        try {
          status.textContent = "Adding image…";
          const { id } = await call("notes.attachment.put", { data: await encodeImage(item.file) });
          await addCard("image", spot, { title: item.title || "Image", image: id }, { edit: false });
        } catch (error) { status.textContent = errorText(error); }
      } else if (item.kind === "unsupported") status.textContent = "Drop pictures, links, tabs, notes or text on a board.";
    }
  }
  const boardFocused = () => wrap.isConnected && !wrap.hidden && !document.activeElement?.closest?.("input, textarea, select, form, [contenteditable='true']")
    && (wrap.contains(document.activeElement) || document.activeElement === document.body);
  document.addEventListener("paste", event => {
    if (!boardFocused()) return;
    event.preventDefault();
    bringCards(readTransfer(event.clipboardData), lastPoint);
  });
  wrap.addEventListener("dragover", event => {
    if (![...event.dataTransfer.types].some(type => ["Files", "text/uri-list", "text/x-moz-url", "text/plain", "text/lima-note"].includes(type))) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    wrap.classList.add("dropping");
  });
  wrap.addEventListener("dragleave", event => { if (!wrap.contains(event.relatedTarget)) wrap.classList.remove("dropping"); });
  wrap.addEventListener("drop", event => {
    wrap.classList.remove("dropping");
    const items = readTransfer(event.dataTransfer);
    if (!items.length) return;
    event.preventDefault();
    wrap.focus({ preventScroll: true });
    bringCards(items, toBoard(event));
  });
  wrap.addEventListener("dblclick", event => {
    if (event.target.closest(".research-card, input, textarea, button")) return;
    const link = event.target.closest(".research-link-hit");
    if (link) return editLinkLabel(link.dataset.link, event);
    // Double-click empty space for a note card there.
    addCard("note", toBoard(event));
  });
  function setLink(id) {
    selectedLink = id;
    if (id) { selection.clear(); for (const other of surface.querySelectorAll(".research-card")) other.classList.remove("selected"); paintActions(); }
    for (const line of svg.querySelectorAll(".research-link")) line.classList.toggle("selected", line.dataset.link === id);
  }
  wrap.addEventListener("pointerdown", event => {
    const link = event.target.closest?.(".research-link-hit");
    if (link) { wrap.focus({ preventScroll: true }); setLink(link.dataset.link); return; }
    if (!event.target.closest(".research-card") && event.button === 0) {
      closeCanvasMenu();
      if (selection.size || selectedLink) { selection.clear(); setLink(null); draw(); }
      wrap.focus({ preventScroll: true });
    }
  });
  function removeLink(id) {
    setLink(null);
    call("notes.apply", { id: note.id, edits: [{ disconnect: { id } }], author: "user" }).then(next => { refresh(next); toast("Connector deleted", "ok", "check", { undo: () => history("notes.undo") }); })
      .catch(error => { status.textContent = errorText(error); });
  }
  function removeCards(ids) {
    if (!ids.length) return;
    call("notes.apply", { id: note.id, edits: ids.map(id => ({ removeBlock: { id } })), author: "user" }).then(next => {
      selection.clear();
      refresh(next);
      toast(ids.length === 1 ? "Card deleted" : `${ids.length} cards deleted`, "ok", "check", { undo: () => history("notes.undo") });
    }).catch(error => { status.textContent = errorText(error); });
  }
  function editLinkLabel(id) {
    const connection = note.connections.find(entry => entry.id === id);
    const line = svg.querySelector(`.research-link[data-link="${CSS.escape(id)}"]`);
    if (!connection || !line) return;
    closeCanvasMenu();
    const box = line.getBBox();
    const field = el("input", { type: "text", class: "canvas-label-edit", maxlength: "80", placeholder: "Label", "aria-label": "Connector label",
      style: { left: `${box.x + box.width / 2 - 70}px`, top: `${box.y + box.height / 2 - 16}px` } });
    field.value = connection.label ?? "";
    surface.append(field);
    field.focus();
    field.select();
    let finished = false;
    const done = commit => {
      if (finished) return;
      finished = true;
      field.remove();
      const label = field.value.trim();
      if (commit && label !== (connection.label ?? "")) {
        const next = { ...connection, label: label || undefined };
        call("notes.apply", { id: note.id, edits: [{ updateConnection: { _0: next } }], author: "user" }).then(refresh).catch(error => { status.textContent = errorText(error); });
      }
      wrap.focus({ preventScroll: true });
    };
    field.addEventListener("blur", () => done(true));
    field.addEventListener("keydown", event => { event.stopPropagation(); if (event.key === "Enter") { event.preventDefault(); done(true); } if (event.key === "Escape") { event.preventDefault(); done(false); } });
  }
  function boardMenu(event, at) {
    const target = event.target.closest?.(".research-card");
    const link = event.target.closest?.(".research-link-hit");
    let items;
    if (link) {
      setLink(link.dataset.link);
      items = [{ label: "Edit Label", key: "↩", run: () => editLinkLabel(link.dataset.link) }, "-", { label: "Delete Connector", key: "⌫", run: () => removeLink(link.dataset.link) }];
    } else if (target) {
      const id = target.dataset.id;
      if (!selection.has(id)) { selection.clear(); selection.add(id); setLink(null); draw(); }
      const block = note.blocks.find(entry => entry.id === id);
      const card = block && parseCard(block);
      const ids = [...selection];
      items = [
        card ? { label: "Edit Card", key: "↩", run: () => editCard(id) } : null,
        card && ["task", "question"].includes(card.kind) ? { label: card.done ? "Mark Not Done" : "Mark Done", run: () => run("research.updateCard", { cardId: id, card: { ...card, proposed: undefined, done: !card.done } }) } : null,
        card?.url ? { label: "Open Source", run: () => openSource(card.url, false) } : null,
        card?.url ? { label: "Open in New Tab", run: () => bridge.openTab(card.url) } : null,
        "-",
        { label: "Connect to…", run: () => { connectFrom = id; status.textContent = "Click another card to connect"; } },
        ids.length > 1 ? { label: "Compare", run: () => run("research.compare", { cardIds: ids }, "Added a comparison") } : null,
        "-",
        { label: ids.length > 1 ? `Delete ${ids.length} Cards` : "Delete Card", key: "⌫", run: () => removeCards(ids) },
      ];
    } else {
      selection.clear(); setLink(null); draw();
      items = [
        ...CARD_KINDS.filter(([kind]) => !["image", "file"].includes(kind)).map(([kind, label]) => ({ label: `${label} Card`, run: () => addCard(kind, at) })),
        "-",
        { label: "Arrange in Columns", run: arrange },
        { label: "Fit", run: fit },
      ];
    }
    showCanvasMenu(items, { x: event.clientX, y: event.clientY }, { label: "Research board", restore: wrap });
  }
  wrap.addEventListener("contextmenu", event => {
    if (event.target.closest("input, textarea, select, form")) return;
    event.preventDefault();
    boardMenu(event, toBoard(event));
  });
  /** Dragging from a card's edge dot: a line follows, and letting go on another card connects them. */
  function dragConnect(event, from) {
    event.stopPropagation();
    event.preventDefault();
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("class", "research-link pending");
    const [x1, y1] = [from.x + from.width, from.y + from.height / 2];
    for (const [name, value] of Object.entries({ x1, y1, x2: x1, y2: y1 })) line.setAttribute(name, value);
    svg.append(line);
    const handle = event.target;
    handle.setPointerCapture(event.pointerId);
    const targetAt = e => document.elementsFromPoint(e.clientX, e.clientY).map(node => node.closest?.(".research-card")).find(node => node && node.dataset.id !== from.id);
    let hover = null;
    const step = e => {
      const at = toBoard(e);
      line.setAttribute("x2", at.x); line.setAttribute("y2", at.y);
      const over = targetAt(e) ?? null;
      if (over !== hover) { hover?.classList.remove("connect-target"); hover = over; hover?.classList.add("connect-target"); }
    };
    const end = e => {
      handle.removeEventListener("pointermove", step);
      line.remove();
      hover?.classList.remove("connect-target");
      const to = e.type === "pointerup" ? targetAt(e) : null;
      if (to) run("research.connect", { from: from.id, to: to.dataset.id }, "Connected");
    };
    handle.addEventListener("pointermove", step);
    handle.addEventListener("pointerup", end, { once: true });
    handle.addEventListener("pointercancel", end, { once: true });
  }
  function arrange() { run("research.arrange", {}, "Arranged"); }
  function setZoom(value) {
    zoom = Math.min(2, Math.max(0.3, value));
    surface.style.transform = `scale(${zoom})`;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }
  function fit() {
    if (!note.blocks.length) return setZoom(1);
    const right = Math.max(...note.blocks.map(block => block.x + block.width)) + 48;
    const bottom = Math.max(...note.blocks.map(block => block.y + block.height)) + 48;
    setZoom(Math.min(1, wrap.clientWidth / right, wrap.clientHeight / bottom));
    wrap.scrollTo(0, 0);
  }
  async function setView(next) {
    view = next;
    for (const button of viewToggle.children) button.setAttribute("aria-pressed", String(button.dataset.view === view));
    wrap.hidden = view !== "canvas";
    documentView.hidden = view !== "document";
    if (view === "document") {
      const text = await call("research.document", { boardId: note.id }).catch(error => `Couldn't read the board: ${errorText(error)}`);
      documentView.replaceChildren(markdown(text));
    }
  }
  wrap.addEventListener("wheel", event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    setZoom(zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
  }, { passive: false });

  /* Selected cards: Compare (a table from their attributes, on your Mac) and
   * Create report (the board as a note). */
  function paintActions() {
    actions.hidden = !selection.size;
    if (!selection.size) return actions.replaceChildren();
    const button = (label, onclick, disabled = false) => el("button", { type: "button", disabled, onclick }, label);
    actions.replaceChildren(el("span", { class: "muted", text: `${selection.size} selected` }),
      button("Compare", () => run("research.compare", { cardIds: [...selection] }, "Added a comparison"), selection.size < 2),
      button("Create report", createReport),
      el("button", { type: "button", class: "ghost", onclick: () => { selection.clear(); draw(); } }, "Clear"));
  }
  async function createReport() {
    try {
      const text = await call("research.document", { boardId: note.id });
      const report = await bridge.browser("createNote", { kind: "classic", title: `${note.title || "Research"} report` });
      await call("notes.apply", { id: report.id, edits: [{ setMarkdown: { _0: text.replace(/^# .*\n+/, "") } }], author: "user" });
      bridge.openTab(`about:lima?note=${encodeURIComponent(report.id)}`);
    } catch (error) { status.textContent = errorText(error); }
  }

  function draw() {
    const { template, lanes } = boardLanes(note.tags);
    layoutMenu.value = template;
    surface.replaceChildren(svg, ...lanes.map((lane, index) => el("div", { class: "research-lane", "data-lane": String(index), "aria-hidden": "true",
      style: { left: `${lane.x}px`, top: `${lane.y}px`, width: `${lane.width}px` } }, el("span", { text: lane.name }))));
    svg.replaceChildren();
    connectorMarkers(svg);
    const byId = new Map(note.blocks.map(block => [block.id, block]));
    for (const connection of note.connections) {
      const a = byId.get(connection.from), b = byId.get(connection.to);
      if (!a || !b) continue;
      const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      const [x1, y1, x2, y2] = [a.x + a.width, a.y + a.height / 2, b.x, b.y + b.height / 2];
      const forward = x2 >= x1;
      const [sx, ex] = forward ? [x1, x2] : [a.x + a.width / 2, b.x + b.width / 2];
      const [sy, ey] = forward ? [y1, y2] : [a.y + a.height, b.y];
      const d = forward ? `M${sx},${sy} C${sx + 40},${sy} ${ex - 40},${ey} ${ex},${ey}` : `M${sx},${sy} L${ex},${ey}`;
      line.setAttribute("d", d);
      line.setAttribute("class", `research-link${connection.id === selectedLink ? " selected" : ""}`);
      line.dataset.link = connection.id;
      styleConnector(line, connection);
      // A wide, invisible path under the line, so a connector is easy to click.
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.setAttribute("d", d);
      hit.setAttribute("class", "research-link-hit");
      hit.dataset.link = connection.id;
      svg.append(hit, line);
      if (connection.label) {
        const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
        text.setAttribute("x", (sx + ex) / 2); text.setAttribute("y", (sy + ey) / 2 - 6);
        text.setAttribute("class", "research-link-label"); text.textContent = connection.label;
        svg.append(text);
      }
    }
    for (const block of [...note.blocks].sort((a, b) => a.z - b.z)) surface.append(cardNode(block));
    paintActions();
  }

  function sourceChip(source) {
    const target = note.blocks.find(block => block.id === source);
    const card = target && parseCard(target);
    if (card) return el("button", { type: "button", class: "research-chip", title: `Go to ${card.title}`,
      onclick: event => { event.stopPropagation(); selection.clear(); selection.add(source); draw(); surface.querySelector(`[data-id="${source}"]`)?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" }); } },
      icon(cardIcon(card.kind)), card.title);
    if (/^https?:/.test(source)) return el("button", { type: "button", class: "research-chip", title: `${source} (⌘-click for a tab)`,
      onclick: event => { event.stopPropagation(); openSource(source, event.metaKey); } }, icon("globe"), hostOf(source));
    return null;
  }
  const openSource = (url, tab) => tab ? bridge.openTab(url) : bridge.browser("openInMini", { url }).catch(() => bridge.openTab(url));

  function cardBody(card, id) {
    const parts = [];
    if (card.kind === "source") {
      if (card.url) parts.push(el("button", { type: "button", class: "research-url", onclick: event => { event.stopPropagation(); openSource(card.url, event.metaKey); } }, icon("globe"), hostOf(card.url)));
      if (card.excerpt) parts.push(el("blockquote", { class: "research-excerpt", text: card.excerpt }));
      if (card.retrieved) parts.push(el("p", { class: "muted research-meta", text: `Read ${card.retrieved}` }));
    }
    if (card.kind === "product") {
      if (card.price) parts.push(el("p", { class: "research-price", text: card.price }));
      if (card.attributes?.length) parts.push(el("dl", { class: "research-attributes" }, card.attributes.flatMap(a => [el("dt", { text: a.name }), el("dd", { text: a.value })])));
      if (card.url) parts.push(el("button", { type: "button", class: "research-url", onclick: event => { event.stopPropagation(); openSource(card.url, event.metaKey); } }, icon("globe"), hostOf(card.url)));
    }
    if (card.kind === "comparison" && card.columns?.length) {
      parts.push(el("table", { class: "research-table" },
        el("thead", {}, el("tr", {}, card.columns.map(column => el("th", { text: column })))),
        el("tbody", {}, (card.rows ?? []).map(row => el("tr", {}, row.map((cell, index) => el(index ? "td" : "th", { text: cell })))))));
    }
    if (card.kind === "chart" && card.values?.length) {
      const max = Math.max(...card.values.map(v => Math.abs(v.value)), 1);
      parts.push(el("div", { class: "research-bars" }, card.values.map(v => el("div", { class: "research-bar" },
        el("span", { text: v.label }), el("i", { style: { width: `${Math.abs(v.value) / max * 100}%` } }), el("b", { text: String(v.value) })))));
    }
    if (card.kind === "image" && card.image && !/^https?:/.test(card.image)) {
      const img = el("img", { alt: card.title });
      attachmentURL(card.image).then(url => { img.src = url; }).catch(() => {});
      parts.push(img);
    }
    if (card.body) parts.push(markdown(card.body));
    if (card.proposed) {
      parts.push(el("div", { class: "research-proposal", role: "note" },
        el("span", { text: "An agent suggested a change." }),
        el("button", { type: "button", onclick: event => { event.stopPropagation(); reviewProposal(id, card); } }, "Review")));
    }
    if (card.sources?.length) parts.push(el("div", { class: "research-sources", "aria-label": "Sources" }, card.sources.map(sourceChip)));
    return parts;
  }

  function reviewProposal(id, card) {
    let proposed = {};
    try { proposed = JSON.parse(card.proposed.content); } catch {}
    const changes = ["title", "body", "excerpt", "price", "url"].filter(key => (proposed[key] ?? "") !== (card[key] ?? ""))
      .map(key => el("div", { class: "research-diff" }, el("strong", { text: key }), el("del", { text: card[key] ?? "—" }), el("ins", { text: proposed[key] ?? "—" })));
    const dialog = el("div", { class: "research-review", role: "dialog", "aria-label": "Review the suggested change" },
      el("p", {}, el("strong", { text: "Suggested change" }), " — you edited this card, so the agent's version waits for you."),
      changes.length ? changes : el("p", { class: "muted", text: "Changes to the card's details (attributes, table or sources)." }),
      el("div", { class: "row" },
        el("button", { type: "button", class: "primary", onclick: () => resolve(true) }, "Use the suggestion"),
        el("button", { type: "button", onclick: () => resolve(false) }, "Keep mine")));
    const resolve = accept => { dialog.remove(); run("research.resolveProposal", { cardId: id, accept }, accept ? "Suggestion applied" : "Kept your version"); };
    app.append(dialog);
    dialog.querySelector("button")?.focus();
  }

  function cardNode(block) {
    const card = block.type === "card" ? parseCard(block) : null;
    const node = el("div", { class: `block research-card${selection.has(block.id) ? " selected" : ""}`, "data-id": block.id, "data-kind": card?.kind ?? block.type,
      tabindex: "0", role: "group", "aria-label": card ? `${cardLabel(card.kind)}: ${card.title}` : "Block",
      style: { left: `${block.x}px`, top: `${block.y}px`, width: `${block.width}px`, minHeight: `${block.height}px` } });
    if (card) {
      const done = ["task", "question"].includes(card.kind)
        ? el("input", { type: "checkbox", checked: !!card.done, "aria-label": card.kind === "task" ? "Done" : "Answered",
          onpointerdown: event => event.stopPropagation(),
          onchange: event => run("research.updateCard", { cardId: block.id, card: { ...card, proposed: undefined, done: event.target.checked } }) })
        : null;
      node.append(el("header", { class: "research-card-head" }, icon(cardIcon(card.kind)), el("span", { class: "research-kind", text: cardLabel(card.kind) }),
        card.author === "agent" && !card.edited ? el("span", { class: "research-badge", title: "Added by an agent", text: "AI" }) : null),
        el("div", { class: "research-title" }, done, el("strong", { text: card.title })), ...cardBody(card, block.id));
    } else {
      node.classList.add(block.type);
      styleBlock(node, block);
      node.append(...blockContent(block));
    }
    const handle = el("div", { class: "resize" });
    const connector = el("div", { class: "connect-handle", "data-side": "e", title: "Drag to another card to connect", "aria-hidden": "true",
      onpointerdown: event => { if (event.button === 0) dragConnect(event, block); } });
    node.append(handle, connector);
    node.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.target.closest("button, input, a, select, textarea, .research-edit, .connect-handle")) return;
      closeCanvasMenu();
      if (selectedLink) setLink(null);
      if (connectFrom && connectFrom !== block.id) {
        run("research.connect", { from: connectFrom, to: block.id }, "Connected");
        connectFrom = null;
        return;
      }
      if (event.shiftKey || event.metaKey) { if (selection.has(block.id)) selection.delete(block.id); else selection.add(block.id); }
      else if (!selection.has(block.id)) { selection.clear(); selection.add(block.id); }
      for (const other of surface.querySelectorAll(".research-card")) other.classList.toggle("selected", selection.has(other.dataset.id));
      paintActions();
      const resizing = event.target === handle;
      const moving = resizing ? [block] : note.blocks.filter(entry => selection.has(entry.id));
      const start = { x: event.clientX, y: event.clientY, w: block.width, h: block.height, at: new Map(moving.map(entry => [entry.id, [entry.x, entry.y]])) };
      const snap = value => Math.round(value / 8) * 8;
      node.setPointerCapture(event.pointerId);
      const delta = e => [(e.clientX - start.x) / zoom, (e.clientY - start.y) / zoom];
      const move = e => {
        const [dx, dy] = delta(e);
        if (resizing) { node.style.width = `${Math.max(160, snap(start.w + dx))}px`; node.style.minHeight = `${Math.max(64, snap(start.h + dy))}px`; return; }
        for (const entry of moving) {
          const target = surface.querySelector(`[data-id="${entry.id}"]`);
          const [bx, by] = start.at.get(entry.id);
          if (target) { target.style.left = `${Math.max(0, snap(bx + dx))}px`; target.style.top = `${Math.max(0, snap(by + dy))}px`; }
        }
      };
      const finish = e => {
        node.removeEventListener("pointermove", move);
        node.removeEventListener("pointerup", finish);
        node.removeEventListener("pointercancel", cancel);
        const [dx, dy] = delta(e);
        if (Math.abs(dx) + Math.abs(dy) < 2) return;
        const edits = resizing
          ? [{ moveBlock: { id: block.id, x: block.x, y: block.y, width: Math.max(160, snap(start.w + dx)), height: Math.max(64, snap(start.h + dy)) } }]
          : moving.map(entry => { const [bx, by] = start.at.get(entry.id); return { moveBlock: { id: entry.id, x: Math.max(0, snap(bx + dx)), y: Math.max(0, snap(by + dy)), width: entry.width, height: entry.height } }; });
        call("notes.apply", { id: note.id, edits, author: "user" }).then(refresh).catch(error => { status.textContent = errorText(error); draw(); });
      };
      const cancel = () => { node.removeEventListener("pointermove", move); node.removeEventListener("pointerup", finish); draw(); };
      node.addEventListener("pointermove", move);
      node.addEventListener("pointerup", finish);
      node.addEventListener("pointercancel", cancel);
    });
    node.addEventListener("dblclick", event => { if (!event.target.closest("button, input, a")) editCard(block.id); });
    node.addEventListener("keydown", event => { if (event.key === "Enter" && event.target === node) { event.preventDefault(); editCard(block.id); } });
    return node;
  }

  /* Editing a card: a small form in place of its content, with the fields
   * its kind has. Saving marks it as yours, so agents only suggest changes. */
  function editCard(id) {
    const block = note.blocks.find(entry => entry.id === id);
    const card = block && parseCard(block);
    const node = surface.querySelector(`[data-id="${id}"]`);
    if (!card || !node) return;
    const field = (label, value = "", multiline = false) => {
      const input = multiline ? el("textarea", { rows: "4" }) : el("input", { type: "text" });
      input.value = value;
      return [input, el("label", { class: "calc-edit-field" }, label, input)];
    };
    const [titleInput, titleRow] = field("Title", card.title);
    const rows = [titleRow];
    const inputs = { title: titleInput };
    const add = (key, label, value, multiline) => { const [input, row] = field(label, value, multiline); inputs[key] = input; rows.push(row); };
    if (["source", "product", "file"].includes(card.kind)) add("url", "Address", card.url ?? "");
    if (card.kind === "source") { add("excerpt", "Excerpt", card.excerpt ?? "", true); add("retrieved", "Read on", card.retrieved ?? ""); }
    if (card.kind === "product") { add("price", "Price", card.price ?? ""); add("attributes", "Details (one “name: value” per line)", (card.attributes ?? []).map(a => `${a.name}: ${a.value}`).join("\n"), true); }
    if (card.kind === "comparison") add("table", "Table (one row per line, cells split by |; the first row is the header)", [card.columns ?? [], ...(card.rows ?? [])].map(row => row.join(" | ")).join("\n"), true);
    if (card.kind === "chart") add("values", "Values (one “label: number” per line)", (card.values ?? []).map(v => `${v.label}: ${v.value}`).join("\n"), true);
    if (!["comparison", "chart"].includes(card.kind)) add("body", card.kind === "source" ? "Notes" : "Text (Markdown)", card.body ?? "", true);
    const lines = text => text.split("\n").map(line => line.trim()).filter(Boolean);
    const save = () => {
      const next = { ...card, title: inputs.title.value.trim() || cardLabel(card.kind) };
      delete next.proposed;
      for (const key of ["url", "excerpt", "retrieved", "price", "body"]) if (inputs[key]) next[key] = inputs[key].value.trim() || undefined;
      if (inputs.attributes) next.attributes = lines(inputs.attributes.value).map(line => { const at = line.indexOf(":"); return at < 0 ? { name: line, value: "" } : { name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() }; });
      if (inputs.table) { const table = lines(inputs.table.value).map(line => line.split("|").map(cell => cell.trim())); next.columns = table[0] ?? []; next.rows = table.slice(1); }
      if (inputs.values) next.values = lines(inputs.values.value).map(line => { const at = line.lastIndexOf(":"); return { label: line.slice(0, at).trim(), value: Number(line.slice(at + 1)) }; }).filter(v => v.label && Number.isFinite(v.value));
      run("research.updateCard", { cardId: id, card: next }, "Saved");
    };
    const form = el("form", { class: "calc-edit research-edit", onsubmit: event => { event.preventDefault(); save(); } }, rows,
      el("div", { class: "calc-edit-actions" },
        el("button", { type: "button", class: "ghost", onclick: () => call("notes.apply", { id: note.id, edits: [{ removeBlock: { id } }], author: "user" }).then(refresh) }, "Delete"),
        el("span", { class: "spacer" }),
        el("button", { type: "button", class: "ghost", onclick: () => draw() }, "Cancel"),
        el("button", { type: "submit", class: "primary" }, "Save")));
    form.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); draw(); } event.stopPropagation(); });
    node.replaceChildren(form);
    node.classList.add("editing");
    titleInput.focus();
    titleInput.select();
  }

  wrap.addEventListener("keydown", event => {
    if (event.target.closest("input, textarea, select, form")) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); history(event.shiftKey ? "notes.redo" : "notes.undo"); }
    else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") { event.preventDefault(); for (const { block } of cards()) selection.add(block.id); draw(); }
    else if ((event.key === "Backspace" || event.key === "Delete") && selectedLink) { event.preventDefault(); removeLink(selectedLink); }
    else if ((event.key === "Backspace" || event.key === "Delete") && selection.size) { event.preventDefault(); removeCards([...selection]); }
    else if (event.key === "Enter" && selectedLink) { event.preventDefault(); editLinkLabel(selectedLink); }
    else if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault();
      const target = selection.size ? surface.querySelector(`[data-id="${CSS.escape([...selection][0])}"]`) : null;
      const rect = (target ?? wrap).getBoundingClientRect();
      boardMenu({ target: target ?? wrap, clientX: rect.left + Math.min(rect.width / 2, 200), clientY: rect.top + Math.min(rect.height / 2, 120) }, lastPoint ?? { x: 48, y: 48 });
    } else if (event.key === "Escape" && (selection.size || selectedLink)) { selection.clear(); setLink(null); draw(); }
  });
  const saveTitle = debounce(() => call("notes.apply", { id: note.id, edits: [{ setTitle: { _0: title.value || "Research" } }], author: "user" }).then(next => { note = next; }), 500);
  title.addEventListener("input", saveTitle);
  // Agents fill the board while they research: it redraws as cards arrive.
  const unsubscribe = onEvent(message => {
    if (message.event === "notes.changed" && message.data.id === note.id && message.data.revision > note.revision) {
      note = message.data;
      if (document.activeElement !== title) title.value = note.title;
      if (!surface.querySelector(".editing")) draw();
      if (view === "document") setView("document");
    }
  });
  window.addEventListener("pagehide", () => { unsubscribe(); closeCanvasMenu(); }, { once: true });
  draw();
  /* For tests: the board as it stands. */
  window.limaResearch = { note: () => note, selection: () => [...selection], selectedLink: () => selectedLink };
}


// MARK: Settings → Notes

export const QUICK_NOTE_BESIDE_PREF = "notesQuickNoteBeside";
export const DAILY_TEMPLATE_PREF = "notesDailyTemplate";

/** The Notes pane of Settings: one everyday setting, the rest under Advanced. */
export function notesSettings({ advancedOpen = false } = {}) {
  const card = (heading, ...children) => el("section", { class: "card" }, heading ? el("h2", { text: heading }) : null, ...children);
  const toggle = (label, value, onChange) => {
    const box = el("input", { type: "checkbox", checked: value });
    box.addEventListener("change", () => onChange(box.checked));
    return el("label", { class: "toggle" }, box, label);
  };
  const link = (label, url) => el("button", { class: "ghost", onclick: () => bridge.openTab(url) }, label);
  const template = el("textarea", { class: "notes-template", rows: "6", spellcheck: "false", "aria-label": "Today's note template",
    placeholder: DAILY_TEMPLATE });
  template.value = prefs.get(DAILY_TEMPLATE_PREF, "") || DAILY_TEMPLATE;
  template.addEventListener("input", debounce(() => prefs.set(DAILY_TEMPLATE_PREF, template.value === DAILY_TEMPLATE ? "" : template.value), 300));
  // Where ⌥⌘N's note opens. Older profiles keep what the beside-the-page switch said.
  const place = el("select", { "aria-label": "Quick Note opens", onchange: () => prefs.set("notesQuickNotePlace", place.value) },
    [["beside", "Beside the page"], ["window", "In a small floating window"], ["tab", "In its own tab"]].map(([value, text]) => el("option", { value, text })));
  place.value = prefs.get("notesQuickNotePlace", "") || (prefs.get(QUICK_NOTE_BESIDE_PREF, "on") === "off" ? "tab" : "beside");
  // Quick Note from any app: off until you choose keys.
  const anywhere = el("select", { "aria-label": "Quick Note shortcut in any app" },
    [["", "Off"], ["ctrl+alt+cmd+n", "⌃⌥⌘N"], ["ctrl+cmd+n", "⌃⌘N"], ["alt+shift+cmd+n", "⌥⇧⌘N"]].map(([value, text]) => el("option", { value, text })));
  const anywhereStatus = el("p", { class: "muted", role: "status" });
  const paintAnywhere = () => call("shortcuts.status", {}).then(state => {
    const entry = state?.quickNote;
    anywhereStatus.textContent = !entry?.shortcut ? "Off. Lima never takes you away from another app unless you press a Lima shortcut."
      : entry.registered ? "Press it in any app: Lima comes forward with a new note ready." : "macOS didn't let Lima use those keys. Another app may use them; choose others.";
  }).catch(() => {});
  anywhere.addEventListener("change", () => call("shortcuts.quickNote", { value: anywhere.value }).then(paintAnywhere).catch(error => { anywhereStatus.textContent = errorText(error); }));
  call("shortcuts.quickNote", {}).then(value => { anywhere.value = typeof value === "string" ? value : ""; paintAnywhere(); }).catch(() => {});
  return [
    card("Notebook", link("Open Notebook", "about:lima?view=notes"), link("Note editing help", "about:lima?view=notes-help"),
      el("label", { class: "row" }, "Quick Note (⌥⌘N) opens", place),
      el("p", { class: "muted", text: "Beside the page opens the note in a split next to the web page you're reading; ⌘W closes just the note. The floating window stays above other apps until you close it." }),
      el("label", { class: "row" }, "Quick Note from any app", anywhere), anywhereStatus),
    scriptSettings(),
    el("details", { open: advancedOpen }, el("summary", { text: "Advanced" }),
      card("Today's note",
        el("p", { class: "muted", text: "“Open Today's Note” in ⌘K starts each day's note from this. {date}, {weekday} and {time} are filled in." }),
        template),
      card("Editor",
        toggle("Use the classic editor", !structuredEditorOn(), value => prefs.set(EDITOR_PREF, value ? "classic" : "structured")),
        el("p", { class: "muted", text: "The classic editor stays available for this release. Notes keep the same format in either editor. Applies to notes you open next." }))),
  ];
}

// MARK: Connected notes

/* "Linked from": the notes that link here with [[this note's title]], each
 * with the line that links. Nothing shows until a note does. */
function backlinksSection(note) {
  const list = el("ul", { class: "note-backlinks-list" });
  const section = el("section", { class: "note-backlinks", "aria-label": "Linked from", hidden: true },
    el("h2", { class: "note-backlinks-title", text: "Linked from" }), list);
  async function load() {
    let related = [];
    try { related = await call("notes.related", { id: note.id }); } catch { return; }
    const links = related.filter(item => item.linksHere ?? (!item.outgoing && !item.suggested && item.reason === "links here"));
    section.hidden = !links.length;
    list.replaceChildren(...links.map(item => el("li", {},
      el("a", { href: `about:lima?note=${encodeURIComponent(item.noteId)}`, class: "note-backlink",
        onclick: event => { if (!event.metaKey) { event.preventDefault(); bridge.openTab(`about:lima?note=${encodeURIComponent(item.noteId)}`); } } },
      el("span", { class: "note-backlink-title", text: item.title || "Untitled" }),
      item.context ? el("span", { class: "note-backlink-context", text: item.context }) : null))));
  }
  load();
  const loadSoon = debounce(load, 400);
  const off = onEvent(message => { if (message.event === "notes.changed" && message.data?.id !== note.id) loadSoon(); });
  window.addEventListener("pagehide", off, { once: true });
  return section;
}

const RELATION_LABELS ={ references: "References", relatedTopic: "Related topic", sameProject: "Same project",
  derivedFrom: "Derived from", supersedes: "Supersedes", contradicts: "Contradicts" };

/* The foot of a note: what links here, what it links to, relationships you
 * or an agent stated, and suggestions found on this Mac (shared links, tags
 * and topics) that stay suggestions until you accept them. */
function relatedSection(note) {
  const list = el("ul", { class: "note-related-list" });
  const count = el("span", { class: "muted" });
  const section = el("details", { class: "note-related" },
    el("summary", {}, "Related ", count,
      el("button", { type: "button", class: "ghost note-graph-button", onclick: event => { event.preventDefault(); bridge.openTab(`about:lima?view=graph&note=${encodeURIComponent(note.id)}`); } }, "Graph")),
    list, linkForm());
  async function load() {
    let related = [];
    try { related = await call("notes.related", { id: note.id }); } catch (error) { list.replaceChildren(el("li", { class: "muted", text: errorText(error) })); return; }
    count.textContent = related.length ? `· ${related.length}` : "";
    if (!related.length) { list.replaceChildren(el("li", { class: "muted", text: "Nothing yet. Link a note with [[its title]], or below." })); return; }
    list.replaceChildren(...related.map(item => el("li", { class: item.suggested ? "suggested" : "" },
      el("button", { type: "button", class: "note-related-title", onclick: () => bridge.openTab(`about:lima?note=${encodeURIComponent(item.noteId)}`) }, item.title || "Untitled"),
      el("span", { class: "note-related-kind", text: RELATION_LABELS[item.kind] ?? item.kind }),
      el("span", { class: "muted note-related-reason", text: item.reason }),
      item.suggested ? el("span", { class: "note-related-actions" },
        el("button", { type: "button", class: "ghost", onclick: () => call("notes.link", { from: note.id, to: item.noteId, kind: item.kind }).then(load) }, "Accept"),
        el("button", { type: "button", class: "ghost", onclick: () => call("notes.dismissRelated", { id: note.id, other: item.noteId }).then(load) }, "Dismiss"))
        : item.relationId ? el("button", { type: "button", class: "ghost", "aria-label": `Remove link to ${item.title}`, onclick: () => call("notes.unlink", { relationId: item.relationId }).then(load) }, "Remove") : null)));
  }
  function linkForm() {
    const target = el("select", { "aria-label": "Note to link" }, el("option", { value: "", text: "Link a note…" }));
    const kind = el("select", { "aria-label": "How they relate" }, Object.entries(RELATION_LABELS).map(([value, text]) => el("option", { value, text })));
    target.addEventListener("focus", async () => {
      if (target.options.length > 1) return;
      const notes = await call("notes.list").catch(() => []);
      target.append(...notes.filter(entry => entry.id !== note.id && !entry.trashed).sort((a, b) => (a.title ?? "").localeCompare(b.title ?? ""))
        .map(entry => el("option", { value: entry.id, text: entry.title || "Untitled" })));
    }, { once: true });
    return el("div", { class: "note-related-link" }, target, kind,
      el("button", { type: "button", onclick: () => { if (target.value) call("notes.link", { from: note.id, to: target.value, kind: kind.value }).then(() => { target.value = ""; load(); }); } }, "Link"));
  }
  section.addEventListener("toggle", () => { if (section.open) load(); });
  // The count shows without opening; links found later update it.
  load();
  const loadSoon = debounce(load, 400);
  const off = onEvent(message => { if (message.event === "notes.relationsChanged" || (message.event === "notes.changed" && message.data?.id !== note.id)) loadSoon(); });
  window.addEventListener("pagehide", off, { once: true });
  return section;
}

/** The Notebook graph: one navigable map of how your notes connect. Links,
 * backlinks and notes related by meaning (dashed, from the Mac's language
 * models while Search has them loaded), laid out the same way every time.
 * Choose a note to stand on it: the accent marks only that note, its links
 * and backlinks come forward, and a card lists them with Open. Moving
 * between notes is a view transition where Gecko has them. */
export async function renderNotebookGraph(app, focusId = null) {
  setPage("Notebook Graph", "note");
  // Loads the language models (in the background) so "related by meaning" can show.
  call("search.prepare", {}).catch(() => {});
  let graph;
  try { graph = await call("notes.graph", {}); } catch (error) { app.replaceChildren(el("p", { class: "error", text: errorText(error) })); return; }
  const width = Math.max(720, innerWidth - 48), height = Math.max(480, innerHeight - 160);
  const titles = new Map(graph.nodes.map(node => [node.id, node.title || "Untitled"]));
  const edges = graph.edges.map(edge => ({ ...edge }));
  const positions = graphLayout(graph.nodes, graph.edges, width, height);
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "note-graph notebook-graph");
  svg.setAttribute("role", "img");
  const defs = document.createElementNS(NS, "defs");
  defs.innerHTML = '<marker id="graph-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z" fill="context-stroke"/></marker>';
  svg.append(defs);
  const edgeLayer = document.createElementNS(NS, "g");
  svg.append(edgeLayer);
  const nodes = el("div", { class: "note-graph-nodes" });
  const buttons = new Map();
  const lines = [];
  let focus = null;

  /** A note with no links yet (the one you came from, or one related by
   * meaning) sits near the note you're on. */
  function place(id, near) {
    if (positions.has(id)) return;
    const from = positions.get(near) ?? { x: width / 2, y: height / 2 };
    const count = [...positions.values()].filter(point => point.extra === near).length;
    const angle = -Math.PI / 2 + count * 0.9;
    positions.set(id, { x: Math.min(width - 60, Math.max(60, from.x + Math.cos(angle) * 120)), y: Math.min(height - 24, Math.max(24, from.y + Math.sin(angle) * 90)), extra: near });
  }
  function nodeButton(id) {
    if (buttons.has(id)) return buttons.get(id);
    const at = positions.get(id);
    const title = titles.get(id) || "Untitled";
    const button = el("button", { type: "button", class: "note-graph-node", "data-id": id,
      style: { left: `${(at.x / width) * 100}%`, top: `${(at.y / height) * 100}%` },
      title: `${title}: choose to see its connections, double-click to open`,
      onclick: () => setFocus(id), ondblclick: () => bridge.openTab(`about:lima?note=${encodeURIComponent(id)}`) }, title);
    const links = graph.nodes.find(node => node.id === id)?.links ?? 0;
    button.style.fontSize = `${Math.min(15, 11 + links)}px`;
    nodes.append(button);
    buttons.set(id, button);
    return button;
  }
  function edgeLine(edge) {
    const a = positions.get(edge.from), b = positions.get(edge.to);
    if (!a || !b) return null;
    const line = document.createElementNS(NS, "line");
    for (const [key, value] of Object.entries({ x1: a.x, y1: a.y, x2: b.x, y2: b.y })) line.setAttribute(key, value);
    line.setAttribute("class", `note-graph-edge${edge.meaning ? " meaning" : ""}`);
    line.dataset.from = edge.from;
    line.dataset.to = edge.to;
    edgeLayer.append(line);
    lines.push(line);
    return line;
  }
  for (const node of graph.nodes) nodeButton(node.id);
  for (const edge of edges) edgeLine(edge);

  const card = el("aside", { class: "graph-focus-card", "aria-live": "polite", hidden: true });
  const listOf = (label, ids, kind) => ids.length ? el("section", { class: "graph-focus-group", "data-kind": kind },
    el("h3", { text: `${label} · ${ids.length}` }),
    el("ul", {}, ids.slice(0, 8).map(id => el("li", {}, el("button", { type: "button", class: "link", onclick: () => setFocus(id) }, titles.get(id) || "Untitled"))))) : null;

  /** Meaning neighbours for a note, once its related list is in. */
  const askedMeaning = new Set();
  async function addMeaning(id) {
    if (askedMeaning.has(id)) return;
    askedMeaning.add(id);
    const related = await call("notes.related", { id }).catch(() => []);
    const found = meaningEdges(related, id).filter(edge => !edges.some(other => other.meaning && other.from === edge.from && other.to === edge.to));
    if (!found.length) { if (!document.hidden) setTimeout(() => { askedMeaning.delete(id); }, 4000); return; }
    for (const edge of found) {
      if (!titles.has(edge.to)) titles.set(edge.to, edge.title || "Untitled");
      place(edge.to, id);
      nodeButton(edge.to);
      edges.push(edge);
      edgeLine(edge);
    }
    if (focus === id) paint();
  }

  function paint() {
    const near = focus ? graphNeighbors(edges, focus) : null;
    const lit = new Set(near ? [focus, ...near.links, ...near.backlinks, ...near.meaning] : []);
    for (const [id, button] of buttons) {
      button.classList.toggle("focus", id === focus);
      button.classList.toggle("faded", !!focus && !lit.has(id));
      button.setAttribute("aria-current", String(id === focus));
      button.style.viewTransitionName = id === focus ? "graph-focus" : "";
    }
    for (const line of lines) {
      const { from, to } = line.dataset;
      const touches = !!focus && (from === focus || to === focus);
      line.classList.toggle("faded", !!focus && !touches);
      line.classList.toggle("link", touches && from === focus && !line.classList.contains("meaning"));
      line.classList.toggle("backlink", touches && to === focus && !line.classList.contains("meaning"));
      if (touches && !line.classList.contains("meaning")) line.setAttribute("marker-end", "url(#graph-arrow)");
      else line.removeAttribute("marker-end");
    }
    card.hidden = !focus;
    if (focus) {
      card.replaceChildren(
        el("header", {}, el("strong", { text: titles.get(focus) || "Untitled" }),
          el("button", { type: "button", class: "primary", onclick: () => bridge.openTab(`about:lima?note=${encodeURIComponent(focus)}`) }, "Open")),
        listOf("Links to", near.links, "link"), listOf("Linked from", near.backlinks, "backlink"), listOf("Related by meaning", near.meaning, "meaning"),
        !near.links.length && !near.backlinks.length && !near.meaning.length
          ? el("p", { class: "muted", text: "No connections yet. Link notes with [[their title]]." }) : null);
    }
    svg.setAttribute("aria-label", focus ? `${titles.get(focus) || "Untitled"} and ${lit.size - 1} connected notes` : `${graph.nodes.length} linked notes`);
  }
  function setFocus(id) {
    if (!id || !titles.has(id)) return;
    viewTransition(() => {
      focus = id;
      paint();
    });
    buttons.get(id)?.focus({ preventScroll: true });
    addMeaning(id);
  }

  const filter = el("input", { type: "search", placeholder: "Find a note", "aria-label": "Find a note in the graph" });
  filter.addEventListener("input", () => {
    const query = filter.value.trim().toLowerCase();
    const hits = new Set([...titles].filter(([, title]) => query && title.toLowerCase().includes(query)).map(([id]) => id));
    for (const [id, button] of buttons) button.classList.toggle("dimmed", !!query && !hits.has(id));
    for (const line of lines) line.classList.toggle("dimmed", !!query && !hits.has(line.dataset.from) && !hits.has(line.dataset.to));
  });
  filter.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    const query = filter.value.trim().toLowerCase();
    const hit = [...titles].find(([, title]) => query && title.toLowerCase().includes(query));
    if (hit) setFocus(hit[0]);
  });
  // Esc steps off the note you're on.
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && focus && document.activeElement !== filter) viewTransition(() => { focus = null; paint(); });
  });
  const legend = el("span", { class: "graph-legend muted", "aria-hidden": "true" },
    el("span", { class: "graph-key link" }, "Links"), el("span", { class: "graph-key backlink" }, "Backlinks"), el("span", { class: "graph-key meaning" }, "Related by meaning"));
  app.replaceChildren(bar("Notebook Graph", filter, legend,
      el("span", { class: "muted", text: graph.nodes.length ? `${graph.nodes.length} linked notes · ${graph.edges.length} links` : "" })),
    graph.nodes.length || focusId ? el("div", { class: "note-graph-wrap", style: { aspectRatio: `${width} / ${height}` } }, svg, nodes, card)
      : el("div", { class: "page narrow" }, el("p", { class: "muted", text: "Link notes with [[their title]] and they appear here, joined by their links." })));
  if (focusId) {
    if (!titles.has(focusId)) {
      const note = await call("notes.get", { id: focusId }).catch(() => null);
      if (note) { titles.set(focusId, note.title || "Untitled"); place(focusId, null); nodeButton(focusId); }
    }
    if (titles.has(focusId)) setFocus(focusId);
  }
  paint();
}

/** A deterministic force layout: same notes and links, same picture. */
export function graphLayout(nodes, edges, width, height) {
  const positions = new Map();
  const count = Math.max(1, nodes.length);
  nodes.forEach((node, index) => {
    const angle = index * 2.399963; // the golden angle, so nothing starts on top of anything
    const radius = Math.sqrt((index + 0.5) / count) * Math.min(width, height) * 0.45;
    positions.set(node.id, { x: width / 2 + Math.cos(angle) * radius, y: height / 2 + Math.sin(angle) * radius, dx: 0, dy: 0 });
  });
  // A few notes stay close together; many spread over the page.
  const ideal = Math.min(170, Math.sqrt((width * height) / count) * 0.6);
  for (let step = 0; step < 220 && nodes.length > 1 && nodes.length <= 400; step++) {
    const heat = ideal * (1 - step / 220) * 0.1;
    for (const a of positions.values()) { a.dx = 0; a.dy = 0; }
    const list = [...positions.values()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        let dx = a.x - b.x, dy = a.y - b.y;
        const distance = Math.max(1, Math.hypot(dx, dy));
        const push = (ideal * ideal) / distance / distance;
        dx *= push; dy *= push;
        a.dx += dx; a.dy += dy; b.dx -= dx; b.dy -= dy;
      }
    }
    for (const edge of edges) {
      const a = positions.get(edge.from), b = positions.get(edge.to);
      if (!a || !b) continue;
      const dx = a.x - b.x, dy = a.y - b.y;
      const distance = Math.max(1, Math.hypot(dx, dy));
      const pull = distance / ideal;
      a.dx -= dx * pull * 0.5; a.dy -= dy * pull * 0.5; b.dx += dx * pull * 0.5; b.dy += dy * pull * 0.5;
    }
    for (const point of list) {
      const length = Math.max(1, Math.hypot(point.dx, point.dy));
      point.x = Math.min(width - 40, Math.max(40, point.x + (point.dx / length) * Math.min(length, heat)));
      point.y = Math.min(height - 20, Math.max(20, point.y + (point.dy / length) * Math.min(length, heat)));
    }
  }
  return positions;
}

