import { bridge, call, el, errorText, icon, onEvent } from "./lib.js";
import { expand, reconcile, refresh } from "./settings-motion.js";
import { appLine, CHANGES, groupByDay, INSTALLABLE, monogram, signerText } from "./mcp-activity.sys.mjs";
/* Settings → Integrations, for AI apps (Lima as an MCP server). Three parts,
 * top to bottom, and Advanced below them:
 *
 * 1. The switch, "Let AI apps use Lima", off by default. Turning it on shows
 *    one disclaimer (what any app can do, what none can ever do) with one
 *    button, Turn On. "What apps can do" opens it again.
 * 2. Connected apps: one row each (icon, name, "Last used 2 min ago",
 *    Disconnect); clicking a row expands its last 10 actions in place, with
 *    Block. Below them, one-click Install for Claude Desktop, Claude Code,
 *    Codex, OpenCode and Cursor, and "Copy setup for another app".
 * 3. Activity: every app's calls for 30 days, grouped by day, with filter
 *    chips (an app, Read, Created, Edited) and Undo on each change.
 *
 * Advanced holds per-app limits and presets, who signed each app's program,
 * and connections Lima made to other MCP servers before 6.1.
 *
 * 4. Arranging (2026-12-18), off by default: its own switch lets apps
 *    arrange the Notebook's folders, the sidebar's tab folders and files in
 *    folders you add here (each change a toast with Undo and a line in
 *    Activity); a second switch lets them read a page's key sentences.
 *
 * Apps never control the browser (open, close, switch or reload tabs), reach
 * other files, passwords, cookies or private windows, whatever is chosen here. */

const RESULTS = { denied: "Not allowed", failed: "Failed" };
const home = path => String(path ?? "").replace(/^\/Users\/[^/]+/, "~");
const fileName = path => String(path).split("/").pop();
const section = (title, ...children) => el("section", { class: "card mcp-part" }, el("h2", { text: title }), ...children);

/** The disclaimer: what any connected app can do and what none can ever do.
 * With `turnOn` it ends in Turn On (and Cancel); otherwise in Done. Resolves
 * true when you chose Turn On. */
