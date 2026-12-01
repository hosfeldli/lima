/* Clean up (about:lima?view=cleanup): review suggestions for a folder, a
 * workspace or the whole Space, clear its tabs, and undo recent changes.
 * Suggestions start unticked, and Lima checks each again before applying it. */
import { bar, bridge, el, errorText, icon, relativeTime, setPage } from "./lib.js";
import { skeleton } from "./components.js";
import { actionLabel, cleanupSummary } from "./tab-cleanup.sys.mjs";

const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;

export async function renderCleanup(app, start) {
  setPage("Clean up", "broom");
  const status = el("span", { class: "muted", role: "status" });
  const apply = el("button", { class: "primary", disabled: true }, "Apply");
  const scopes = el("select", { "aria-label": "What to clean up" });
  const message = el("div", { class: "cleanup-message", role: "status", tabindex: "-1", hidden: true });
  const groups = el("div", { class: "cleanup-groups" });
  const side = el("div", { class: "cleanup-more" });
  const body = el("main", { class: "page cleanup-page" },
    el("div", { class: "cleanup-scope" }, el("label", {}, el("span", { text: "Clean up" }), scopes)),
    el("p", { class: "muted", text: "Choose what to change. Suggestions come only from your tabs’ titles, addresses, folders and when you last used them, worked out on this Mac." }),
    message, groups, side);
  app.replaceChildren(bar("Clean up", status, el("button", { class: "ghost", onclick: () => analyze() }, "Check again"), apply), body);
  let result;
  let scope = start === "" ? null : start ?? undefined;
  const chosen = new Set();
  const same = value => value === null ? "" : value;

  function say(text, undo = null, tone = "ok") {
    const button = undo && el("button", { class: "ghost", onclick: () => undoRun(undo, button) }, "Undo");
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
      say(kept ? `Undone. ${count(kept, "thing")} you’ve changed since stayed as ${kept === 1 ? "it is" : "they are"}.` : "Undone. Everything is back where it was.");
    } catch (error) {
      await analyze();
      say(`Some of this couldn’t be undone: ${errorText(error)}`, id, "bad");
    }
  }
  async function analyze() {
    if (!result) groups.replaceChildren(skeleton(4));
    try { result = await bridge.browser("cleanupAnalyze", { scope }); } catch (error) {
      groups.replaceChildren(el("p", { class: "error", text: errorText(error) }));
      return;
    }
    scope = result.scope;
    chosen.clear();
    draw();
    await drawClear();
  }
  function tally() {
    const total = result.suggestions.reduce((sum, entry) => sum + entry.changes.length, 0);
    status.textContent = total ? `${chosen.size} of ${total} selected` : "";
    apply.disabled = !chosen.size;
    apply.textContent = chosen.size ? `Apply ${count(chosen.size, "change")}` : "Apply";
  }
  function draw() {
    scopes.replaceChildren(...result.scopes.map(item => el("option", { value: same(item.id), selected: item.id === scope,
      text: item.kind === "space" ? `All of ${item.label}` : `${item.kind === "workspace" ? "Workspace" : "Folder"}: ${item.label}` })));
    tally();
    groups.replaceChildren(...result.suggestions.length ? result.suggestions.map(group) : [el("div", { class: "cleanup-tidy" },
      icon("check"), el("h2", { text: `${result.space} is tidy` }),
      el("p", { class: "muted", text: result.scopes.length > 1 && scope !== null ? "Nothing to suggest here. You can check all of this Space above." : "Lima has nothing to suggest." }))]);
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
      el("p", { class: "muted", text: "Essentials, workspaces, Lima’s own folders and private windows are never changed either." }),
      el("dl", {}, [...reasons].flatMap(([reason, titles]) => [el("dt", { text: reason }), el("dd", {}, el("ul", {}, titles.map(text => el("li", { text }))))])));
  }
  function recent() {
    if (!result.recent.length) return null;
    return el("details", { class: "cleanup-recent" }, el("summary", {}, `Recent changes (${result.recent.length})`),
      el("p", { class: "muted", text: "You can undo these until this window closes. Closed tabs are in Browsing Rewind after that." }),
      el("ul", {}, result.recent.map(run => {
        const text = cleanupSummary(run.done);
        const button = el("button", { class: "ghost", "aria-label": `Undo: ${text}`, onclick: () => undoRun(run.id, button) }, "Undo");
        return el("li", {}, el("span", { text }), el("span", { class: "muted", text: relativeTime(run.at) }), button);
      })));
  }

  // Clear, for the same scope. It says exactly what would close first.
  const pinned = el("input", { type: "checkbox", checked: true });
  const clear = el("button", { disabled: true }, "Clear tabs");
  const clearStatus = el("p", { class: "muted", role: "status" });
  const clearList = el("div");
  const clearing = el("section", { class: "cleanup-clear", "aria-labelledby": "cleanup-clear-title" }, el("h2", { id: "cleanup-clear-title", text: "Clear tabs" }),
    el("p", { class: "muted", text: "Closes web pages only. Notes, chats, workspaces, folders and files stay. You can undo this." }),
    el("label", { class: "row" }, pinned, "Keep pinned pages"), clearStatus, clearList, clear);
  let clearable = [];
  async function drawClear() {
    const name = result.scopes.find(item => item.id === scope)?.label ?? result.space;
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
      say(done.closed ? `Cleared ${count(done.closed, "tab")}. ${done.closed === 1 ? "It’s" : "They’re"} in Browsing Rewind.` : "Nothing closed: those tabs are in use now.", done.closed ? done.id : null);
    } catch (error) { await analyze(); say(errorText(error), null, "bad"); }
  });
  scopes.addEventListener("change", () => { scope = scopes.value || null; message.hidden = true; analyze(); });
  apply.addEventListener("click", async () => {
    apply.disabled = true;
    try {
      const done = await bridge.browser("cleanupApply", { scope, keys: [...chosen] });
      await analyze();
      const text = cleanupSummary(done);
      say(`${text || "Nothing changed"}.${done.skipped ? ` ${count(done.skipped, "change")} no longer applied, so Lima skipped ${done.skipped === 1 ? "it" : "them"}.` : ""}`, text ? done.id : null);
    } catch (error) { await analyze(); say(errorText(error), null, "bad"); }
  });
  // Your tabs may have changed while you were elsewhere. What you've ticked stays.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !chosen.size && result) analyze(); });
  await analyze();
}
