/* Activity timeline and the universal Run page — projections of the
 * capability manifest. */
import { bar, bridge, call, el, errorText, icon, onEvent, relativeTime, setPage } from "./lib.js";
import { renderContext } from "./views.js";
import { capabilities, empty, hueFor, onCapabilityRun, openPalette, resultView, runCapability, skeleton, tile, toast } from "./components.js";

const page = (...children) => el("div", { class: "page narrow" }, ...children);
const card = (title, ...children) => el("section", { class: "card" }, title ? el("h2", {}, ...[].concat(title)) : null, ...children);

// MARK: Activity timeline (every capability run, every surface)

export async function renderActivity(app, tab = "commands", reportId = null) {
  setPage("Activity", "activity", 150);
  const list = el("div", { class: "timeline" });
  const listTab = el("span", { class: "tab" }, "Commands");
  const listModule = el("section", { class: "mod" }, el("div", { class: "mod-head" }, listTab), list);
  const body = el("div");
  const filter = el("select", { "aria-label": "Origin" }, ["all", "browser", "mcp", "chat", "automation"].map(o => el("option", { value: o, text: o === "all" ? "All surfaces" : o })));
  const tabs = el("div", { class: "segmented", role: "tablist" });
  const show = name => {
    tab = name;
    for (const b of tabs.children) b.setAttribute("aria-pressed", String(b.dataset.tab === name));
    filter.hidden = name !== "commands";
    if (name === "commands") body.replaceChildren(listModule);
    else if (name === "rewind") renderRewind(body);
    else renderContext(body, name === "reports" ? reportId : null, { embedded: true, section: name });
  };
  for (const [name, label] of [["commands", "Commands"], ["activity", "Activity"], ["rewind", "Rewind"], ["reports", "Reports"]]) {
    tabs.append(el("button", { "data-tab": name, onclick: () => show(name) }, label));
  }
  app.replaceChildren(bar("Activity", filter, tabs), page(body));

  const defs = new Map((await capabilities()).map(c => [c.id, c]));
  let runs = await call("capabilities.runs", { limit: 150 }).catch(() => []);

  function eventNode(run) {
    const def = defs.get(run.capability);
    return el("div", { class: `event${run.ok === false ? " failed" : ""}` },
      el("span", { class: "ico" }, icon(run.icon)),
      el("span", { class: "grow" }, el("strong", { text: run.title }), run.input ? el("span", { class: "muted", text: ` ${run.input}` }) : null,
        run.error ? el("div", { class: "error", text: run.error }) : null),
      el("span", { class: run.origin === "browser" ? "badge" : "badge ink", text: run.origin }),
      el("span", { class: "num", text: run.durationMs !== undefined ? `${Math.round(run.durationMs)} ms` : "…" }),
      el("span", { class: "num", text: relativeTime(run.startedAt) }));
  }

  function draw() {
    const shown = runs.filter(r => filter.value === "all" || r.origin === filter.value);
    listTab.replaceChildren("Commands", shown.length ? el("span", { class: "count", text: String(shown.length) }) : "");
    list.replaceChildren(...(shown.length ? shown.map(eventNode) : [empty("activity", "No commands have run yet. Run one from ⌘T.")]));
  }
  filter.addEventListener("change", draw);
  onCapabilityRun(run => { runs = [run, ...runs].slice(0, 300); if (tab === "commands") draw(); });
  draw();
  show(tab);
}

// MARK: Run — one input, one result
//
// `execution` names a run that already happened (Search ran it). The page
// shows that stored result; opening, refreshing or restoring the tab never
// runs the command again. A run started here records its execution in the
// URL for the same reason. Run Again is the only way to repeat it.