export async function disclaimerSheet({ turnOn = false } = {}) {
  const text = await call("mcp.access.disclaimer").catch(() => ({ can: [], never: [] }));
  return new Promise(resolve => {
    const done = value => { dialog.close(); resolve(value); };
    const confirm = el("button", { type: "button", class: "primary", onclick: () => done(true) }, turnOn ? "Turn On" : "Done");
    const dialog = el("dialog", { class: "mcp-disclaimer", "aria-labelledby": "mcp-disclaimer-title" },
      el("h2", { id: "mcp-disclaimer-title", text: turnOn ? "Let AI apps use Lima?" : "What AI apps can do" }),
      el("p", { class: "muted", text: "Any app you connect over MCP, such as Claude, Codex, OpenCode or Cursor, gets the same access. Nothing asks again." }),
      el("div", { class: "mcp-disclaimer-lists" },
        el("div", { class: "mcp-can" }, el("h3", { text: "Any connected app can" }),
          el("ul", {}, (text.can ?? []).map(line => el("li", {}, icon("check"), el("span", { text: line }))))),
        el("div", { class: "mcp-never" }, el("h3", { text: "No app can ever" }),
          el("ul", {}, (text.never ?? []).map(line => el("li", {}, icon("close"), el("span", { text: line })))))),
      el("p", { class: "muted mcp-disclaimer-foot", text: "Every call is listed under Activity, and changes have Undo. Apps wait while Lima is locked. Turn this off to end every session at once." }),
      el("div", { class: "row mcp-disclaimer-buttons" }, turnOn ? el("button", { type: "button", class: "ghost", onclick: () => done(false) }, "Cancel") : null, confirm));
    dialog.addEventListener("cancel", event => { event.preventDefault(); done(false); });
    dialog.addEventListener("close", () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    confirm.focus();
  });
}

/** Settings → Integrations: the three parts and Advanced, as cards. */
export function appAccessSettings() {
  const status = el("p", { class: "muted mcp-status", role: "status" });
  const access = el("input", { type: "checkbox", id: "mcp-switch", "aria-label": "Let AI apps use Lima", "data-no-saved-check": "" });
  const apps = el("ul", { class: "list mcp-apps" });
  const installs = el("div", { class: "mcp-installs" });
  const chips = el("div", { class: "row mcp-activity-chips", role: "group", "aria-label": "Filter activity" });
  const days = el("div", { class: "mcp-days" });
  const advanced = el("div", { class: "mcp-advanced-body" });
  let state = { enabled: false, connections: [], detected: [], host: "lima-host", choices: { kinds: [], presets: [] }, titles: {} };
  const filters = { connection: "", change: "" };
  const open = new Set();

  access.addEventListener("change", async () => {
    const wanted = access.checked;
    access.checked = !wanted;
    access.disabled = true;
    try {
      if (wanted && !(await disclaimerSheet({ turnOn: true }))) return;
      await call("mcp.external", { enabled: wanted });
      access.checked = wanted;
      status.textContent = wanted ? "On. Apps you connect can read and create, and nothing asks again." : "Off. Every app's session ended, and none can connect.";
      await draw();
    } catch (error) { status.textContent = errorText(error); }
    finally { access.disabled = false; }
  });

  const switchPart = section("AI apps",
    el("label", { class: "row appearance-checkbox setting-check mcp-switch" }, access,
      el("span", {}, el("strong", { text: "Let AI apps use Lima" }),
        el("small", { class: "muted", text: "Apps can read and create. They can't control your browser." }))),
    el("div", { class: "row mcp-switch-links" },
      el("button", { type: "button", class: "link", onclick: () => disclaimerSheet() }, "What apps can do"), status));
  const appsPart = section("Connected apps", apps, installs);
  const activityPart = section("Activity", chips, days);
  const arrangePart = arrangeSettings();
  const advancedPart = el("details", { class: "mcp-advanced" }, el("summary", { text: "Advanced" }), advanced);
  // Rows that are open refill their last 10 actions as calls come in.
  const fillers = new Map();

  // Redraws can overlap (a change and its broadcast): only the newest paints.
  let drawing = 0;
  async function draw() {
    const run = ++drawing;
    const [enabled, connections, detected, host, choices] = await Promise.all([call("mcp.external"), call("mcp.access.connections"),
      bridge.browser("mcpSetupDetect", {}).catch(() => []), bridge.browser("hostPath", {}).catch(() => "lima-host"),
      call("mcp.access.presets").catch(() => ({ kinds: [], presets: [] }))]);
    const titles = Object.keys(state.titles).length ? state.titles : await toolTitles();
    const outbound = await call("mcp.connection.list").catch(() => []);
    const unverified = await call("mcp.access.unverified").catch(() => ({ block: false }));
    if (run !== drawing) return;
    state = { enabled, connections, detected, host, choices, titles, outbound, unverified };
    access.checked = enabled;
    drawApps();
    drawInstalls();
    drawAdvanced();
    await drawActivity();
  }

  /** Part 2: one row per app that connected, or that Lima installed itself in. */
  function drawApps() {
    const rows = [];
    const listed = new Set();
    for (const connection of state.connections) {
      listed.add(connection.id);
      rows.push(appRow(connection, state.detected.find(item => item.id === connection.id)));
    }
    for (const found of state.detected.filter(item => item.connected && !listed.has(item.id))) {
      rows.push(appRow(null, found));
    }
    if (!rows.length) {
      rows.push(el("li", { class: "muted mcp-empty", "data-key": "empty",
        text: state.enabled ? "No app has connected yet. Install Lima in one below, or copy the setup into any app that supports MCP."
          : "Turn on Let AI apps use Lima, then install Lima in an app below." }));
    }
    reconcile(apps, rows);
  }

  function appRow(connection, found) {
    const id = connection?.id ?? found.id;
    const name = connection?.name ?? found.name;
    const blocked = connection && !connection.enabled;
    let line = appLine(connection);
    if (connection?.pausedUntil) line += ` · paused until ${new Date(connection.pausedUntil).toLocaleTimeString([], { timeStyle: "short" })}`;
    const detail = el("div", { class: "mcp-app-detail", hidden: true });
    const note = el("span", { class: "muted", role: "status" });
    const toggle = el("button", { type: "button", class: "mcp-app-main", "aria-expanded": "false", disabled: !connection },
      el("span", { class: "mcp-avatar", "aria-hidden": "true", text: monogram(name) }),
      el("span", { class: "mcp-app-words" }, el("strong", { text: name }), el("small", { class: "muted", text: line })),
      connection ? icon("chevron", "icon mcp-app-chevron") : null);
    const actions = el("span", { class: "row mcp-app-actions" }, note,
      blocked ? el("button", { type: "button", onclick: () => setBlocked(false) }, "Unblock")
        : el("button", { type: "button", "data-disconnect": id, onclick: event => disconnect(event.target) }, "Disconnect"));
    const row = el("li", { class: "mcp-app", "data-key": id, "data-app": id }, el("div", { class: "mcp-app-head" }, toggle, actions), detail);
    toggle.addEventListener("click", () => {
      const opening = detail.hidden;
      toggle.setAttribute("aria-expanded", String(opening));
      if (opening) { open.add(id); fillDetail(); } else open.delete(id);
      expand(detail, opening);
    });
    if (open.has(id) && connection) { detail.hidden = false; toggle.setAttribute("aria-expanded", "true"); fillDetail(); }
    fillers.set(id, () => { if (open.has(id) && connection) fillDetail(); });

    async function fillDetail() {
      const recent = await call("mcp.access.activity", { connection: id, limit: 10 }).catch(() => []);
      detail.replaceChildren(
        recent.length ? el("ul", { class: "mcp-recent" }, recent.map(entry => activityRow(entry, { app: false })))
          : el("p", { class: "muted", text: "Nothing in the last 30 days." }),
        el("div", { class: "row mcp-app-more" },
          blocked ? null : el("button", { type: "button", class: "ghost danger", onclick: () => setBlocked(true) }, `Block ${name}`),
          el("small", { class: "muted", text: blocked ? "" : "Blocking ends its session and stops it connecting until you unblock it." })));
    }
    async function setBlocked(value) {
      try { await call("mcp.access.setEnabled", { id, enabled: !value }); status.textContent = value ? `${name} is blocked.` : `${name} can connect again.`; await draw(); }
      catch (error) { note.textContent = errorText(error); }
    }
    async function disconnect(button) {
      button.disabled = true;
      try {
        const removed = found?.connected ? await bridge.browser("mcpSetupRemove", { id }) : null;
        if (connection) await call("mcp.access.disconnect", { id });
        open.delete(id);
        status.textContent = removed?.removed ? `${name} disconnected. Lima took itself out of ${home(removed.path)} and kept a backup next to it.`
          : `${name} disconnected. It can connect again while AI apps are on; block it to stop that.`;
        await draw();
      } catch (error) { button.disabled = false; note.textContent = errorText(error); }
    }
    return row;
  }

  /** One-click Install for the five apps, and the setup for any other. */
  function drawInstalls() {
    const config = JSON.stringify({ mcpServers: { lima: { command: state.host, args: ["mcp"] } } }, null, 2);
    const result = el("div", { class: "mcp-install-result", role: "status" });
    const buttons = INSTALLABLE.map(([id, name]) => {
      const found = state.detected.find(item => item.id === id);
      if (found?.connected) return el("span", { class: "mcp-install installed", "data-install": id }, icon("check"), name);
      if (!found) return el("span", { class: "mcp-install missing", "data-install": id, title: `${name} isn't on this Mac` }, name);
      return el("button", { type: "button", class: "mcp-install", "data-install": id, onclick: event => install(event.currentTarget, id, name) }, icon("plus"), name);
    });
    const copy = el("button", { type: "button", class: "link", onclick: () => {
      bridge.copy(config);
      result.replaceChildren(el("p", { class: "muted mcp-note", text: "Copied. Add it to the app's MCP settings, then restart the app." }), el("pre", { class: "mcp-code", text: config }));
    } }, "Copy setup for another app");
    installs.replaceChildren(el("p", { class: "mcp-install-label", text: "Install Lima in" }), el("div", { class: "mcp-install-row" }, buttons), copy, result);

    async function install(button, id, name) {
      button.disabled = true;
      result.replaceChildren();
      try {
        const plan = await bridge.browser("mcpSetupPreview", { id });
        if (plan.manual) {
          bridge.copy(plan.added);
          result.replaceChildren(el("p", { class: "muted mcp-note", text: `${plan.reason} Lima copied the lines to add to ${home(plan.path)}.` }),
            el("pre", { class: "mcp-code", text: plan.added }));
          button.disabled = false;
          return;
        }
        const done = await bridge.browser("mcpSetupInstall", { id, expect: plan.after });
        await draw();
        installs.querySelector(".mcp-install-result")?.replaceChildren(el("p", { class: "muted mcp-note",
          text: `Added to ${home(plan.path)}${done.backup ? ` (backup: ${fileName(done.backup)})` : ""}. ${plan.restart} to start using Lima.${state.enabled ? "" : " Turn on Let AI apps use Lima first."}` }),
          el("details", { class: "mcp-added" }, el("summary", { text: "What Lima added" }), el("pre", { class: "mcp-code", text: plan.added })));
      } catch (error) {
        button.disabled = false;
        result.replaceChildren(el("p", { class: "error", text: `${name}: ${errorText(error)}` }));
      }
    }
  }

  /** Part 3: every app's activity, by day, with chips and Undo. */
  async function drawActivity() {
    // An unverified app shares its name with the app it claims to be: say so.
    const names = Object.fromEntries(state.connections.map(app => [app.id, app.verified === false ? `${app.name} (unverified)` : app.name]));
    const params = {};
    if (filters.connection) params.connection = filters.connection;
    if (filters.change) params.kind = filters.change;
    const [entries, all] = await Promise.all([call("mcp.access.activity", params).catch(() => []),
      chips.childElementCount ? Promise.resolve(null) : call("mcp.access.activity", { limit: 300 }).catch(() => [])]);
    const seen = new Set([...state.connections.map(app => app.id), ...(all ?? []).map(entry => entry.connection)]);
    const chip = (label, key, value) => {
      const pressed = filters[key] === value;
      return el("button", { type: "button", class: "mcp-chip", "aria-pressed": String(pressed), onclick: () => {
        filters[key] = pressed ? "" : value;
        drawActivity().then(() => refresh(days));
      } }, label);
    };
    chips.replaceChildren(...[...seen].filter(id => names[id] || filters.connection === id).map(id => chip(names[id] ?? id, "connection", id)),
      el("span", { class: "mcp-chip-gap", "aria-hidden": "true" }),
      ...Object.entries(CHANGES).map(([value, label]) => chip(label, "change", value)));
    if (!entries.length) {
      days.replaceChildren(el("p", { class: "muted", text: filters.connection || filters.change ? "Nothing matches these filters." : "Nothing in the last 30 days." }));
      return;
    }
    days.replaceChildren(...groupByDay(entries).map(([label, items]) => el("div", { class: "mcp-day" }, el("h3", { text: label }),
      el("ul", { class: "mcp-activity-list" }, items.map(entry => activityRow(entry, { app: !filters.connection, names }))))));
  }

  /** One call: when, which app, what and to what, and Undo for a change. */
  function activityRow(entry, { app = true, names = {} } = {}) {
    const undo = entry.canUndo || entry.undoneAt ? el("button", { type: "button", class: "ghost mcp-undo", disabled: !!entry.undoneAt }, entry.undoneAt ? "Undone" : "Undo") : null;
    undo?.addEventListener("click", async () => {
      undo.disabled = true;
      try { await call("mcp.access.undo", { id: entry.id }); undo.textContent = "Undone"; }
      catch (error) { undo.disabled = false; undo.title = errorText(error); status.textContent = errorText(error); }
    });
    const who = app ? (names[entry.connection] ?? state.connections.find(item => item.id === entry.connection)?.name ?? entry.connection) : "";
    return el("li", { class: "mcp-activity-row", "data-change": entry.change ?? "", title: entry.detail ?? "" },
      el("time", { class: "muted", text: new Date(entry.at).toLocaleTimeString([], { timeStyle: "short" }) }),
      el("span", { class: "mcp-activity-what" }, who ? el("strong", { text: `${who} ` }) : null,
        el("span", { text: state.titles?.[entry.tool] ?? entry.tool }), entry.target ? el("span", { class: "muted", text: ` · ${entry.target}` }) : null),
      CHANGES[entry.change] && entry.result === "done" ? el("span", { class: "badge", text: CHANGES[entry.change] }) : null,
      RESULTS[entry.result] ? el("span", { class: "badge warn", text: RESULTS[entry.result] }) : null, undo);
  }

  /** Advanced: limits and presets per app, who signed it, older connections. */
  function drawAdvanced() {
    const parts = [];
    const live = state.connections.filter(app => app.enabled);
    if (live.length) {
      parts.push(el("div", { class: "card mcp-limits" }, el("h2", { text: "What each app may do" }),
        el("p", { class: "muted", text: "Every app may read and create unless you limit it here. Apps never control your browser, whatever you choose." }),
        ...live.map(app => limitsPanel(app))));
    }
    if (!parts.length) parts.push(el("p", { class: "muted", text: "Limits and presets appear here once an app has connected." }));
    parts.push(unverifiedCard());
    if (state.outbound?.length) parts.push(olderConnections(state.outbound));
    advanced.replaceChildren(...parts);
  }

  /** Whether apps Lima can't verify by their developer's signature may connect. */
  function unverifiedCard() {
    const message = el("span", { class: "muted", role: "status" });
    const box = el("input", { type: "checkbox", checked: !!state.unverified?.block, "data-no-saved-check": "" });
    box.addEventListener("change", async () => {
      try {
        await call("mcp.access.unverified", { block: box.checked });
        message.textContent = box.checked ? "Only verified apps can connect now." : "Unverified apps can connect again.";
      } catch (error) { box.checked = !box.checked; message.textContent = errorText(error); }
    });
    return el("div", { class: "card mcp-unverified" }, el("h2", { text: "Unverified apps" }),
      el("p", { class: "muted", text: "Lima verifies an app by its developer's signature. An app started through a script or a tool such as node or python can't be verified, so it's listed on its own and marked unverified." }),
      el("label", { class: "toggle" }, box, "Block apps Lima can't verify"), message);
  }

  function limitsPanel(app) {
    const message = el("span", { class: "muted", role: "status" });
    const held = new Set(app.kinds ?? []);
    const { kinds, presets } = state.choices;
    const preset = el("select", { "aria-label": `What ${app.name} may do` },
      presets.map(item => el("option", { value: item.id, text: item.name, selected: item.id === app.preset })),
      el("option", { value: "", text: "Custom", selected: !app.preset }));
    const boxes = kinds.map(kind => el("input", { type: "checkbox", checked: held.has(kind.id), value: kind.id }));
    const apply = async change => {
      try { await call("mcp.access.applyKinds", { id: app.id, ...change }); await draw(); }
      catch (error) { message.textContent = errorText(error); }
    };
    for (const box of boxes) box.addEventListener("change", () => apply({ kinds: boxes.filter(item => item.checked).map(item => item.value) }));
    preset.addEventListener("change", () => { if (preset.value) apply({ preset: preset.value }); });
    const saveAs = el("button", { type: "button", class: "ghost", onclick: async () => {
      const title = prompt("Name this preset", "");
      if (!title?.trim()) return;
      try {
        const saved = await call("mcp.access.savePreset", { name: title.trim(), kinds: boxes.filter(item => item.checked).map(item => item.value) });
        await apply({ preset: saved.id });
      } catch (error) { message.textContent = errorText(error); }
    } }, "Save as Preset…");
    const custom = presets.find(item => item.id === app.preset && !item.builtIn);
    const remove = custom ? el("button", { type: "button", class: "ghost", onclick: async () => {
      try { await call("mcp.access.deletePreset", { id: app.preset }); await draw(); } catch (error) { message.textContent = errorText(error); }
    } }, "Delete Preset") : null;
    const group = kind => el("fieldset", { class: "mcp-kinds" }, el("legend", { text: kind === "read" ? "Read" : "Create and edit" }),
      kinds.map((item, index) => item.kind === kind ? el("label", { class: "toggle" }, boxes[index], item.label) : null).filter(Boolean));
    const signer = signerText(app);
    return el("details", { class: "mcp-kinds-panel", "data-app": app.id }, el("summary", { text: app.name }),
      el("div", { class: "row" }, el("label", { class: "row" }, "Preset", preset), saveAs, remove, message),
      group("read"), group("create"),
      el("p", { class: "muted mcp-note mcp-signer", text: signer }));
  }

  draw().catch(error => { status.textContent = errorText(error); });
  onEvent(message => {
    if (message.event === "mcp.access.changed") draw().catch(() => {});
    if (message.event === "mcp.activity") {
      drawActivity().catch(() => {});
      fillers.get(message.data?.connection ?? "")?.();
      // A new app connected: its row slides in.
      if (message.data?.connection && !state.connections.some(app => app.id === message.data.connection)) draw().catch(() => {});
    }
  });
  return [switchPart, appsPart, arrangePart, activityPart, advancedPart];
}

/** Arranging: its own switch, the folders on the Mac apps may arrange, and
 * the page summaries switch. Off and empty by default. */
function arrangeSettings() {
  const status = el("span", { class: "muted", role: "status" });
  const arrange = el("input", { type: "checkbox", id: "mcp-arrange", "data-no-saved-check": "" });
  const summaries = el("input", { type: "checkbox", id: "mcp-summaries", "data-no-saved-check": "" });
  const folders = el("ul", { class: "list mcp-arrange-folders" });
  const add = el("button", { type: "button", class: "ghost", "data-arrange-add": "" }, icon("plus"), "Add Folder…");
  const paint = state => {
    arrange.checked = !!state.arrange;
    summaries.checked = !!state.summaries;
    folders.replaceChildren(...(state.folders ?? []).map(path => el("li", { class: "row mcp-arrange-folder", "data-folder": path },
      icon("folder"), el("span", { class: "grow", text: home(path) }),
      el("button", { type: "button", class: "ghost", onclick: () => change({ remove: path }) }, "Remove"))));
    if (!state.folders?.length) folders.append(el("li", { class: "muted", text: "No folders yet. Apps can't reach any file on your Mac until you add one." }));
  };
  async function change(params) {
    try { paint(await call("mcp.access.arrange", params)); status.textContent = ""; }
    catch (error) { status.textContent = errorText(error); }
  }
  arrange.addEventListener("change", () => change({ arrange: arrange.checked }));
  summaries.addEventListener("change", () => change({ summaries: summaries.checked }));
  add.addEventListener("click", async () => {
    try { const state = await bridge.browser("mcpArrangeFolder", {}); if (state) paint(state); }
    catch (error) { status.textContent = errorText(error); }
  });
  call("mcp.access.arrange").then(paint, error => { status.textContent = errorText(error); });
  onEvent(message => { if (message.event === "mcp.access.changed") call("mcp.access.arrange").then(paint, () => {}); });
  return section("Arranging",
    el("label", { class: "row appearance-checkbox setting-check" }, arrange,
      el("span", {}, el("strong", { text: "Let apps arrange folders and files" }),
        el("small", { class: "muted", text: "Move, rename and make Notebook folders, sidebar tab folders and files in the folders below. Files go to the Trash, never deleted. Every change shows a toast with Undo." }))),
    el("p", { class: "mcp-install-label", text: "Folders on your Mac apps may arrange" }), folders,
    el("div", { class: "row" }, add, status),
    el("label", { class: "row appearance-checkbox setting-check" }, summaries,
      el("span", {}, el("strong", { text: "Let apps read page summaries" }),
        el("small", { class: "muted", text: "An app can ask for a page's key sentences, picked on your Mac from Reader View's text. Nothing is generated, and lines aimed at AI are left out." }))));
}

/** Connections Lima 5 and 6.0 made to other MCP servers. Lima no longer adds
 * them; existing ones keep working in Lima Search and Automations until removed. */
function olderConnections(connections) {
  const list = el("ul", { class: "list" });
  const node = el("div", { class: "card mcp-older" }, el("h2", { text: "Older connections to other MCP servers" }),
    el("p", { class: "muted mcp-note", text: "Lima no longer adds connections to other MCP servers. These keep working in Lima Search and Automations until you remove them." }),
    list);
  for (const connection of connections) {
    const report = el("ol", { class: "mcp-diagnosis muted", hidden: true, "aria-live": "polite" });
    list.append(el("li", { class: "mcp-older-row" }, el("span", { class: "grow", text: connection.name }),
      // Each step of reaching the server, timed, with what went wrong.
      el("button", { class: "ghost", onclick: async event => {
        event.target.disabled = true;
        report.hidden = false;
        report.replaceChildren(el("li", { text: "Checking…" }));
        try {
          const result = await call("mcp.connection.diagnose", { id: connection.id, requestId: crypto.randomUUID() });
          report.replaceChildren(...result.steps.map(step => el("li", { class: step.ok ? "ok" : "bad",
            text: `${step.ok ? "✓" : "✕"} ${step.step}: ${step.detail}${step.ms ? ` (${step.ms} ms)` : ""}` })));
        } catch (error) { report.replaceChildren(el("li", { class: "bad", text: errorText(error) })); }
        event.target.disabled = false;
      } }, "Diagnose"),
      // Remote servers that offer OAuth: sign in once (OAuth 2.1 with PKCE);
      // Lima keeps the tokens in its own secrets store and refreshes them.
      connection.endpoint?.startsWith("https:") ? el("button", { class: "ghost", "data-oauth": connection.oauth ? "signed-in" : "", onclick: async event => {
        const button = event.target;
        button.disabled = true;
        try {
          if (connection.oauth) {
            await call("mcp.connection.signOut", { id: connection.id });
            connection.oauth = false;
            button.textContent = "Sign In…";
            report.hidden = false;
            report.replaceChildren(el("li", { text: "Signed out. Lima forgot this server's tokens." }));
          } else {
            const started = await call("mcp.connection.signIn", { id: connection.id });
            bridge.openTab(started.authorizationURL);
            report.hidden = false;
            const page = new URL(started.authorizationURL).host;
            const service = started.authorizationServer ?? page;
            const through = service === started.server ? "" : `${started.server} signs you in through ${service}. `;
            report.replaceChildren(el("li", { text: `${through}Finish signing in on the page Lima opened (${page}). This waits up to 10 minutes.` }));
            const done = onEvent(message => {
              if (message.event !== "mcp.connection.signedIn" || message.data?.id !== connection.id) return;
              done?.();
              connection.oauth = !message.data.error;
              button.textContent = connection.oauth ? "Sign Out" : "Sign In…";
              report.replaceChildren(el("li", { class: message.data.error ? "bad" : "ok", text: message.data.error ?? "Signed in." }));
            });
          }
        } catch (error) { report.hidden = false; report.replaceChildren(el("li", { class: "bad", text: errorText(error) })); }
        button.disabled = false;
      } }, connection.oauth ? "Sign Out" : "Sign In…") : null,
      el("button", { class: "ghost", onclick: async event => {
        event.target.disabled = true;
        try {
          await call("mcp.connection.remove", { id: connection.id });
          event.target.closest("li").remove();
          if (!list.children.length) node.remove();
        } catch (error) { event.target.disabled = false; event.target.title = errorText(error); }
      } }, "Remove"), report));
  }
  return node;
}

/** Each tool's title from Lima's capability registry, for the activity log. */
async function toolTitles() {
  const registry = await call("capabilities.typed").catch(() => []);
  return Object.fromEntries(registry.map(entry => [entry.name, entry.title]));
}

/** Settings → Privacy & Security: a short line about AI apps, with the way
 * to Integrations, where the switch and everything else lives. */
export function appGrantSettings() {
  const line = el("p", { class: "muted" });
  const node = el("div", { class: "settings-link-row mcp-privacy-line" },
    el("span", {}, el("strong", { text: "Let AI apps use Lima" }), line),
    el("button", { type: "button", onclick: () => bridge.openTab("about:lima?view=integrations&section=integrations") }, "Open Integrations…"));
  async function draw() {
    const [enabled, connections] = await Promise.all([call("mcp.external"), call("mcp.access.connections").catch(() => [])]);
    const count = connections.filter(app => app.enabled).length;
    line.textContent = enabled ? `On. ${count ? `${count} ${count === 1 ? "app" : "apps"} connected. ` : ""}Apps can read and create; they can't control your browser or see passwords, cookies or private windows.`
      : "Off. No AI app can use Lima.";
  }
  draw().catch(error => { line.textContent = errorText(error); });
  onEvent(message => { if (message.event === "mcp.access.changed") draw().catch(() => {}); });
  return node;
}
