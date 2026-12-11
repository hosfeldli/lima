/* Panels around a note: the note switcher (⌘O), the outline and backlinks
 * pane, version history with a visual diff and one-paragraph restore, the
 * template questions, and the status line. */
import { bridge, call, debounce, el, errorText, icon, onEvent, prefs, relativeTime } from "./lib.js";
import { noteOutline } from "./note-format.sys.mjs";
import { notePath } from "./notebook.sys.mjs";
import { rankNotes, rememberNote } from "./fuzzy.sys.mjs";
import { hunkLabel, wordDiff } from "./note-diff.sys.mjs";
import { fillTemplateVariables, templateVariables } from "./note-templates.sys.mjs";

// MARK: Note switcher

export const RECENT_NOTES = "notesRecent";
export const recentNotes = () => { try { const list = JSON.parse(prefs.get(RECENT_NOTES, "[]")); return Array.isArray(list) ? list : []; } catch { return []; } };
/** A note was opened: it leads the switcher next time. */
export function noteOpened(id) {
  try { prefs.set(RECENT_NOTES, JSON.stringify(rememberNote(recentNotes(), id))); } catch {}
}

let switcherOpen = null;
/** ⌘O: every note by fuzzy title, the ones you used lately first. Return
 * opens it here, ⌘Return in a new tab. */
export async function openSwitcher({ currentId = null } = {}) {
  if (switcherOpen) { switcherOpen.querySelector("input")?.focus(); return; }
  const input = el("input", { type: "search", class: "switcher-input", placeholder: "Go to a note…", "aria-label": "Note name", autocomplete: "off", spellcheck: "false",
    role: "combobox", "aria-expanded": "true", "aria-controls": "note-switcher-list", "aria-autocomplete": "list" });
  const list = el("ul", { class: "switcher-list", id: "note-switcher-list", role: "listbox", "aria-label": "Notes" });
  const hint = el("p", { class: "switcher-hint muted", text: "↑↓ to choose · Return to open · ⌘Return in a new tab · Esc to close" });
  const scrim = el("div", { class: "switcher-scrim" });
  const box = el("div", { class: "note-switcher", role: "dialog", "aria-modal": "true", "aria-label": "Go to a note" }, input, list, hint);
  switcherOpen = el("div", { class: "switcher-layer" }, scrim, box);
  document.body.append(switcherOpen);
  input.focus();
  let notes = [];
  let shown = [];
  let index = 0;
  const close = () => { switcherOpen?.remove(); switcherOpen = null; };
  const open = (entry, newTab) => {
    if (!entry) return;
    close();
    const url = `about:lima?note=${encodeURIComponent(entry.note.id)}`;
    if (newTab) bridge.openTab(url);
    else location.href = url;
  };
  const mark = (title, positions) => {
    const set = new Set(positions);
    const out = [];
    [...title].forEach((char, at) => {
      if (set.has(at)) out.push(el("mark", { text: char }));
      else if (typeof out.at(-1) === "string") out[out.length - 1] += char;
      else out.push(char);
    });
    return out;
  };
  const paint = () => {
    shown = rankNotes(notes.filter(note => note.id !== currentId), input.value, { recent: recentNotes(), limit: 40 });
    index = Math.min(index, Math.max(0, shown.length - 1));
    list.replaceChildren(...shown.map((entry, at) => el("li", { role: "option", id: `switcher-${at}`, "aria-selected": String(at === index), class: "switcher-item",
      onmousedown: event => event.preventDefault(), onclick: event => open(entry, event.metaKey), onmousemove: () => { if (index !== at) { index = at; select(); } } },
    icon(entry.note.kind === "canvas" ? "canvas" : "note"),
    el("span", { class: "switcher-title" }, mark(entry.note.title || "Untitled", entry.positions)),
    entry.note.folder ? el("span", { class: "switcher-folder muted", text: entry.note.folder.replace(/\//g, " › ") }) : null,
    el("span", { class: "switcher-time muted", text: entry.note.modifiedAt ? relativeTime(entry.note.modifiedAt) : "" }))));
    if (!shown.length) list.append(el("li", { class: "muted switcher-empty", text: notes.length ? "No notes match." : "Loading…" }));
    select();
  };
  const select = () => {
    for (const item of list.querySelectorAll("[role='option']")) item.setAttribute("aria-selected", String(item.id === `switcher-${index}`));
    input.setAttribute("aria-activedescendant", `switcher-${index}`);
    list.querySelector(`#switcher-${index}`)?.scrollIntoView({ block: "nearest" });
  };
  input.addEventListener("input", () => { index = 0; paint(); });
  input.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); index = (index + (event.key === "ArrowDown" ? 1 : shown.length - 1)) % Math.max(1, shown.length); select(); }
    else if (event.key === "Enter") { event.preventDefault(); open(shown[index], event.metaKey || event.ctrlKey); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
  });
  scrim.addEventListener("click", close);
  paint();
  try {
    const [list, tree] = await Promise.all([call("notes.list"), bridge.browser("noteFolders").catch(() => ({ folders: [] }))]);
    const folderOf = new Map();
    for (const folder of tree?.folders ?? []) for (const entry of folder.notes ?? []) folderOf.set(entry.id, notePath(folder.path ?? folder.title));
    notes = list.filter(note => !note.trashed).map(note => ({ ...note, folder: folderOf.get(note.id) ?? "" }));
    if (switcherOpen) paint();
  } catch (error) { list.replaceChildren(el("li", { class: "error", text: errorText(error) })); }
}

