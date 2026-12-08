/* Command history and the universal Run page — projections of the
 * capability manifest. */
import { bar, bridge, call, el, errorText, icon, onEvent, relativeTime, setPage } from "./lib.js";
import { capabilities, empty, hueFor, onCapabilityRun, resultView, runCapability, skeleton, tile, toast } from "./components.js";

const page = (...children) => el("div", { class: "page narrow" }, ...children);
const card = (title, ...children) => el("section", { class: "card" }, title ? el("h2", {}, ...[].concat(title)) : null, ...children);

// MARK: Command history (every capability run since Lima started, kept in memory)

export async function renderActivity(app) {
  setPage("Command History", "activity", 150);
  const list = el("div", { class: "timeline" });
  const listTab = el("span", { class: "tab" }, "Commands");
  const listModule = el("section", { class: "mod" }, el("div", { class: "mod-head" }, listTab), list);
  const filter = el("select", { "aria-label": "Origin" }, ["all", "browser", "mcp", "automation"].map(o => el("option", { value: o, text: o === "all" ? "All surfaces" : o })));
  app.replaceChildren(bar("Command History", filter), page(listModule));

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
  onCapabilityRun(run => { runs = [run, ...runs].slice(0, 300); draw(); });
  draw();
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


// MARK: Daily Briefing

const BRIEFING_SECTIONS = [["attention", "Needs your attention"], ["upcoming", "Coming up"], ["failed", "Didn't finish"], ["completed", "Completed since last time"]];

/* What needs you, what's next and what finished, from Lima's own records
 * and the calendar you connected. Every item opens the real thing; marked
 * reviewed, it isn't shown again. */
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
  const SECTIONS = [
    ["Browse", [
      { icon: "redo", hue: 225, title: "Rewind this tab", text: "Every page a tab visited, on a timeline with pictures. Click one to jump back.",
        how: "Click the double arrow to the left of Back." },
      { icon: "history", hue: 250, title: "Browsing Rewind", text: "Pages you closed, with their folders — restore one or a whole group.",
        actions: [["Open", open("about:lima?view=rewind")]] },
      { icon: "check", hue: 150, title: "Smart tab cleanup", text: "The broom tidies your temporary tabs and sorts them into groups like Shopping or Development, with Undo. Or review every tab and choose what changes.",
        how: "Click the broom on the line above your open tabs.", actions: [["Review tabs", open("about:lima?view=cleanup")]] },
      { icon: "copy", hue: 170, title: "Clipboard history", text: "Everything you copied, searchable — text, links, code and colors.",
        how: "⌃⌘V, in Lima or any app.", actions: [["Open", () => bridge.browser("toolsOpen", { tool: "clipboard" }).catch(fail)]] },
      { icon: "paragraph", hue: 20, title: "Text from the screen", text: "Select any part of the screen to get its text, tables, links, numbers and QR codes. Nothing leaves your Mac.",
        how: "⇧⌘2 anywhere (change it in Settings → Search).", actions: [["Select an area", extract]] },
    ]],
    ["Notes", [
      { icon: "canvas", hue: 268, title: "Research board", text: "Collect sources and ideas as cards, connect them, and link related material.",
        actions: [["New board", board]] },
      { icon: "note", hue: 205, title: "Living & connected notes", text: "Notes with live values, checklists and formulas, linked to related notes and shown on a graph.",
        actions: [["Notebook", open("about:lima?view=notes")], ["How it works", open("about:lima?view=notes-help")]] },
      { icon: "note", hue: 30, title: "Recipes", text: "Save a recipe page as a note with servings you can scale, step timers and a timeline.",
        how: "On a recipe page, right-click and choose “Save Recipe to Notebook”.", actions: [["Show command", () => bridge.browser("toolsOpen", { command: "save recipe" }).catch(fail)]] },
      { icon: "check", hue: 140, title: "Milestones", text: "Tag a checklist item #milestone and tick it off for a little celebration.",
        how: "Celebration style is in Settings → Appearance." },
    ]],
    ["Automate", [
      { icon: "bolt", hue: 95, title: "Automations", text: "Steps Lima runs for you: from ⌘K, a shortcut, a schedule, a site you open, or when you come back to your Mac. A short walkthrough sets one up.",
        how: "Also in Lima Search (type automations) and the sidebar's More menu.",
        actions: [["Open", open("about:lima?view=automations")], ["New automation", open("about:lima?view=automations&automation=new")]] },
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
