/* Review Cleanup (about:lima?view=cleanup): the full page for what the
 * broom's arrow offers, with the same model as the side panel
 * (LimaCleanupPanel): each suggestion has ✓ to make it and ✕ to dismiss it,
 * and Approve All makes the rest. Next to them, Now is the sidebar as it is
 * and After is the sidebar once the suggestions still listed are made.
 * Lima checks each change again before making it; every approval is one
 * Cleanup run with its toast and Undo (LimaToast, so ⌘Z and ⌘K's undo
 * history have it too). Clear, below, is Clear All for this window: its
 * temporary tabs only, with what it would close and keep listed first. */
import { bar, bridge, el, errorText, icon, relativeTime, setPage } from "./lib.js";
import { skeleton, toast } from "./components.js";
import { SUGGESTION_ORDER, cleanupSummary, panelItems, previewLayout } from "./tab-cleanup.sys.mjs";

const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;
/** Rows shown per column before "and N more". */
const COMPARE_ROWS = 48;
/** The order Review lists suggestions in: the brief's offers first. */
const ORDER = SUGGESTION_ORDER;

/** Suggestions you dismissed on this page, per scope, until it closes. */
const dismissed = new Map();

export async function renderCleanup(app, start) {
  setPage("Review Cleanup", "broom");
  const status = el("span", { class: "muted", role: "status" });
  const approveAll = el("button", { class: "primary", disabled: true }, "Approve All");
  const scopes = el("select", { "aria-label": "What to clean up" });
  const groups = el("div", { class: "cleanup-groups" });
  const now = el("div", { class: "cleanup-side", "aria-label": "Your sidebar now" });
  const after = el("div", { class: "cleanup-side", "aria-label": "Your sidebar after the suggestions listed" });
  const compare = el("section", { class: "cleanup-compare", "aria-label": "Before and after" },
    el("div", { class: "cleanup-compare-head" }, el("h2", { text: "Now" }), el("h2", { text: "After" })),
    el("div", { class: "cleanup-compare-body" }, now, after));
  const side = el("div", { class: "cleanup-more" });
  const body = el("main", { class: "page cleanup-page" },
    // The bar names the page; the heading reads as what you're doing: "Clean up [Current window]".
    el("div", { class: "cleanup-scope" }, el("label", {}, el("span", { text: "Clean up" }), scopes)),
    el("p", { class: "muted cleanup-intro", text: "✓ makes a change and ✕ dismisses it, as in the panel beside the sidebar. After shows your sidebar once the suggestions still listed are made. They come from your tabs' titles, addresses, folders and when you last used them, worked out on this Mac." }),
    el("div", { class: "cleanup-review" }, groups, compare),
    side);
  app.replaceChildren(bar("Review Cleanup", status, el("button", { class: "ghost", onclick: () => analyze() }, "Check again"), approveAll), body);
  let result;
  let items = [];
  let busy = false;
  let scope = start === "" ? null : start ?? undefined;
  const same = value => value === null ? "" : value;
  const hiddenHere = () => {
    const key = same(scope);
    if (!dismissed.has(key)) dismissed.set(key, new Set());
    return dismissed.get(key);
  };
  const listed = () => items.filter(item => !hiddenHere().has(item.id));

  /** "3 tabs closed · Undo", in the window's toast. */
  function done(result, fallback = "Nothing changed") {
    const text = cleanupSummary(result);
    const skipped = result.skipped ? `Lima left ${count(result.skipped, "tab")} as ${result.skipped === 1 ? "it was" : "they were"}: in use now, or changed since you looked` : "";
    if (text) toast(text, "ok", "check", { detail: skipped, undo: () => undoRun(result.id) });
    else toast(fallback, "ok", "check", { detail: skipped || "Those tabs are in use now, or changed since" });
  }
  async function undoRun(id) {
    try {
      const { restored = 0, kept } = await bridge.browser("cleanupUndo", { id });
      await analyze();
      toast(restored ? `${count(restored, "tab")} back` : "Undone", "ok", "undo",
        { detail: kept ? `${count(kept, "thing")} you've changed since stayed as ${kept === 1 ? "it is" : "they are"}` : "" });
    } catch (error) {
      await analyze();
      toast("Couldn't undo all of it", "bad", "warning", { detail: errorText(error) });
    }
  }
  async function analyze() {
    if (!result) groups.replaceChildren(skeleton(4));
    try { result = await bridge.browser("cleanupAnalyze", { scope }); } catch (error) {
      groups.replaceChildren(el("p", { class: "error", text: errorText(error) }));
      return;
    }
    result.suggestions.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
    scope = result.scope;
    items = panelItems(result.suggestions);
    draw();
    await drawClear();
  }
  function tally() {
    const left = listed().length;
    status.textContent = left ? count(left, "suggestion") : "";
    approveAll.disabled = busy || !left;
    approveAll.textContent = left > 1 ? `Approve All (${left})` : "Approve All";
    drawCompare();
  }

  // MARK: Before and after
  /** One column: the sidebar's sections, folders and groups with their tabs. */
  function column(node, sections, marks = null) {
    let shown = 0;
    let hidden = 0;
    const row = (item, depth = 0) => {
      if (shown >= COMPARE_ROWS) { hidden++; return null; }
      shown++;
      const state = marks?.get(item.id) ?? (marks ? null : item.made ? "new" : item.changed ? "changed" : null);
      const favicon = typeof item.icon === "string" && /^(data:image\/|resource:\/\/lima-ui\/)/.test(item.icon)
        ? el("img", { src: item.icon, alt: "" }) : el("span", { class: "cleanup-dot", "aria-hidden": "true" });
      return el("li", { class: "cleanup-row", "data-state": state, "data-tab": item.id, style: depth ? `--depth:${depth}` : null },
        item.unloaded ? el("span", { class: "cleanup-unloaded", "aria-label": "Unloaded" }) : null, favicon,
        el("span", { class: "cleanup-row-title", title: item.title, text: item.title || "New Tab" }));
    };
    const group = item => {
      const state = marks?.get(item.id) ?? (marks ? null : item.made ? "new" : null);
      const head = el("li", { class: `cleanup-row cleanup-row-${item.kind}`, "data-state": state },
        icon(item.kind === "folder" ? "folder" : "tab"), el("span", { class: "cleanup-row-title", text: item.label || (item.kind === "split" ? "Split view" : "Group") }));
      shown++;
      return [head, ...item.tabs.map(tab => row(tab, 1))];
    };
    const parts = sections.filter(section => section.rows.length).flatMap(section => [
      el("p", { class: "cleanup-side-label", text: section.label }),
      el("ul", {}, section.rows.flatMap(item => item.tabs ? group(item) : [row(item)]).filter(Boolean)),
    ]);
    if (hidden) parts.push(el("p", { class: "muted cleanup-side-more", text: `and ${hidden} more` }));
    node.replaceChildren(...parts.length ? parts : [el("p", { class: "muted", text: "No tabs here." })]);
  }
  function drawCompare() {
    const layout = result?.layout;
    compare.hidden = !layout;
    if (!layout) return;
    const keys = new Set(listed().flatMap(item => item.keys));
    const changes = result.suggestions.flatMap(suggestion => suggestion.changes).filter(change => keys.has(change.key));
    // In Now, mark what the listed suggestions would close, move or rename.
    const marks = new Map(changes.map(change => [change.tabId ?? change.folderId ?? change.groupId,
      ["close", "archive", "removeFolder", "removeGroup"].includes(change.action) ? "gone" : "changed"]));
    column(now, layout, marks);
    column(after, previewLayout(layout, changes));
  }
  /** Pointing at a suggestion outlines its tabs in Now, as the panel outlines them in the sidebar. */
  function point(item) {
    for (const node of now.querySelectorAll("[data-pointed]")) node.removeAttribute("data-pointed");
    for (const id of item?.tabIds ?? []) now.querySelector(`[data-tab="${CSS.escape(id)}"]`)?.setAttribute("data-pointed", "");
  }

  function draw() {
    scopes.replaceChildren(...result.scopes.map(item => el("option", { value: same(item.id), selected: item.id === scope,
      text: item.kind === "window" ? item.label : `Folder: ${item.label}` })));
    const shown = listed();
    const sections = result.suggestions.map(suggestion => [suggestion, shown.filter(item => item.group === suggestion.id)]).filter(([, rows]) => rows.length);
    groups.replaceChildren(...sections.length ? sections.map(([suggestion, rows]) => group(suggestion, rows)) : [el("div", { class: "cleanup-tidy" },
      icon("check"), el("h2", { text: `${result.scopeTitle} is tidy` }),
      el("p", { class: "muted", text: result.scopes.length > 1 && scope !== null ? "Nothing to suggest here. Choose Current window to look at all tabs." : "Lima has nothing to suggest." }))]);
    tally();
    side.replaceChildren(...[scope === null ? clearing : null, recent(), protectedList(result.protected, "Left alone")].filter(Boolean));
  }
  function group(suggestion, rows) {
    const heading = `cleanup-${suggestion.id}`;
    return el("section", { class: "cleanup-group", "data-group": suggestion.id, "aria-labelledby": heading },
      el("header", {}, el("h2", { id: heading, text: suggestion.title }), el("span", { class: "num", text: String(rows.length) })),
      el("p", { class: "muted", text: suggestion.detail }),
      el("ul", { onmouseleave: () => point(null) }, rows.map(item => el("li", { "data-id": item.id, onmouseenter: () => point(item), onfocusin: () => point(item) },
        el("div", { class: "cleanup-item" },
          el("span", { class: "cleanup-copy" }, el("span", { class: "cleanup-title", title: item.title, text: item.title }),
            item.detail ? el("span", { class: "muted", text: item.detail }) : null),
          el("span", { class: "cleanup-action", text: item.action }),
          el("span", { class: "cleanup-choice" },
            el("button", { type: "button", class: "cleanup-approve", title: item.action, "aria-label": `Approve: ${item.action}, ${item.title}`, onclick: () => approve([item]) }, icon("check")),
            el("button", { type: "button", class: "cleanup-dismiss", title: "Dismiss", "aria-label": `Dismiss: ${item.title}`, onclick: () => dismiss(item) }, icon("close"))))))));
  }
  function dismiss(item) {
    hiddenHere().add(item.id);
    // Focus moves on to the next suggestion, as in the panel.
    const row = groups.querySelector(`li[data-id="${CSS.escape(item.id)}"]`);
    const nextId = (row?.nextElementSibling ?? row?.previousElementSibling)?.dataset.id;
    point(null);
    draw();
    const next = nextId && groups.querySelector(`li[data-id="${CSS.escape(nextId)}"] .cleanup-approve`);
    (next || groups.querySelector(".cleanup-approve") || approveAll).focus({ preventScroll: true });
  }
  async function approve(chosen) {
    if (busy || !chosen.length) return;
    busy = true;
    tally();
    for (const item of chosen) groups.querySelector(`li[data-id="${CSS.escape(item.id)}"]`)?.setAttribute("data-working", "");
    try {
      const applied = await bridge.browser("cleanupApply", { scope, keys: chosen.flatMap(item => item.keys), reviewedAt: result.reviewedAt });
      done(applied);
    } catch (error) {
      toast(chosen.length > 1 ? "Couldn't make those changes" : "Couldn't make that change", "bad", "warning", { detail: errorText(error) });
    } finally {
      busy = false;
      await analyze();
    }
  }
  function protectedList(entries, title) {
    if (!entries.length) return null;
    const reasons = new Map();
    for (const item of entries) reasons.set(item.reason, [...reasons.get(item.reason) ?? [], item.title]);
    return el("details", { class: "cleanup-protected" }, el("summary", {}, `${title} (${entries.length})`),
      el("p", { class: "muted", text: "Tabs in use, tabs you arranged by hand and private windows are never changed." }),
      el("dl", {}, [...reasons].flatMap(([reason, titles]) => [el("dt", { text: reason }), el("dd", {}, el("ul", {}, titles.map(text => el("li", { text }))))])));
  }
  function recent() {
    if (!result.recent.length) return null;
    return el("details", { class: "cleanup-recent" }, el("summary", {}, `Recent changes (${result.recent.length})`),
      el("p", { class: "muted", text: "You can undo these until this window closes. Closed tabs stay in History after that." }),
      el("ul", {}, result.recent.map(run => {
        const text = cleanupSummary(run.done);
        const button = el("button", { class: "cleanup-undo", "aria-label": `Undo: ${text}`, onclick: () => { button.disabled = true; undoRun(run.id); } }, "Undo");
        return el("li", {}, el("span", { text }), el("span", { class: "muted", text: relativeTime(run.at) }), button);
      })));
  }

  // Clear: Clear All for this window, with what it would close and keep listed first.
  const clear = el("button", { disabled: true }, "Clear Tabs");
  const clearStatus = el("p", { class: "muted", role: "status" });
  const clearList = el("div");
  const clearing = el("section", { class: "cleanup-clear", "aria-labelledby": "cleanup-clear-title" }, el("h2", { id: "cleanup-clear-title", text: "Clear temporary tabs" }),
    el("p", { class: "muted", text: "Clear All for this window: it closes the tabs below the Tabs header. Pinned tabs, folders and Essentials stay, and so do the tab you're on, calls, and tabs playing, downloading or with something you've typed. You can undo this." }),
    clearStatus, clearList, clear);
  let clearable = [];
  async function drawClear() {
    clear.disabled = true;
    if (scope !== null) return;
    let found;
    try { found = await bridge.browser("cleanupClearable", { scope }); } catch (error) {
      clearable = [];
      clearStatus.textContent = errorText(error);
      clearList.replaceChildren();
      return;
    }
    clearable = found.changes;
    clear.disabled = !clearable.length;
    clear.textContent = clearable.length ? `Clear ${count(clearable.length, "Tab")}` : "Clear Tabs";
    clearStatus.textContent = clearable.length ? `${count(clearable.length, "tab")} would close${found.protected.length ? ` and ${found.protected.length} would stay` : ""}.`
      : found.total ? "Every temporary tab here is in use." : "There are no temporary tabs in this window.";
    clearList.replaceChildren(...[clearable.length ? el("details", { class: "cleanup-protected" }, el("summary", {}, `Would close (${clearable.length})`),
      el("ul", {}, clearable.map(item => el("li", { text: item.title })))) : null,
    protectedList(found.protected, "Would stay")].filter(Boolean));
  }
  clear.addEventListener("click", async () => {
    clear.disabled = true;
    try {
      const cleared = await bridge.browser("cleanupClear", { scope, tabIds: clearable.map(item => item.tabId) });
      if (cleared.closed) toast(`${count(cleared.closed, "tab")} cleared`, "ok", "check", { undo: () => undoRun(cleared.id) });
      else toast("Nothing to clear", "ok", "check", { detail: "Those tabs are in use now" });
    } catch (error) { toast("Couldn't clear tabs", "bad", "warning", { detail: errorText(error) }); }
    await analyze();
  });
  scopes.addEventListener("change", () => { scope = scopes.value || null; analyze(); });
  approveAll.addEventListener("click", () => approve(listed()));
  // Your tabs may have changed while you were elsewhere.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !busy && result) analyze(); });
  await analyze();
}