/** ⌘O anywhere in the Notebook opens the switcher; ⌘P still prints. ⌃⌘O is the outline pane. */
export function switcherKey(currentId = null) {
  const key = event => {
    if (!(event.metaKey || event.ctrlKey) || (event.metaKey && event.ctrlKey) || event.shiftKey || event.altKey || event.isComposing || event.key.toLowerCase() !== "o") return;
    event.preventDefault();
    event.stopPropagation();
    openSwitcher({ currentId });
  };
  document.addEventListener("keydown", key, true);
  return () => document.removeEventListener("keydown", key, true);
}

// MARK: Outline and backlinks pane

export const PANE_PREF = "notesSidePane";

/** The pane beside a note: its outline (the heading you're in marked) and
 * the notes that link to, embed or mention it. */
export function sidePane(view, PM, { fold, goToBlock, noteId }) {
  const tabs = { outline: el("button", { type: "button", role: "tab", class: "pane-tab", "aria-selected": "true" }, "Outline"),
    backlinks: el("button", { type: "button", role: "tab", class: "pane-tab", "aria-selected": "false" }, "Backlinks") };
  const filter = el("input", { type: "search", placeholder: "Find a heading", "aria-label": "Find a heading", autocomplete: "off" });
  const outline = el("ol", { class: "pane-outline", "aria-label": "Headings" });
  const links = el("ul", { class: "pane-backlinks", "aria-label": "Notes that link here" });
  const outlinePage = el("div", { class: "pane-page", role: "tabpanel" }, filter, outline);
  const linksPage = el("div", { class: "pane-page", role: "tabpanel", hidden: true }, links);
  const close = el("button", { type: "button", class: "ghost pane-close", "aria-label": "Close the pane", title: "Close (⌃⌘O)" }, icon("close"));
  const pane = el("aside", { class: "note-pane", "aria-label": "Outline and backlinks", hidden: true },
    el("header", { role: "tablist" }, tabs.outline, tabs.backlinks, close), outlinePage, linksPage);
  let tab = "outline";
  const show = name => {
    tab = name;
    tabs.outline.setAttribute("aria-selected", String(name === "outline"));
    tabs.backlinks.setAttribute("aria-selected", String(name === "backlinks"));
    outlinePage.hidden = name !== "outline";
    linksPage.hidden = name !== "backlinks";
    if (name === "backlinks") loadLinks();
  };
  tabs.outline.addEventListener("click", () => show("outline"));
  tabs.backlinks.addEventListener("click", () => show("backlinks"));

  const positions = () => { const out = []; let pos = 0; view.state.doc.forEach(node => { out.push(pos); pos += node.nodeSize; }); return out; };
  function paintOutline() {
    if (pane.hidden) return;
    const entries = noteOutline(view.state.doc);
    const query = filter.value.trim().toLowerCase();
    const here = view.state.selection.$from.depth >= 1 ? view.state.selection.$from.index(0) : 0;
    const current = [...entries].reverse().find(entry => entry.index <= here);
    const top = Math.min(...entries.map(entry => entry.level));
    const { folded } = fold.key.getState(view.state);
    const starts = positions();
    const shown = entries.filter(entry => !query || entry.text.toLowerCase().includes(query));
    outline.replaceChildren(...shown.map(entry => el("li", { style: { paddingInlineStart: `${(entry.level - top) * 12}px` } },
      el("button", { type: "button", class: `ghost fold-mini${folded.has(starts[entry.index]) ? " folded" : ""}`, "aria-label": "Fold or unfold",
        onclick: () => { view.dispatch(view.state.tr.setMeta(fold.key, { toggle: starts[entry.index] })); paintOutline(); } }, icon("chevron")),
      el("button", { type: "button", class: "pane-heading", "aria-current": entry === current ? "location" : null, onclick: () => goToBlock(entry.index) }, entry.text))));
    if (!shown.length) outline.append(el("li", { class: "muted", text: entries.length ? "No headings match." : "Headings you add show here." }));
  }
  let loaded = false;
  async function loadLinks() {
    if (pane.hidden) return;
    try {
      const found = await call("notes.backlinks", { id: noteId });
      loaded = true;
      const label = { link: "links here", embed: "embeds a block", mention: "mentions this note" };
      links.replaceChildren(...found.map(item => el("li", {},
        el("a", { href: `about:lima?note=${encodeURIComponent(item.noteId)}`, class: "pane-backlink", onclick: event => {
          if (event.metaKey) return;
          event.preventDefault();
          bridge.openTab(`about:lima?note=${encodeURIComponent(item.noteId)}`);
        } }, el("strong", { text: item.title || "Untitled" }), el("span", { class: "muted pane-via", text: label[item.via] ?? item.via }),
        item.context ? el("span", { class: "pane-context", text: item.context }) : null))));
      if (!found.length) links.append(el("li", { class: "muted", text: "No note links here yet. Type [[ in another note, or @ to mention this one." }));
      tabs.backlinks.textContent = found.length ? `Backlinks ${found.length}` : "Backlinks";
    } catch (error) { links.replaceChildren(el("li", { class: "error", text: errorText(error) })); }
  }
  filter.addEventListener("input", paintOutline);
  const paintSoon = debounce(paintOutline, 120);
  const linksSoon = debounce(loadLinks, 400);
  const off = onEvent(message => { if (message.event === "notes.changed" && message.data?.id !== noteId && loaded) linksSoon(); });
  const setOpen = open => {
    pane.hidden = !open;
    document.body.classList.toggle("note-pane-open", open);
    prefs.set(PANE_PREF, open ? tab : "");
    if (open) { paintOutline(); if (tab === "backlinks") loadLinks(); }
  };
  close.addEventListener("click", () => setOpen(false));
  const saved = prefs.get(PANE_PREF, "");
  if (saved) { tab = saved === "backlinks" ? "backlinks" : "outline"; setOpen(true); show(tab); }
  return {
    node: pane,
    changed: paintSoon,
    toggle(which) {
      if (!pane.hidden && (!which || which === tab)) return setOpen(false);
      setOpen(true);
      show(which ?? tab);
    },
    destroy: off,
  };
}