export async function renderRun(app, id, initialInput, executionId = null) {
  const capability = (await capabilities()).find(c => c.id === id);
  if (!capability) {
    setPage("Unknown command", "warning");
    app.replaceChildren(bar("Unknown command"), page(empty("warning", `Lima has no command “${id}”.`)));
    return;
  }
  setPage(capability.title, capability.icon, hueFor(capability.category));
  const status = el("div", { class: "run-status", role: "status" });
  const output = el("div", { style: { marginTop: "12px" } });
  const actions = el("div", { class: "row run-actions", hidden: true });
  const field = capability.input ? el("input", { type: "text", placeholder: capability.input.placeholder, value: initialInput ?? "", "aria-label": capability.input.placeholder,
    style: { flex: 1, minWidth: "240px", fontSize: "15px", padding: "10px 12px" } }) : null;
  const runButton = el("button", { class: "primary", onclick: () => run() }, "Run");
  app.replaceChildren(
    bar(capability.title),
    page(el("p", { class: "muted", style: { margin: "0 0 12px" }, text: capability.summary }),
      field ? el("div", { class: "row" }, field, runButton) : null,
      status, output, actions));

  let running = false;
  const details = () => el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?view=activity&tab=commands") }, "View Details");
  const again = () => el("button", { class: "ghost", onclick: () => run() }, "Run Again");

  function setStatus(text, tone = "") {
    status.textContent = text;
    status.dataset.tone = tone;
  }

  function show(result) {
    setStatus("Command completed", "ok");
    output.replaceChildren(resultView(result));
    const copyable = result?.type === "text" ? result.text : result?.type === "markdown" ? result.markdown
      : result?.type === "list" ? result.items.map(item => `${item.title}\t${item.subtitle}`).join("\n") : null;
    actions.replaceChildren(again(),
      copyable ? el("button", { class: "ghost", onclick: () => { bridge.copy(copyable); toast("Copied"); } }, icon("copy"), "Copy Result") : null,
      details());
    actions.hidden = false;
  }

  function showFailure(message) {
    setStatus("Command failed", "bad");
    output.replaceChildren(el("div", { class: "notice bad" }, icon("warning"),
      el("span", {}, el("strong", { text: "Couldn't complete this action. " }), message)));
    actions.replaceChildren(el("button", { class: "primary", onclick: () => run() }, "Retry"), details());
    actions.hidden = false;
  }

  /** Records which execution this tab shows, without a new history entry.
   * about: pages may only change the fragment, so it goes there; a reload
   * or a restored session then displays it instead of running again. */
  function remember(execution, input) {
    const fragment = new URLSearchParams({ execution, ...(input ? { input } : {}) });
    try { history.replaceState(null, "", `#${fragment}`); }
    catch { try { location.hash = fragment.toString(); } catch {} }
  }

  async function run() {
    if (running) return;
    const input = field?.value ?? "";
    if (capability.input?.required && !input.trim()) { field?.focus(); return; }
    running = true;
    runButton.disabled = true;
    actions.hidden = true;
    setStatus("Running command…", "busy");
    output.replaceChildren(skeleton(2));
    const execution = crypto.randomUUID();
    remember(execution, input);
    try {
      const result = await runCapability(capability.id, input, { inPlace: true, executionId: execution });
      if (result) show(result);
    } catch (error) {
      showFailure(errorText(error));
    } finally {
      running = false;
      runButton.disabled = false;
    }
  }

  async function display(execution) {
    setStatus("Running command…", "busy");
    output.replaceChildren(skeleton(2));
    const stored = await call("capabilities.execution", { executionId: execution }).catch(() => null);
    if (stored?.status === "completed") {
      if (stored.result?.type === "open") { bridge.replaceURL(stored.result.url); return; }
      show(stored.result);
    } else if (stored?.status === "failed") {
      showFailure(stored.error ?? "The command failed.");
    } else {
      // Lima restarted or the result aged out. Don't recreate it silently.
      setStatus("");
      output.replaceChildren(empty("activity", "This result is no longer available. Run the command again to get a new result."));
      actions.replaceChildren(again(), details());
      actions.hidden = false;
    }
  }

  field?.addEventListener("keydown", e => { if (e.key === "Enter") run(); });
  field?.focus();
  const fragment = new URLSearchParams(location.hash.slice(1));
  executionId ??= fragment.get("execution");
  if (field && fragment.has("input") && !initialInput) field.value = fragment.get("input");
  if (executionId) await display(executionId);
  else if (!field || initialInput || !capability.input.required) await run();
}


// MARK: Agent Rewind

const REVERSIBILITY = {
  reversible: ["Reversible", "Lima can restore this."],
  historyOnly: ["History only", "Nothing was changed."],
  external: ["Outside Lima", "This happened on a website or service; whether it can be undone depends on them."],
  irreversible: ["Can't be undone", "This can't be taken back from Lima."],
  rollback: ["Needs a rollback", "Published work needs its own, reviewed rollback."],
};

/* What agents did, newest first, grouped by task. Reversible changes show
 * before and after and restore as a new version; anything changed since asks
 * for review first. Outside actions are never offered as undoable. */
