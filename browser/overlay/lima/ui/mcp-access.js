import { bridge, call, el, errorText, onEvent, relativeTime } from "./lib.js";
/* Apps that connect to Lima (Lima as an MCP server): the switch that lets
 * them, each app with its own on/off switch and activity, and the list of
 * everything they were allowed (Privacy & Security). */

const RESULTS = { done: "Done", denied: "Not allowed", failed: "Failed" };
const DURATIONS = { session: "Until it disconnects", always: "Always" };

/** Settings → Integrations: "Let apps connect to Lima" and the apps. */
export function appAccessSettings() {
  const root = el("div", { class: "mcp-access" });
  const status = el("p", { class: "muted", role: "status" });
  const apps = el("ul", { class: "list mcp-apps" });
  const setup = el("div");
  const access = el("input", { type: "checkbox", "aria-label": "Let apps connect to Lima" });
  access.addEventListener("change", async () => {
    access.disabled = true;
    const desired = access.checked;
    try {
      await call("mcp.external", { enabled: desired });
      await draw();
    } catch (error) {
      access.checked = !desired;
      status.textContent = errorText(error);
    } finally { access.disabled = false; }
  });
  root.append(el("label", { class: "toggle" }, access, "Let apps connect to Lima"),
    el("p", { class: "muted", text: "Apps such as Claude or Cursor can use your tabs, pages and notes over MCP. Lima asks before each new kind of access, and never shares passwords, cookies or private windows." }),
    status, apps, setup);

  async function draw() {
    const enabled = await call("mcp.external");
    access.checked = enabled;
    apps.replaceChildren();
    setup.replaceChildren();
    if (!enabled) return;
    const connections = await call("mcp.access.connections");
    if (!connections.length) apps.append(el("li", { class: "muted", text: "No app has connected yet." }));
    for (const app of connections) apps.append(appRow(app));
    const host = await bridge.browser("hostPath", {}).catch(() => "lima-host");
    const config = JSON.stringify({ mcpServers: { lima: { command: host, args: ["mcp"] } } }, null, 2);
    setup.append(el("details", {}, el("summary", { text: "Connect an app" }),
      el("p", { class: "muted", text: "Add Lima to the app's MCP settings with this configuration." }),
      el("pre", { class: "mcp-code", text: config }),
      el("button", { class: "ghost", onclick: () => bridge.copy(config) }, "Copy Configuration")));
  }

  function appRow(app) {
    const allowed = el("input", { type: "checkbox", checked: app.enabled, "aria-label": `Allow ${app.name}` });
    const log = el("div", { class: "mcp-activity" });
    const activity = el("details", {}, el("summary", { text: "Activity" }), log);
    activity.addEventListener("toggle", () => { if (activity.open) drawActivity(log, app.id).catch(error => fail(log, error)); });
    allowed.addEventListener("change", async () => {
      allowed.disabled = true;
      try { await call("mcp.access.setEnabled", { id: app.id, enabled: allowed.checked }); await draw(); }
      catch (error) { allowed.checked = !allowed.checked; status.textContent = errorText(error); }
      finally { allowed.disabled = false; }
    });
    const state = !app.enabled ? "Turned off" : app.live ? "Connected now" : `Last used ${relativeTime(app.lastSeen)}`;
    return el("li", { class: "mcp-app", "data-app": app.id },
      el("label", { class: "toggle grow" }, allowed, el("span", {}, el("strong", { text: app.name }), " ", el("span", { class: "muted", text: state }))),
      activity);
  }

  draw().catch(error => fail(status, error));
  onEvent(message => {
    if (message.event === "mcp.access.changed") draw().catch(() => {});
    if (message.event === "mcp.activity") {
      for (const open of root.querySelectorAll(`.mcp-app[data-app="${CSS.escape(message.data?.connection ?? "")}"] details[open] .mcp-activity`)) {
        drawActivity(open, message.data.connection).catch(() => {});
      }
    }
  });
  return root;
}

/** The last 30 days of one app's calls: time, tool, target and result. */
async function drawActivity(node, connection) {
  const entries = await call("mcp.access.activity", { connection });
  if (!entries.length) {
    node.replaceChildren(el("p", { class: "muted", text: "Nothing in the last 30 days." }));
    return;
  }
  node.replaceChildren(el("ul", { class: "list" }, entries.map(entry => {
    const undo = el("button", { class: "ghost", text: entry.undoneAt ? "Undone" : "Undo", disabled: !!entry.undoneAt,
      hidden: !entry.canUndo && !entry.undoneAt });
    undo.addEventListener("click", async () => {
      undo.disabled = true;
      try { await call("mcp.access.undo", { id: entry.id }); undo.textContent = "Undone"; }
      catch (error) { undo.disabled = false; undo.title = errorText(error); alert(errorText(error)); }
    });
    return el("li", { title: entry.detail ?? "" },
      el("span", { class: "muted", text: new Date(entry.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) }),
      el("span", { class: "grow" }, el("code", { text: entry.tool }), entry.target ? ` ${entry.target}` : ""),
      el("span", { class: "badge", text: RESULTS[entry.result] ?? entry.result }), undo);
  })));
}

/** Settings → Privacy & Security: every grant, across apps, with Revoke. */
export function appGrantSettings() {
  const root = el("div", { class: "mcp-grants" });
  async function draw() {
    const grants = await call("mcp.access.grants");
    root.replaceChildren(grants.length ? el("ul", { class: "list" }, grants.map(grant => el("li", {},
      el("span", { class: "grow" }, el("strong", { text: grant.app }), ` ${grant.label}`,
        grant.scope === "Everywhere" ? "" : ` · ${grant.scope}`),
      el("span", { class: "muted", text: DURATIONS[grant.duration] ?? grant.duration }),
      el("button", { class: "ghost", onclick: async () => {
        try { await call("mcp.access.revokeGrant", { id: grant.id }); await draw(); }
        catch (error) { alert(errorText(error)); }
      } }, "Revoke"))))
      : el("p", { class: "muted", text: "No app has access to your tabs, pages or notes." }));
  }
  draw().catch(error => fail(root, error));
  onEvent(message => { if (message.event === "mcp.access.changed") draw().catch(() => {}); });
  return root;
}

function fail(node, error) {
  node.replaceChildren(el("p", { class: "error", text: errorText(error) }));
}