// MARK: Version history

/** Earlier versions, compared with now paragraph by paragraph (the words
 * that changed marked), with Restore for one paragraph or the whole version. */
export async function revisionsPanel(note, { restoreVersion, restoreParagraph, flush }) {
  const list = el("ul", { class: "version-list" });
  const diff = el("div", { class: "version-diff", "aria-live": "polite" });
  const restoreAll = el("button", { type: "button", class: "primary", disabled: true }, "Restore This Version");
  const status = el("p", { class: "muted", role: "status" });
  const close = el("button", { type: "button", class: "ghost", "aria-label": "Close" }, "Done");
  const panel = el("div", { class: "note-sheet revisions-sheet", role: "dialog", "aria-label": "Version History" },
    el("header", {}, el("strong", { text: "Version History" }), close),
    el("div", { class: "version-columns" }, list, diff), el("div", { class: "row" }, status, el("span", { class: "spacer" }), restoreAll));
  const done = () => { panel.remove(); document.removeEventListener("keydown", key, true); };
  const key = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); done(); } };
  close.addEventListener("click", done);
  document.addEventListener("keydown", key, true);
  document.body.append(panel);
  let versions = [];
  try { await flush(); versions = await call("notes.history", { id: note().id }); } catch (error) { status.textContent = errorText(error); return; }
  if (!versions.length) { list.append(el("li", { class: "muted", text: "Earlier versions appear here as you edit: one before each burst of writing, and one before an app or a restore changes the note." })); return; }
  let chosen = null;
  const words = parts => parts.map(part => part.kind === "same" ? part.text : el(part.kind === "added" ? "ins" : "del", { text: part.text }));
  async function pick(version, button) {
    for (const other of list.querySelectorAll("button")) other.setAttribute("aria-pressed", String(other === button));
    chosen = version;
    try {
      const changes = await call("notes.revisionDiff", { id: note().id, revision: version.revision });
      restoreAll.disabled = !changes.length;
      if (!changes.length) { diff.replaceChildren(el("p", { class: "muted", text: "Same as the note now." })); return; }
      diff.replaceChildren(el("p", { class: "muted", text: `${changes.length} ${changes.length === 1 ? "paragraph differs" : "paragraphs differ"} from now. Struck-out words are only in this version; underlined words are only in the note now.` }),
        el("ol", { class: "revision-changes" }, changes.map(change => el("li", { class: `revision-change ${change.kind}`, "aria-label": hunkLabel(change) },
          el("div", { class: "revision-text" }, change.kind === "changed" ? words(wordDiff(change.before, change.after))
            : change.kind === "added" ? el("ins", { text: change.after }) : el("del", { text: change.before })),
          el("button", { type: "button", class: "ghost revision-restore", onclick: async event => {
            event.currentTarget.disabled = true;
            try {
              await restoreParagraph(version, change);
              status.textContent = change.kind === "added" ? "Removed that paragraph. ⌘Z puts it back." : "Restored that paragraph. ⌘Z undoes it.";
              await pick(version, button);
            } catch (error) { status.textContent = errorText(error); }
          } }, change.kind === "added" ? "Remove" : "Restore Paragraph")))));
    } catch (error) { diff.replaceChildren(el("p", { class: "error", text: errorText(error) })); }
  }
  list.append(...versions.map(version => {
    const button = el("button", { type: "button", class: "version-entry", "aria-pressed": "false" },
      el("strong", { text: new Date(version.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }),
      el("span", { class: "muted", text: `${relativeTime(version.at)} · ${version.words} words${version.replacedBy.startsWith("agent:") ? " · before an app's edit" : version.replacedBy === "restore" ? " · before a restore" : ""}` }));
    button.addEventListener("click", () => pick(version, button));
    return el("li", {}, button);
  }));
  restoreAll.addEventListener("click", async () => {
    if (!chosen) return;
    restoreAll.disabled = true;
    try { await restoreVersion(chosen); done(); }
    catch (error) { status.textContent = errorText(error); restoreAll.disabled = false; }
  });
  list.querySelector("button")?.click();
}