async function renderRewind(body) {
  const show = el("select", { "aria-label": "Show" }, [["all", "Everything"], ["reversible", "Changes Lima can restore"], ["outside", "Outside actions"]].map(([value, text]) => el("option", { value, text })));
  const list = el("div", { class: "rewind" });
  const detail = el("aside", { class: "rewind-detail card", hidden: true });
  body.replaceChildren(el("div", { class: "rewind-head" }, el("p", { class: "muted", text: "Every meaningful step an agent took. Restoring makes a new version; what's there now stays in history." }), show),
    el("div", { class: "rewind-layout" }, list, detail));
  let actions = await call("journal.list", { limit: 600 }).catch(error => { list.replaceChildren(el("p", { class: "error", text: errorText(error) })); return null; });
  if (!actions) return;
  const time = at => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  function draw() {
    const shown = actions.filter(action => show.value === "all" || (show.value === "reversible" ? action.reversibility === "reversible" : ["external", "irreversible", "rollback"].includes(action.reversibility)));
    if (!shown.length) { list.replaceChildren(empty("activity", actions.length ? "Nothing here with this filter." : "When agents change notes or files, browse or run commands, it shows up here.")); return; }
    const groups = new Map();
    for (const action of shown) {
      const key = action.taskId ?? action.agent;
      if (!groups.has(key)) groups.set(key, { name: action.agentName, items: [] });
      groups.get(key).items.push(action);
    }
    list.replaceChildren(...[...groups.entries()].map(([task, group]) => {
      const reversible = group.items.filter(item => item.reversibility === "reversible" && !item.restoredAt).length;
      return el("section", { class: "rewind-group" },
        el("header", {}, el("strong", { text: group.name }), el("span", { class: "muted", text: ` · ${group.items.length} step${group.items.length === 1 ? "" : "s"}` }),
          reversible && group.items[0].taskId ? el("button", { class: "ghost", onclick: () => restore({ taskId: task }, `Restore everything ${group.name} changed?`) }, `Restore ${reversible} change${reversible === 1 ? "" : "s"}`) : null),
        el("ol", {}, group.items.map(action => el("li", {},
          el("button", { class: `rewind-item${action.restoredAt ? " restored" : ""}`, onclick: () => inspect(action) },
            el("span", { class: "num", text: time(action.at) }),
            el("span", { class: "grow", text: action.summary }),
            action.autonomous ? el("span", { class: "rewind-autonomous", title: "Done under Autonomous mode, without an approval", text: "⚡" }) : null,
            el("span", { class: `badge rewind-${action.reversibility}`, title: REVERSIBILITY[action.reversibility]?.[1] ?? "", text: action.restoredAt ? "Restored" : REVERSIBILITY[action.reversibility]?.[0] ?? action.reversibility }))))));
    }));
  }
  async function inspect(action) {
    detail.hidden = false;
    detail.replaceChildren(el("p", { class: "muted", text: "Loading…" }));
    const info = await call("journal.inspect", { id: action.id }).catch(error => ({ error }));
    if (info.error) { detail.replaceChildren(el("p", { class: "error", text: errorText(info.error) })); return; }
    const [label, meaning] = REVERSIBILITY[action.reversibility] ?? [action.reversibility, ""];
    const facts = [["When", new Date(action.at).toLocaleString()], ["Agent", action.agentName], [action.resource.type === "page" ? "Page" : action.resource.type === "file" ? "File" : "Resource", action.resource.type === "file" ? action.resource.id : action.resource.title],
      ["Result", action.result], action.permission ? ["Permission", action.permission] : null,
      action.autonomous ? ["Authorization", "Autonomous mode (standing authorization for its chat)"] : null].filter(Boolean);
    detail.replaceChildren(
      el("h2", { text: action.summary }),
      el("p", {}, el("span", { class: `badge rewind-${action.reversibility}`, text: label }), " ", el("span", { class: "muted", text: meaning })),
      el("dl", { class: "rewind-facts" }, facts.flatMap(([key, value]) => [el("dt", { text: key }), el("dd", { text: value })])),
      info.before != null || info.current != null ? el("div", { class: "rewind-compare" },
        el("div", {}, el("h3", { text: "Before" }), el("pre", { text: info.before ?? "—" })),
        el("div", {}, el("h3", { text: info.changedSince ? "Now (changed since)" : "Now" }), el("pre", { text: info.current ?? "—" }))) : null,
      info.changedSince ? el("p", { class: "notice warn", text: "This was changed again after the agent's step. Restoring replaces those later changes too (they stay in history)." }) : null,
      action.reversibility === "reversible" && !action.restoredAt ? el("div", { class: "row" },
        el("button", { class: "primary", onclick: () => restore({ id: action.id, force: info.changedSince }, info.changedSince ? "Restore and replace the later changes?" : null) }, "Restore previous version")) : null);
  }
  async function restore(params, question) {
    if (question && !confirm(question)) return;
    try {
      const result = await call("journal.restore", params);
      for (const step of result.browser ?? []) {
        if (step.recovery === "archiveNote") await bridge.browser("archiveNote", { noteId: step.resource.id }).catch(() => {});
        if (step.recovery === "reopenTab" && /^https?:/.test(step.resource.id)) bridge.openTab(step.resource.id);
      }
      if (result.conflicts?.length) {
        const again = confirm(`${result.conflicts.map(item => item.title).join(", ")} changed after the agent's step. Restore anyway? The later changes stay in history.`);
        if (again) for (const item of result.conflicts) await call("journal.restore", { id: item.id, force: true });
      }
      toast(result.restored?.length ? `Restored ${result.restored.length} change${result.restored.length === 1 ? "" : "s"}` : "Nothing to restore");
      actions = await call("journal.list", { limit: 600 });
      draw();
      detail.hidden = true;
    } catch (error) { toast(errorText(error)); }
  }
  show.addEventListener("change", draw);
  const off = onEvent(message => { if (message.event === "journal.recorded" && message.data) { actions = [message.data, ...actions].slice(0, 600); draw(); } });
  window.addEventListener("pagehide", off, { once: true });
  draw();
}

// MARK: Browsing Rewind

const REASONS = { closed: "Closed tab", cleanup: "Tab cleanup", dismissed: "Mini Lima", folder: "Closed folder", agent: "Closed by an agent" };

/* Pages you closed, by day, with where they were. Restoring puts them back
 * in their space and folder; pages closed together come back together. */
