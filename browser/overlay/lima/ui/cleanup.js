/* Review Cleanup (about:lima?view=cleanup): what the broom's arrow offers.
 * Suggestions start unticked; ticking one shows it in the After column, next
 * to the sidebar as it is now. Lima checks each change again before applying
 * it, and the whole set is one Undo. Clear Tabs and recent runs sit below. */
import { bar, bridge, el, errorText, icon, relativeTime, setPage } from "./lib.js";
import { skeleton } from "./components.js";
import { SUGGESTION_ORDER, actionLabel, cleanupSummary, previewLayout } from "./tab-cleanup.sys.mjs";

const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;
/** Rows shown per column before "and N more". */
const COMPARE_ROWS = 48;
/** The order Review lists suggestions in: the brief's offers first. */
const ORDER = SUGGESTION_ORDER;

export async function renderCleanup(app, start) {
  setPage("Review Cleanup", "broom");
  const status = el("span", { class: "muted", role: "status" });
  const apply = el("button", { class: "primary", disabled: true }, "Apply");
  const scopes = el("select", { "aria-label": "What to clean up" });
  const message = el("div", { class: "cleanup-message", role: "status", tabindex: "-1", hidden: true });
  const groups = el("div", { class: "cleanup-groups" });
  const now = el("div", { class: "cleanup-side", "aria-label": "Your sidebar now" });
  const after = el("div", { class: "cleanup-side", "aria-label": "Your sidebar after these changes" });
  const compare = el("section", { class: "cleanup-compare", "aria-label": "Before and after" },
    el("div", { class: "cleanup-compare-head" }, el("h2", { text: "Now" }), el("h2", { text: "After" })),
    el("div", { class: "cleanup-compare-body" }, now, after));
  const side = el("div", { class: "cleanup-more" });
  const body = el("main", { class: "page cleanup-page" },
    // The bar names the page; the heading reads as what you're doing: "Clean up [Current window]".
    el("div", { class: "cleanup-scope" }, el("label", {}, el("span", { text: "Clean up" }), scopes)),
    el("p", { class: "muted cleanup-intro", text: "Tick a change to see it on the right. Suggestions come from your tabs' titles, addresses, folders and when you last used them, worked out on this Mac." }),
    message,
    el("div", { class: "cleanup-review" }, groups, compare),
    side);
  app.replaceChildren(bar("Review Cleanup", status, el("button", { class: "ghost", onclick: () => analyze() }, "Check again"), apply), body);
  let result;
  let scope = start === "" ? null : start ?? undefined;
  const chosen = new Set();
  const same = value => value === null ? "" : value;

  function say(text, undo = null, tone = "ok") {
    const button = undo && el("button", { class: "cleanup-undo", onclick: () => undoRun(undo, button) }, "Undo");
    message.className = `cleanup-message notice${tone === "bad" ? " bad" : ""}`;
    message.replaceChildren(el("span", { text }), button ?? "");
    message.hidden = false;
    (button ?? message).focus({ preventScroll: true });
    message.scrollIntoView({ block: "nearest" });
  }
  async function undoRun(id, button) {
    button.disabled = true;
    try {
      const { kept } = await bridge.browser("cleanupUndo", { id });
      await analyze();
      say(kept ? `Undone. ${count(kept, "thing")} you've changed since stayed as ${kept === 1 ? "it is" : "they are"}.` : "Undone. Everything is back where it was.");
    } catch (error) {
      await analyze();
      say(`Some of this couldn't be undone: ${errorText(error)}`, id, "bad");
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
    chosen.clear();
    draw();
    await drawClear();
  }
  const allChanges = () => result.suggestions.flatMap(suggestion => suggestion.changes);
  function tally() {
    const total = allChanges().length;
    status.textContent = total ? `${chosen.size} of ${total} selected` : "";
    apply.disabled = !chosen.size;
    apply.textContent = chosen.size ? `Apply ${count(chosen.size, "change")}` : "Apply";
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
      return el("li", { class: "cleanup-row", "data-state": state, style: depth ? `--depth:${depth}` : null },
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
    const changes = allChanges().filter(change => chosen.has(change.key));
    // In Now, mark what a ticked change will close, move or rename.
    const marks = new Map(changes.map(change => [change.tabId ?? change.folderId ?? change.groupId,
      ["close", "archive", "removeFolder", "removeGroup"].includes(change.action) ? "gone" : "changed"]));
    column(now, layout, marks);
    column(after, previewLayout(layout, changes));
  }

  function draw() {
    scopes.replaceChildren(...result.scopes.map(item => el("option", { value: same(item.id), selected: item.id === scope,
      text: item.kind === "window" ? item.label : `Folder: ${item.label}` })));
    groups.replaceChildren(...result.suggestions.length ? result.suggestions.map(group) : [el("div", { class: "cleanup-tidy" },
      icon("check"), el("h2", { text: `${result.scopeTitle} is tidy` }),
      el("p", { class: "muted", text: result.scopes.length > 1 && scope !== null ? "Nothing to suggest here. Choose Current window to look at all tabs." : "Lima has nothing to suggest." }))]);
    tally();
    side.replaceChildren(...[clearing, recent(), protectedList(result.protected, "Left alone")].filter(Boolean));
  }
  function group(suggestion) {
    const heading = `cleanup-${suggestion.id}`;
    const boxes = suggestion.changes.map(change => {
      const box = el("input", { type: "checkbox", onchange: () => {
        if (box.checked) chosen.add(change.key); else chosen.delete(change.key);
        update();
      } });
      return box;
    });
    const all = el("input", { type: "checkbox", onchange: () => {
      suggestion.changes.forEach((change, index) => {
        boxes[index].checked = all.checked;
        if (all.checked) chosen.add(change.key); else chosen.delete(change.key);
      });
      update();
    } });
    const update = () => {
      const ticked = boxes.filter(box => box.checked).length;
      all.checked = ticked === boxes.length;
      all.indeterminate = ticked > 0 && ticked < boxes.length;
      tally();
    };
    return el("section", { class: "cleanup-group", "data-group": suggestion.id, "aria-labelledby": heading },
      el("header", {}, el("label", {}, all, el("h2", { id: heading, text: suggestion.title })), el("span", { class: "num", text: String(boxes.length) })),
      el("p", { class: "muted", text: suggestion.detail }),
      el("ul", {}, suggestion.changes.map((change, index) => el("li", {}, el("label", {}, boxes[index],
        el("span", { class: "cleanup-copy" }, el("span", { class: "cleanup-title", title: change.url ?? change.title, text: change.title }),
          el("span", { class: "muted", text: change.reason })),
        el("span", { class: "cleanup-action", text: actionLabel(change) }))))));
  }
  function protectedList(items, title) {
    if (!items.length) return null;
    const reasons = new Map();
    for (const item of items) reasons.set(item.reason, [...reasons.get(item.reason) ?? [], item.title]);
    return el("details", { class: "cleanup-protected" }, el("summary", {}, `${title} (${items.length})`),
      el("p", { class: "muted", text: "Tabs in use, tabs you arranged by hand and private windows are never changed." }),
      el("dl", {}, [...reasons].flatMap(([reason, titles]) => [el("dt", { text: reason }), el("dd", {}, el("ul", {}, titles.map(text => el("li", { text }))))])));
  }
  function recent() {
    if (!result.recent.length) return null;
    return el("details", { class: "cleanup-recent" }, el("summary", {}, `Recent changes (${result.recent.length})`),
      el("p", { class: "muted", text: "You can undo these until this window closes. Closed tabs stay in History after that." }),
      el("ul", {}, result.recent.map(run => {
        const text = cleanupSummary(run.done);
        const button = el("button", { class: "cleanup-undo", "aria-label": `Undo: ${text}`, onclick: () => undoRun(run.id, button) }, "Undo");
        return el("li", {}, el("span", { text }), el("span", { class: "muted", text: relativeTime(run.at) }), button);
      })));
  }

  // Clear, for the same scope. It says exactly what would close first.
  const pinned = el("input", { type: "checkbox", checked: true });
  const clear = el("button", { disabled: true }, "Clear tabs");
  const clearStatus = el("p", { class: "muted", role: "status" });
  const clearList = el("div");
  const clearing = el("section", { class: "cleanup-clear", "aria-labelledby": "cleanup-clear-title" }, el("h2", { id: "cleanup-clear-title", text: "Clear tabs" }),
    el("p", { class: "muted", text: "Closes web pages only. Notes and folders stay. You can undo this." }),
    el("label", { class: "row" }, pinned, "Keep pinned pages"), clearStatus, clearList, clear);
  let clearable = [];
  async function drawClear() {
    const name = result.scopes.find(item => item.id === scope)?.label ?? result.scopeTitle;
    clearing.querySelector("h2").textContent = `Clear tabs in ${name}`;
    clear.disabled = true;
    let found;
    try { found = await bridge.browser("cleanupClearable", { scope, pinned: !pinned.checked }); } catch (error) {
      clearable = [];
      clearStatus.textContent = errorText(error);
      clearList.replaceChildren();
      return;
    }
    clearable = found.changes;
    clear.disabled = !clearable.length;
    clear.textContent = clearable.length ? `Clear ${count(clearable.length, "tab")}` : "Clear tabs";
    clearStatus.textContent = clearable.length ? `${count(clearable.length, "page")} would close${found.protected.length ? ` and ${found.protected.length} would stay` : ""}.`
      : found.total ? "Every page here is in use or protected." : "There are no web pages here.";
    clearList.replaceChildren(...[clearable.length ? el("details", { class: "cleanup-protected" }, el("summary", {}, `Would close (${clearable.length})`),
      el("ul", {}, clearable.map(item => el("li", { text: item.folder ? `${item.title} (in ${item.folder})` : item.title })))) : null,
    protectedList(found.protected, "Would stay")].filter(Boolean));
  }
  pinned.addEventListener("change", drawClear);
  clear.addEventListener("click", async () => {
    clear.disabled = true;
    try {
      const done = await bridge.browser("cleanupClear", { scope, pinned: !pinned.checked, tabIds: clearable.map(item => item.tabId) });
      await analyze();
      say(done.closed ? `${count(done.closed, "tab")} cleared.` : "Nothing closed: those tabs are in use now.", done.closed ? done.id : null);
    } catch (error) { await analyze(); say(errorText(error), null, "bad"); }
  });
  scopes.addEventListener("change", () => { scope = scopes.value || null; message.hidden = true; analyze(); });
  apply.addEventListener("click", async () => {
    apply.disabled = true;
    try {
      const done = await bridge.browser("cleanupApply", { scope, keys: [...chosen], reviewedAt: result.reviewedAt });
      await analyze();
      const text = cleanupSummary(done);
      say(`${text || "Nothing changed"}.${done.skipped ? ` Lima left ${count(done.skipped, "tab")} as ${done.skipped === 1 ? "it was" : "they were"}: in use now, or changed since you looked.` : ""}`, text ? done.id : null);
    } catch (error) { await analyze(); say(errorText(error), null, "bad"); }
  });
  // Your tabs may have changed while you were elsewhere. What you've ticked stays.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !chosen.size && result) analyze(); });
  await analyze();
}