// MARK: Templates

/** Asks a template's questions, then hands back its filled-in text. Without
 * questions it fills in straight away. */
export function askTemplate(template, { title = "" } = {}) {
  const questions = templateVariables(template.markdown);
  if (!questions.length) return Promise.resolve(fillTemplateVariables(template.markdown, { title }));
  return new Promise(resolve => {
    const inputs = questions.map(question => {
      const input = question.choices.length
        ? el("select", { "aria-label": question.name }, question.choices.map(choice => el("option", { value: choice, text: choice })))
        : el("input", { type: "text", "aria-label": question.name, placeholder: question.default || question.name, autocomplete: "off" });
      if (question.choices.length) input.value = question.default;
      return { question, input };
    });
    const finish = values => { panel.remove(); document.removeEventListener("keydown", key, true); resolve(values); };
    const key = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(null); } };
    const panel = el("form", { class: "note-sheet template-sheet", role: "dialog", "aria-label": `${template.name} template`, onsubmit: event => {
      event.preventDefault();
      const values = Object.fromEntries(inputs.map(({ question, input }) => [question.name, input.value.trim() || question.default]));
      finish(fillTemplateVariables(template.markdown, { values, title }));
    } },
    el("header", {}, el("strong", { text: template.name }), el("button", { type: "button", class: "ghost", onclick: () => finish(null) }, "Cancel")),
    inputs.map(({ question, input }) => el("label", { class: "value-form-field" }, el("span", { text: question.name }), input)),
    el("div", { class: "row" }, el("span", { class: "spacer" }), el("button", { type: "submit", class: "primary" }, "Use Template")));
    document.addEventListener("keydown", key, true);
    document.body.append(panel);
    inputs[0]?.input.focus();
  });
}

// MARK: Status line

/** About how long the note takes to read: 230 words a minute. */
export const readingMinutes = words => Math.max(1, Math.round(words / 230));

/** "1,204 words · 6 min read · Edited 2 min ago". */
export function statusText({ words, picked = 0, modifiedAt = 0, saving = false }) {
  const total = `${words.toLocaleString()} ${words === 1 ? "word" : "words"}`;
  const parts = [picked ? `${picked.toLocaleString()} of ${total}` : total];
  if (words) parts.push(`${readingMinutes(words)} min read`);
  if (saving) parts.push("Saving…");
  else if (modifiedAt) parts.push(`Edited ${relativeTime(modifiedAt)}`);
  return parts.join(" · ");
}