export async function renderBrowsingRewind(app) {
  setPage("Browsing Rewind", "history");
  const search = el("input", { type: "search", placeholder: "Search closed pages", "aria-label": "Search closed pages" });
  const range = el("div", { class: "segmented", role: "group", "aria-label": "When" });
  const reason = el("select", { "aria-label": "How it closed" }, el("option", { value: "", text: "Any way" }), Object.entries(REASONS).map(([value, text]) => el("option", { value, text })));
  const space = el("select", { "aria-label": "Space" }, el("option", { value: "", text: "All spaces" }));
  const list = el("div", { class: "browsing-rewind" });
  let when = "today";
  for (const [id, label] of [["today", "Today"], ["yesterday", "Yesterday"], ["week", "This week"], ["all", "Last 30 days"]]) {
    range.append(el("button", { type: "button", "data-range": id, onclick: () => { when = id; load(); } }, label));
  }
  app.replaceChildren(bar("Browsing Rewind", range, search, reason, space,
      el("button", { class: "ghost", onclick: async () => { if (confirm("Forget every closed page in Browsing Rewind?")) { await call("browsing.delete", { all: true }); load(); } } }, "Clear")),
    el("main", { class: "page browsing-page" }, el("p", { class: "muted", text: "Pages you closed in the last 30 days, with the space and folder they were in. Private windows are never recorded." }),
      thumbnailSettings(), list));
  let entries = [];
  const dayStart = offset => { const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - offset); return date.getTime(); };
  async function load() {
    for (const button of range.children) button.setAttribute("aria-pressed", String(button.dataset.range === when));
    const since = when === "today" ? dayStart(0) : when === "yesterday" ? dayStart(1) : when === "week" ? dayStart(6) : 0;
    entries = await call("browsing.list", { query: search.value, since, limit: 1500 }).catch(error => { list.replaceChildren(el("p", { class: "error", text: errorText(error) })); return []; });
    if (when === "yesterday") entries = entries.filter(entry => entry.at < dayStart(0));
    const spaces = [...new Set(entries.map(entry => entry.spaceName).filter(Boolean))];
    const chosen = space.value;
    space.replaceChildren(el("option", { value: "", text: "All spaces" }), ...spaces.map(name => el("option", { value: name, text: name, selected: name === chosen })));
    draw();
  }
  function draw() {
    const shown = entries.filter(entry => (!reason.value || entry.reason === reason.value) && (!space.value || entry.spaceName === space.value));
    if (!shown.length) { list.replaceChildren(empty("history", "Nothing closed here yet.")); return; }
    const days = new Map();
    for (const entry of shown) {
      const day = new Date(entry.at).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(entry);
    }
    list.replaceChildren(...[...days.entries()].map(([day, items]) => el("section", { class: "browsing-day" }, el("h2", { text: day }),
      el("ol", {}, groupRuns(items).map(run => run.length > 1 && run[0].groupId
        ? el("li", { class: "browsing-group" },
          el("div", { class: "browsing-group-head" }, el("strong", { text: run[0].reason === "cleanup" ? `Tab cleanup · ${run.length} tabs` : `${run[0].folder ?? "Folder"} · ${run.length} tabs` }),
            el("span", { class: "muted", text: new Date(run[0].at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) }),
            el("button", { class: "ghost", onclick: () => restore(run.map(entry => entry.id)) }, "Restore all")),
          el("ol", {}, run.map(row)))
        : row(run[0]))))));
  }
  // Consecutive entries with one groupId (a folder, a cleanup) stay together.
  function groupRuns(items) {
    const runs = [];
    for (const entry of items) {
      const last = runs.at(-1);
      if (last && entry.groupId && last[0].groupId === entry.groupId) last.push(entry); else runs.push([entry]);
    }
    return runs;
  }
  function row(entry) {
    let host = entry.url;
    try { host = new URL(entry.url).host.replace(/^www\./, ""); } catch {}
    const where = [entry.spaceName, entry.folder].filter(Boolean).join(" / ");
    return el("li", { class: `browsing-entry${entry.restoredAt ? " restored" : ""}` },
      entry.thumbnail ? el("img", { class: "browsing-thumb", src: entry.thumbnail, alt: "" })
        : entry.icon ? el("img", { class: "browsing-icon", src: entry.icon, alt: "" }) : el("span", { class: "browsing-icon" }, icon("globe")),
      el("span", { class: "browsing-copy" }, el("strong", { text: entry.title }), el("span", { class: "muted", text: [host, where, REASONS[entry.reason]].filter(Boolean).join(" · ") })),
      el("span", { class: "num", text: new Date(entry.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) }),
      el("button", { class: "ghost", onclick: () => restore([entry.id]) }, entry.restoredAt ? "Open again" : "Restore"),
      el("button", { class: "ghost", "aria-label": `Forget ${entry.title}`, onclick: async () => { await call("browsing.delete", { id: entry.id }); load(); } }, "×"));
  }
  async function restore(ids) {
    try { const result = await bridge.browser("browsingRestore", { ids }); toast(`Restored ${result.restored} page${result.restored === 1 ? "" : "s"}`); load(); }
    catch (error) { toast(errorText(error), "bad"); }
  }
  search.addEventListener("input", () => { clearTimeout(search.timer); search.timer = setTimeout(load, 200); });
  reason.addEventListener("change", draw);
  space.addEventListener("change", draw);
  load();
}

/** Thumbnails in Browsing Rewind: on by default, never for sensitive pages. */
function thumbnailSettings() {
  const on = el("input", { type: "checkbox" });
  const exclusions = el("input", { type: "text", placeholder: "Sites to skip, e.g. example.com, intranet.work", "aria-label": "Sites without thumbnails" });
  bridge.browser("browsingPrefs", {}).then(prefs => { on.checked = prefs?.rewindThumbnails !== false; exclusions.value = (prefs?.rewindExclusions ?? "").split(",").filter(Boolean).join(", "); }).catch(() => {});
  on.addEventListener("change", () => bridge.browser("browsingPrefs", { key: "rewindThumbnails", value: on.checked }).catch(() => {}));
  exclusions.addEventListener("change", () => bridge.browser("browsingPrefs", { key: "rewindExclusions", value: exclusions.value }).catch(() => {}));
  return el("details", { class: "browsing-settings" }, el("summary", {}, "Thumbnails"),
    el("label", { class: "row" }, on, "Keep a small picture of each page"),
    el("label", { class: "row" }, "Never for", exclusions),
    el("p", { class: "muted", text: "Never taken in private windows or on sign-in, checkout, banking, mail or health pages. Kept on your Mac, encrypted, with the page." }));
}

// MARK: Smart Tab Cleanup

/* Every suggested change, by category, before anything happens. You pick
 * which to apply; closed tabs go to Browsing Rewind and Undo brings them
 * back where they were. Protected tabs are listed with the reason. */
