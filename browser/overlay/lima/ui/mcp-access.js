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
    await drawSetup();
  }

  /** "Add to Claude Desktop", "Add to Claude Code", "Add to Cursor" for
   * the apps on this Mac, and the configuration for any other app. */
  async function drawSetup() {
    const host = await bridge.browser("hostPath", {}).catch(() => "lima-host");
    const clients = await bridge.browser("mcpSetupDetect", {}).catch(() => []);
    const config = JSON.stringify({ mcpServers: { lima: { command: host, args: ["mcp"] } } }, null, 2);
    const list = el("ul", { class: "list mcp-setup" }, clients.flatMap(client => setupRow(client)));
    setup.replaceChildren(el("p", { class: "row-label", text: "Connect an app" }),
      clients.length ? list : el("p", { class: "muted", text: "Add Lima to your AI app's MCP settings with the configuration below." }),
      el("details", { class: "mcp-other" }, el("summary", { text: "Other apps" }),
        el("p", { class: "muted mcp-note", text: "Add this to the app's MCP settings." }),
        el("pre", { class: "mcp-code", text: config }),
        el("button", { class: "ghost", onclick: () => bridge.copy(config) }, "Copy Configuration")));
  }

  function setupRow(client) {
    const panel = el("li", { class: "mcp-client-panel", hidden: true });
    const done = el("span", { class: "muted", role: "status" });
    const add = el("button", { class: "ghost", "data-client": client.id }, `Add to ${client.name}`);
    const row = el("li", { class: "mcp-setup-client", "data-client": client.id },
      el("span", { class: "grow" }, el("strong", { text: client.name }), " ", done), add);
    const close = () => { panel.hidden = true; panel.replaceChildren(); add.hidden = false; };
    const undoButton = () => el("button", { class: "ghost", onclick: async event => {
      event.target.disabled = true;
      try {
        await bridge.browser("mcpSetupUndo", { id: client.id });
        done.textContent = "Change undone";
        event.target.remove();
        add.hidden = false;
      } catch (error) { event.target.disabled = false; done.textContent = errorText(error); }
    } }, "Undo");
    if (client.kind === "file" && client.added) {
      done.textContent = "Added";
      add.hidden = true;
      if (client.canUndo) row.append(undoButton());
    }
    add.addEventListener("click", async () => {
      add.hidden = true;
      panel.hidden = false;
      if (client.kind === "command") {
        panel.replaceChildren(el("p", { class: "muted mcp-note", text: "Run this in Terminal, then start a new Claude Code session." }),
          el("pre", { class: "mcp-code", text: client.command }),
          el("div", { class: "row" }, el("button", { class: "primary", onclick: () => { bridge.copy(client.command); done.textContent = "Command copied"; } }, "Copy Command"),
            el("button", { class: "ghost", onclick: close }, "Close")));
        return;
      }
      panel.replaceChildren(el("p", { class: "muted", text: "Checking…" }));
      try {
        const plan = await bridge.browser("mcpSetupPreview", { id: client.id });
        const where = plan.path.replace(/^\/Users\/[^/]+/, "~");
        const keeps = plan.others ? ` Your other ${plan.others === 1 ? "server stays" : `${plan.others} servers stay`} as they are.` : "";
        const action = plan.exists ? `Lima will ${plan.replacing ? "update its entry in" : "add this to"} ${where} and save a backup next to it first.` : `Lima will create ${where} with this.`;
        const confirm = el("button", { class: "primary" }, plan.replacing ? "Update" : "Add");
        confirm.addEventListener("click", async () => {
          confirm.disabled = true;
          try {
            const result = await bridge.browser("mcpSetupInstall", { id: client.id, expect: plan.after });
            close();
            add.hidden = true;
            done.textContent = result.unchanged ? "Already added" : `Added. Restart ${client.name} to connect.`;
            if (!result.unchanged) row.append(undoButton());
          } catch (error) { confirm.disabled = false; done.textContent = errorText(error); }
        });
        panel.replaceChildren(el("p", { class: "muted mcp-note", text: action + keeps }),
          el("pre", { class: "mcp-code", text: plan.added }),
          el("div", { class: "row" }, confirm, el("button", { class: "ghost", onclick: close }, "Cancel")));
      } catch (error) {
        panel.replaceChildren(el("p", { class: "error", text: errorText(error) }), el("button", { class: "ghost", onclick: close }, "Close"));
      }
    });
    return [row, panel];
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