export async function renderCleanup(app) {
  setPage("Organize your tabs", "tab");
  const body = el("main", { class: "page narrow cleanup-page" });
  const status = el("span", { class: "muted", role: "status" });
  const apply = el("button", { class: "primary", disabled: true }, "Apply");
  app.replaceChildren(bar("Organize your tabs", status, el("button", { class: "ghost", onclick: () => analyze() }, "Check again"), apply), body);
  let result;
  const chosen = new Set();
  const label = { close: "Close", unload: "Unload", group: "Move to folder" };
  async function analyze() {
    body.replaceChildren(skeleton(4));
    try { result = await bridge.browser("cleanupAnalyze", {}); } catch (error) { body.replaceChildren(el("p", { class: "error", text: errorText(error) })); return; }
    chosen.clear();
    // Suggestions start unticked: nothing happens until you choose.
    draw();
  }
  const key = change => `${change.tabId}:${change.action}`;
  function draw() {
    const count = result.suggestions.reduce((sum, entry) => sum + entry.changes.length, 0);
    status.textContent = count ? `${count} suggested change${count === 1 ? "" : "s"} in ${result.space ?? "this space"} · ${chosen.size} selected` : "";
    apply.disabled = !chosen.size;
    apply.textContent = chosen.size ? `Apply ${chosen.size}` : "Apply";
    if (!count) {
      body.replaceChildren(empty("check", `${result.space ?? "This space"} is tidy. Nothing to suggest.`), protectedList());
      return;
    }
    body.replaceChildren(...result.suggestions.map(suggestion => {
      const all = suggestion.changes.every(change => chosen.has(key(change)));
      const toggleAll = el("input", { type: "checkbox", checked: all, "aria-label": `Select all ${suggestion.title.toLowerCase()}`, onchange: event => {
        for (const change of suggestion.changes) { if (event.target.checked) chosen.add(key(change)); else chosen.delete(key(change)); }
        draw();
      } });
      return el("section", { class: "card cleanup-group" },
        el("header", {}, el("label", {}, toggleAll, el("strong", { text: ` ${suggestion.title}` })), el("span", { class: "badge", text: String(suggestion.changes.length) })),
        el("p", { class: "muted", text: suggestion.detail }),
        el("ul", {}, suggestion.changes.map(change => el("li", {},
          el("label", {}, el("input", { type: "checkbox", checked: chosen.has(key(change)), onchange: event => { if (event.target.checked) chosen.add(key(change)); else chosen.delete(key(change)); draw(); } }),
            el("span", { class: "cleanup-title", text: change.title })),
          el("span", { class: `badge cleanup-${change.action}`, text: label[change.action] }),
          el("span", { class: "muted cleanup-where", text: change.destination ?? "" })))));
    }), protectedList());
  }
  function protectedList() {
    if (!result.protected.length) return null;
    return el("details", { class: "cleanup-protected" }, el("summary", {}, `${result.protected.length} tab${result.protected.length === 1 ? "" : "s"} left alone`),
      el("ul", {}, result.protected.map(entry => el("li", {}, el("span", { text: entry.title }), el("span", { class: "muted", text: entry.reason })))));
  }
  apply.addEventListener("click", async () => {
    const changes = result.suggestions.flatMap(entry => entry.changes).filter(change => chosen.has(key(change)));
    try {
      const done = await bridge.browser("cleanupApply", { changes });
      const parts = [done.closed && `closed ${done.closed}`, done.grouped && `moved ${done.grouped} into folders`, done.unloaded && `unloaded ${done.unloaded}`].filter(Boolean);
      body.prepend(el("div", { class: "notice cleanup-done" }, `Done: ${parts.join(", ") || "nothing changed"}. Closed tabs are in Browsing Rewind. `,
        el("button", { class: "ghost", onclick: async event => { event.target.disabled = true; await bridge.browser("cleanupUndo", { id: done.id }); toast("Cleanup undone"); analyze(); } }, "Undo")));
      result = await bridge.browser("cleanupAnalyze", {});
      chosen.clear();
      const notice = body.querySelector(".cleanup-done");
      draw();
      if (notice) body.prepend(notice);
    } catch (error) { toast(errorText(error), "bad"); }
  });
  analyze();
}

// MARK: Daily Briefing

const BRIEFING_SECTIONS = [["attention", "Needs your attention"], ["upcoming", "Coming up"], ["failed", "Didn't finish"], ["completed", "Completed since last time"]];

/* What needs you, what's next and what finished, from Lima's own records
 * and the calendar you connected. Every item opens the real thing; marked
 * reviewed, it isn't shown again. */
export async function renderBriefing(app, id = null) {
  setPage("Daily briefing", "calendar");
  const body = el("main", { class: "page narrow briefing-page" });
  app.replaceChildren(bar("Daily briefing", el("button", { class: "ghost", onclick: () => draw(null) }, "Refresh")), body);
  const greeting = () => { const hour = new Date().getHours(); return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"; };
  async function draw(which) {
    body.replaceChildren(skeleton(5));
    let briefing, history, settings;
    try { [briefing, history, settings] = await Promise.all([call("briefing.get", which ? { id: which } : {}), call("briefing.history"), call("briefing.settings", {})]); }
    catch (error) { body.replaceChildren(el("p", { class: "error", text: errorText(error) })); return; }
    const when = new Date(briefing.createdAt);
    const time = at => at ? new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
    const dismiss = async ids => { await call("briefing.dismiss", { ids }); draw(which); };
    const open = item => { if (item.link) bridge.openTab(item.link); };
    const sections = BRIEFING_SECTIONS.map(([key, title]) => {
      const items = briefing.items.filter(item => item.section === key);
      if (!items.length) return null;
      return el("section", { class: `card briefing-section briefing-${key}` }, el("h2", { text: title }),
        el("ul", {}, items.map(item => el("li", {},
          el("span", { class: "num briefing-time", text: key === "upcoming" ? time(item.at) : "" }),
          el("button", { class: "briefing-item", disabled: !item.link, onclick: () => open(item) }, el("strong", { text: item.title }), el("span", { class: "muted", text: item.detail })),
          el("button", { class: "ghost", title: "Don't show this again", onclick: () => dismiss([item.id]) }, "Reviewed")))));
    }).filter(Boolean);
    body.replaceChildren(
      el("header", { class: "briefing-head" }, el("h1", { text: which ? "Briefing" : greeting() }),
        el("p", { class: "muted", text: when.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }) + (which ? ` · ${time(briefing.createdAt)}` : "") })),
      ...(sections.length ? sections : [empty("check", "Nothing needs you, and nothing new finished. Enjoy the quiet.")]),
      briefing.items.length ? el("div", { class: "row" },
        el("button", { class: "ghost", onclick: () => dismiss(briefing.items.map(item => item.id)) }, "Mark all reviewed"),
        el("button", { class: "ghost", title: "Sends these titles to your AI provider", onclick: () => bridge.openTab(`about:lima?chat=new&prompt=${encodeURIComponent(`Give me a short, friendly summary of my day from these items (don't add anything that isn't here):\n\n${briefing.items.map(item => `- ${item.title} (${item.detail}${item.at ? `, ${new Date(item.at).toLocaleString()}` : ""})`).join("\n")}`)}`) }, "Summarize with AI…")) : null,
      history.length ? el("details", { class: "briefing-history" }, el("summary", {}, `Past briefings · ${history.length}`),
        el("ul", {}, history.map(entry => el("li", {}, el("button", { class: "ghost", onclick: () => draw(entry.id) },
          `${new Date(entry.createdAt).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} · ${entry.items.length} item${entry.items.length === 1 ? "" : "s"}`))))) : null,
      briefingSettingsCard(settings));
  }
  draw(id);
}

function briefingSettingsCard(settings) {
  const enabled = el("input", { type: "checkbox", checked: !!settings.enabled });
  const time = el("input", { type: "time", value: `${String(Math.floor(settings.time / 60)).padStart(2, "0")}:${String(settings.time % 60).padStart(2, "0")}`, "aria-label": "Delivery time" });
  const names = ["S", "M", "T", "W", "T", "F", "S"];
  const days = names.map((name, index) => el("input", { type: "checkbox", checked: settings.days.includes(index + 1), "aria-label": ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][index] }));
  const sources = [["calendar", "Calendar events"], ["schedules", "Scheduled tasks"], ["agents", "Agent work"], ["approvals", "Approvals"]]
    .map(([key, label]) => [key, el("input", { type: "checkbox", checked: settings[key] !== false }), label]);
  const save = () => {
    const [hours, minutes] = time.value.split(":").map(Number);
    call("briefing.settings", { settings: { ...settings, enabled: enabled.checked, time: (hours || 0) * 60 + (minutes || 0),
      days: days.map((box, index) => box.checked ? index + 1 : 0).filter(Boolean), ...Object.fromEntries(sources.map(([key, box]) => [key, box.checked])) } })
      .then(() => toast("Briefing settings saved")).catch(error => toast(errorText(error), "bad"));
  };
  for (const input of [enabled, time, ...days, ...sources.map(([, box]) => box)]) input.addEventListener("change", save);
  return el("details", { class: "card briefing-settings" }, el("summary", {}, "Delivery"),
    el("label", { class: "row" }, enabled, "Prepare a briefing each morning"),
    el("label", { class: "row" }, "At", time),
    el("div", { class: "row briefing-days", role: "group", "aria-label": "Days" }, days.map((box, index) => el("label", {}, box, names[index]))),
    el("div", { class: "row", role: "group", "aria-label": "Include" }, sources.map(([, box, label]) => el("label", {}, box, ` ${label}`))),
    el("p", { class: "muted", text: "Built on your Mac from Lima's tasks and the calendar you connected. If Lima is closed at that time, it's ready when you open it." }));
}

// MARK: Teach Lima — automations

const STEP_ICONS = { open: "globe", click: "arrow", fill: "paragraph", select: "list", press: "send", wait: "history", download: "download", manual: "key" };

/* Your recorded automations. One opens for review: rename it, reorder,
 * turn off or edit steps, turn a typed value into a parameter, choose when
 * it may run, and test it (a supervised run you step through). */
export async function renderAutomations(app, id = null) {
  setPage("Automations", "bolt");
  const body = el("main", { class: "page narrow automations-page" });
  app.replaceChildren(bar("Automations", el("button", { class: "primary", onclick: () => bridge.browser("teachStart", {}).catch(error => toast(errorText(error), "bad")) }, "Teach Lima a task")), body);
  if (!id) {
    const all = await call("automation.list").catch(() => []);
    body.replaceChildren(all.length ? el("ul", { class: "list" }, all.map(item => el("li", { class: "clickable", onclick: () => bridge.openTab(`about:lima?view=automations&id=${encodeURIComponent(item.id)}`) },
      el("span", { class: "grow" }, el("strong", { text: item.title }), el("span", { class: "muted", text: ` · ${new URL(item.site).host} · ${item.steps.length} steps` })),
      el("span", { class: "badge", text: item.tested ? (item.schedule ? "Scheduled" : "Ready") : "Needs a test" }))))
      : empty("bolt", "Open a website, then choose Teach Lima a task from ⌘T or the page's menu. Do the task once; Lima turns it into steps you can review and run again."));
    return;
  }
  let automation = await call("automation.get", { id }).catch(error => { body.replaceChildren(el("p", { class: "error", text: errorText(error) })); return null; });
  if (!automation) return;
  const save = async (message = "Saved") => {
    try { automation = await call("automation.save", { automation }); toast(message); paint(); } catch (error) { toast(errorText(error), "bad"); }
  };
  const run = supervised => bridge.browser("teachRun", { id: automation.id, supervised }).catch(error => toast(errorText(error), "bad"));
  function paint() {
    const title = el("input", { class: "automation-title", value: automation.title, "aria-label": "Automation name", onchange: () => { automation.title = title.value.trim() || automation.title; save(); } });
    const steps = el("ol", { class: "automation-steps" }, automation.steps.map((step, index) => {
      const label = el("input", { type: "text", value: step.label, "aria-label": `Step ${index + 1}`, onchange: () => { step.label = label.value; save(); } });
      const value = ["fill", "select", "wait"].includes(step.type) ? el("input", { type: "text", class: "automation-value", value: step.value ?? "", "aria-label": "Value",
        onchange: () => { step.value = value.value; save(); } }) : null;
      const move = delta => () => { const list = automation.steps; const [item] = list.splice(index, 1); list.splice(Math.max(1, Math.min(list.length, index + delta)), 0, item); save("Moved"); };
      const toParameter = () => {
        const name = prompt("Name this parameter (it'll be asked for each run)", step.label.replace(/^(Fill in|Choose)\s+/i, ""));
        if (!name) return;
        const pid = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || `value${automation.parameters.length + 1}`;
        automation.parameters.push({ id: pid, label: name, type: /date/i.test(name) ? "date" : "text", defaultValue: step.value ?? "" });
        step.value = `{{${pid}}}`;
        save("Parameter added");
      };
      return el("li", { class: `automation-step${step.enabled === false ? " off" : ""}` },
        el("span", { class: "automation-step-icon" }, icon(STEP_ICONS[step.type] ?? "bolt")),
        el("span", { class: "automation-step-main" }, label, value, step.type === "open" ? el("span", { class: "muted", text: step.url }) : null,
          step.target?.name ? el("span", { class: "muted", text: `Finds “${step.target.name}”${step.target.id ? ` (#${step.target.id})` : ""}` }) : null),
        el("span", { class: "automation-step-actions" },
          value && !String(step.value ?? "").startsWith("{{") ? el("button", { class: "ghost", onclick: toParameter, title: "Ask for this value each run" }, "Parameter") : null,
          index > 0 ? el("button", { class: "ghost", "aria-label": "Move up", onclick: move(-1) }, "↑") : null,
          index > 0 ? el("button", { class: "ghost", "aria-label": "Move down", onclick: move(1) }, "↓") : null,
          index > 0 ? el("button", { class: "ghost", onclick: () => { step.enabled = step.enabled === false; save(step.enabled ? "Step on" : "Step off"); } }, step.enabled === false ? "Turn on" : "Turn off") : null,
          index > 0 ? el("button", { class: "ghost", "aria-label": "Delete step", onclick: () => { automation.steps.splice(index, 1); save("Step deleted"); } }, "×") : null));
    }));
    const addWait = el("button", { class: "ghost", onclick: () => { const text = prompt("Wait until the page shows this text"); if (text) { automation.steps.push({ id: crypto.randomUUID(), type: "wait", label: `Wait for “${text}”`, value: text, enabled: true }); save(); } } }, "+ Wait for text");
    const parameters = automation.parameters.length ? el("section", { class: "card" }, el("h2", { text: "Parameters" }),
      el("ul", { class: "list" }, automation.parameters.map((parameter, index) => el("li", {},
        el("span", { class: "grow" }, el("strong", { text: parameter.label }), el("span", { class: "muted", text: ` · {{${parameter.id}}} · ${parameter.type}` })),
        el("input", { type: parameter.type === "date" ? "date" : "text", value: parameter.defaultValue ?? "", "aria-label": `Default for ${parameter.label}`,
          onchange: event => { parameter.defaultValue = event.target.value; save(); } }),
        el("button", { class: "ghost", onclick: () => { automation.parameters.splice(index, 1); save(); } }, "Remove"))))) : null;
    const time = automation.schedule ? `${String(Math.floor(automation.schedule.time / 60)).padStart(2, "0")}:${String(automation.schedule.time % 60).padStart(2, "0")}` : "09:00";
    const scheduled = el("input", { type: "checkbox", checked: !!automation.schedule, disabled: !automation.tested });
    const at = el("input", { type: "time", value: time, disabled: !automation.schedule });
    const agents = el("input", { type: "checkbox", checked: !!automation.agents, disabled: !automation.tested });
    scheduled.addEventListener("change", () => { automation.schedule = scheduled.checked ? { time: 9 * 60, days: [] } : null; save(); });
    at.addEventListener("change", () => { const [h, m] = at.value.split(":").map(Number); automation.schedule = { ...(automation.schedule ?? { days: [] }), time: h * 60 + m }; save(); });
    agents.addEventListener("change", () => { automation.agents = agents.checked; save(); });
    body.replaceChildren(
      el("header", { class: "automation-head" }, title, el("p", { class: "muted", text: `${new URL(automation.site).host} · version ${automation.revision}` })),
      automation.tested ? null : el("p", { class: "notice", text: "Review the steps, then run a supervised test: Lima does one step at a time and waits for you. After a test passes it can run on its own." }),
      el("div", { class: "row" },
        el("button", { class: "primary", onclick: () => run(true) }, automation.tested ? "Test again" : "Test run"),
        el("button", { disabled: !automation.tested, onclick: () => run(false) }, "Run now"),
        el("button", { class: "ghost danger", onclick: async () => { if (confirm(`Delete “${automation.title}”?`)) { await call("automation.delete", { id: automation.id }); bridge.openTab("about:lima?view=automations"); } } }, "Delete")),
      el("section", { class: "card" }, el("h2", { text: "Steps" }), steps, addWait),
      parameters,
      el("section", { class: "card" }, el("h2", { text: "Run automation" }),
        el("label", { class: "row" }, el("input", { type: "checkbox", checked: true, disabled: true }), "When I ask (⌘T → its name, or here)"),
        el("label", { class: "row" }, scheduled, "Every day at", at),
        el("label", { class: "row" }, agents, "When an authorized agent asks (you approve each run)"),
        automation.tested ? null : el("p", { class: "muted", text: "Scheduling and agents unlock after a test run." })),
      automation.runs.length ? el("section", { class: "card" }, el("h2", { text: "History" }), el("ul", { class: "list" }, [...automation.runs].reverse().map(entry => el("li", {},
        el("span", { class: "grow" }, el("strong", { text: entry.ok ? "Finished" : "Stopped" }), el("span", { class: "muted", text: ` · ${new Date(entry.at).toLocaleString()} · ${entry.by}${entry.supervised ? " · test" : ""}` }),
          entry.error ? el("div", { class: "error", text: entry.error }) : null),
        el("span", { class: "num", text: `${entry.stepsDone} steps` }))))) : null);
  }
  const off = onEvent(message => { if (message.event === "automation.changed" && message.data?.id === automation.id) call("automation.get", { id: automation.id }).then(next => { automation = next; paint(); }).catch(() => {}); });
  window.addEventListener("pagehide", off, { once: true });
  paint();
}

/** Tools: everything Lima can do beyond browsing, each one click away. */
export async function renderTools(app) {
  setPage("Tools", "app");
  const body = el("main", { class: "page tools-page" });
  app.replaceChildren(bar("Tools"), body);
  const open = url => () => bridge.openTab(url);
  const fail = error => toast(errorText(error), "bad");
  const extract = async () => {
    try {
      const record = await call("capture.take", { mode: "region" });
      if (record?.id) bridge.openTab(`about:lima?view=extract&capture=${encodeURIComponent(record.id)}`);
    } catch (error) { fail(error); }
  };
  const board = async () => {
    try {
      const note = await call("research.create", { title: "Research" });
      bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
    } catch (error) { fail(error); }
  };
  const autonomous = await call("chat.autonomous").catch(() => []);
  const working = autonomous.filter(chat => chat.running).length;
  const SECTIONS = [
    ["AI that works for you", [
      { icon: "bolt", hue: 42, title: "Autonomous mode", text: "Let a workspace finish its task without routine approvals. Payments, sign-ins and Lima's security settings always stay with you.",
        status: autonomous.length ? `${autonomous.length} autonomous${working ? ` · ${working} working now` : ""}` : "Off in every chat",
        how: "Switch it on in a workspace chat's header, from the Companion, or for a scheduled task.",
        actions: [["Open workspaces", open("about:lima?view=workspaces")], ["Manage", open("about:lima?view=integrations&section=agents")]] },
      { icon: "calendar", hue: 205, title: "Scheduled tasks", text: "Have an agent do something at a set time or on repeat — optionally autonomously.",
        actions: [["Open", open("about:lima?view=schedules")]] },
      { icon: "spark", hue: 268, title: "Teach Lima", text: "Do a task on a website once; Lima turns it into steps it can repeat, on demand or on a schedule.",
        actions: [["Automations", open("about:lima?view=automations")]] },
      { icon: "agents", hue: 222, title: "Collaboration map", text: "See an agent's helpers, what each is doing and how their work fits together.",
        how: "Open a workspace chat, then its Agents view." },
      { icon: "history", hue: 330, title: "Agent Rewind", text: "Everything agents did, step by step — and put files back the way they were.",
        actions: [["Open", open("about:lima?view=activity&tab=rewind")]] },
      { icon: "calendar", hue: 30, title: "Daily briefing", text: "Your day at a glance: meetings, scheduled tasks, what needs you and what your agents finished.",
        actions: [["Open", open("about:lima?view=briefing")]] },
    ]],
    ["Browse", [
      { icon: "redo", hue: 225, title: "Rewind this tab", text: "Every page a tab visited, on a timeline with pictures. Click one to jump back.",
        how: "Click ⏪ next to the Back button." },
      { icon: "history", hue: 250, title: "Browsing Rewind", text: "Pages you closed, with the space and folder they were in — restore one or a whole group.",
        actions: [["Open", open("about:lima?view=rewind")]] },
      { icon: "check", hue: 150, title: "Smart tab cleanup", text: "Finds duplicates, stale and finished tabs in this space; you choose what changes, and can undo.",
        actions: [["Clean up", open("about:lima?view=cleanup")]] },
      { icon: "copy", hue: 170, title: "Clipboard history", text: "Everything you copied, searchable — text, links, code and colors.",
        how: "⌘⇧V anywhere on your Mac.", actions: [["Open", () => bridge.browser("toolsOpen", { tool: "clipboard" }).catch(fail)]] },
      { icon: "paragraph", hue: 20, title: "Text from the screen", text: "Select any part of the screen to get its text, tables, links, numbers and QR codes. Nothing leaves your Mac.",
        how: "⇧⌘2 anywhere (change it in Settings → Search).", actions: [["Select an area", extract]] },
    ]],
    ["Notes", [
      { icon: "canvas", hue: 268, title: "Research board", text: "Collect sources and ideas as cards, connect them, and let an agent compare and cite.",
        actions: [["New board", board]] },
      { icon: "note", hue: 205, title: "Living & connected notes", text: "Notes with live values, checklists and formulas, linked to related notes and shown on a graph.",
        actions: [["Notebook", open("about:lima?view=notes")], ["How it works", open("about:lima?view=notes-help")]] },
      { icon: "note", hue: 30, title: "Recipe importer", text: "Turn a recipe page into a clean note with servings you can scale.",
        how: "On a recipe page, search “Import recipe”.", actions: [["Show command", () => bridge.browser("toolsOpen", { command: "import recipe" }).catch(fail)]] },
      { icon: "check", hue: 140, title: "Milestones", text: "Tag a checklist item #milestone and tick it off for a little celebration.",
        how: "Celebration style is in Settings → Appearance." },
    ]],
    ["Connect your AI tools", [
      { icon: "integrations", hue: 205, title: "Lima in Claude Code, Codex, OpenCode and more", text: "Give your AI tools your notes, search and activity through Lima's MCP server.",
        actions: [["Set up", open("about:lima?view=integrations&section=data")]] },
    ]],
  ];
  const card = item => el("article", { class: "tool-card", style: `--tool-hue: ${item.hue}` },
    el("div", { class: "tool-top" }, el("span", { class: "tool-chip", "aria-hidden": "true" }, icon(item.icon)),
      el("div", { class: "grow" }, el("h3", { text: item.title }), item.status ? el("span", { class: "tool-status", text: item.status }) : null)),
    el("p", { class: "tool-text", text: item.text }),
    item.how ? el("p", { class: "tool-how", text: item.how }) : null,
    item.actions?.length ? el("div", { class: "tool-actions" }, item.actions.map(([label, run], index) =>
      el("button", { type: "button", class: index ? "ghost" : "primary", onclick: run }, label))) : null);
  body.replaceChildren(
    el("p", { class: "tools-intro muted", text: "What Lima can do beyond browsing. Each one also lives where you'd use it — this is the map." }),
    ...SECTIONS.map(([title, items]) => el("section", { class: "tools-section", "aria-label": title },
      el("h2", { text: title }), el("div", { class: "tools-grid" }, items.map(card)))));
}
