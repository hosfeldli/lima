import { bridge, call, el, errorText, onEvent, relativeTime } from "./lib.js";
/* Apps that connect to Lima (Lima as an MCP server): the one place for
 * connected apps. The switch that lets apps in; every AI app found on this
 * Mac with Connect (one sign-off, then Lima adds itself to the app's MCP
 * settings) and Disconnect; each app's on/off switch and 30-day activity with
 * Undo; and, in Privacy & Security, everything apps were allowed. */

const RESULTS = { done: "Done", denied: "Not allowed", failed: "Failed" };
const DURATIONS = { session: "Until it disconnects", always: "Until you turn it off" };
const home = path => String(path ?? "").replace(/^\/Users\/[^/]+/, "~");

/** Settings → Integrations: "Apps that connect to Lima". */
export function appAccessSettings() {
  const root = el("div", { class: "mcp-access" });
  const status = el("p", { class: "muted", role: "status" });
  const apps = el("ul", { class: "list mcp-apps" });
  const extra = el("div");
  const access = el("input", { type: "checkbox", "aria-label": "Let apps connect to Lima" });
  let summary = null;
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
    el("p", { class: "muted", text: "AI apps such as Claude, Codex and OpenCode can use your tabs, pages and notes and build canvases over MCP. You sign off once per app; after that it works without asking, even while Lima is in the background. Apps never see passwords, cookies or private windows." }),
    status, apps, extra);

  async function draw() {
    const enabled = await call("mcp.external");
    access.checked = enabled;
    apps.replaceChildren();
    extra.replaceChildren();
    if (!enabled) return;
    summary ??= await call("mcp.access.signOffText").catch(() => ({ can: [], never: [] }));
    const [connections, detected, host] = await Promise.all([call("mcp.access.connections"),
      bridge.browser("mcpSetupDetect", {}).catch(() => []), bridge.browser("hostPath", {}).catch(() => "lima-host")]);
    const known = new Set(detected.map(app => app.id));
    for (const app of detected) apps.append(...appRow(app, connections.find(item => item.id === app.id)));
    for (const connection of connections.filter(item => !known.has(item.id))) apps.append(...appRow(null, connection));
    if (!apps.children.length) apps.append(el("li", { class: "muted", text: "No AI app found on this Mac yet. Use the configuration below in any app that supports MCP." }));
    const config = JSON.stringify({ mcpServers: { lima: { command: host, args: ["mcp"] } } }, null, 2);
    extra.append(el("details", { class: "mcp-other" }, el("summary", { text: "Other apps" }),
      el("p", { class: "muted mcp-note", text: "Add this to the app's MCP settings. Lima asks you to sign off the first time it connects." }),
      el("pre", { class: "mcp-code", text: config }),
      el("button", { class: "ghost", onclick: () => bridge.copy(config) }, "Copy Configuration")));
    const outbound = await call("mcp.connection.list").catch(() => []);
    if (outbound.length) extra.append(olderConnections(outbound));
  }

  /** What the app can and can never do: the sign-off, in words. */
  function signOffText(name) {
    return el("div", { class: "mcp-signoff" },
      el("p", {}, el("strong", { text: `${name} will be able to:` })),
      el("ul", { class: "mcp-can" }, (summary?.can ?? []).map(text => el("li", { text }))),
      el("p", {}, el("strong", { text: "It can never:" })),
      el("ul", { class: "mcp-never" }, (summary?.never ?? []).map(text => el("li", { text }))),
      el("p", { class: "muted mcp-note", text: "It won't ask again. Closing many tabs at once still shows you a preview, every action is listed under Activity with Undo, and you can turn it off here at any time." }));
  }

  /** One app: found on this Mac (`found`), connected to Lima (`connection`), or both. */
  function appRow(found, connection) {
    const id = found?.id ?? connection.id;
    const name = found?.name ?? connection.name;
    const note = el("span", { class: "muted", role: "status" });
    const panel = el("li", { class: "mcp-client-panel", hidden: true });
    const actions = el("span", { class: "row mcp-app-actions" });
    const row = el("li", { class: "mcp-app", "data-app": id });
    const close = () => { panel.hidden = true; panel.replaceChildren(); };
    const signedOff = !!connection?.signedOff && connection.enabled;
    let state;
    if (connection && !connection.enabled) state = "Turned off";
    else if (found?.connected && signedOff) state = connection.live ? "Connected now" : connection.lastSeen > connection.signedOff ? `Connected · last used ${relativeTime(connection.lastSeen)}` : "Connected";
    else if (connection?.sessionOnly) state = "Connected now · this session only";
    else if (found?.connected) state = "Added, waiting for your OK";
    else if (connection && signedOff) state = connection.live ? "Connected now" : `Last used ${relativeTime(connection.lastSeen)}`;
    else if (connection) state = "Asked to connect";
    else state = "Not connected";
    // Who signed the program Lima allowed; unsigned callers are asked each session.
    if (signedOff && connection.signer) state += ` · signed by ${connection.signer}`;

    if (connection) {
      const allowed = el("input", { type: "checkbox", checked: connection.enabled, "aria-label": `Allow ${name}` });
      allowed.addEventListener("change", async () => {
        allowed.disabled = true;
        try { await call("mcp.access.setEnabled", { id, enabled: allowed.checked }); await draw(); }
        catch (error) { allowed.checked = !allowed.checked; status.textContent = errorText(error); }
        finally { allowed.disabled = false; }
      });
      row.append(el("label", { class: "toggle grow" }, allowed, el("span", {}, el("strong", { text: name }), " ", el("span", { class: "muted", text: state }), " ", note)));
    } else {
      row.append(el("span", { class: "grow" }, el("strong", { text: name }), " ", el("span", { class: "muted", text: state }), " ", note));
    }
    row.append(actions);

    if (found && !found.connected) actions.append(el("button", { class: "primary", "data-client": id, onclick: () => connect() }, "Connect…"));
    if (found?.connected) actions.append(el("button", { class: "ghost", "data-client": id, onclick: event => disconnect(event.target) }, "Disconnect"));
    if (connection && connection.enabled && !signedOff && !connection.sessionOnly && (!found || found.connected)) {
      actions.append(el("button", { class: "primary", onclick: () => allow() }, "Allow…"));
    }
    if (connection) {
      const log = el("div", { class: "mcp-activity" });
      const activity = el("details", {}, el("summary", { text: "Activity" }), log);
      activity.addEventListener("toggle", () => { if (activity.open) drawActivity(log, id).catch(error => fail(log, error)); });
      row.append(activity);
    }

    /** Sign-off for an app that asked to connect on its own. */
    function allow() {
      panel.hidden = false;
      const confirm = el("button", { class: "primary" }, `Allow ${name}`);
      confirm.addEventListener("click", async () => {
        confirm.disabled = true;
        try { await call("mcp.access.signOff", { id, name }); await draw(); }
        catch (error) { confirm.disabled = false; note.textContent = errorText(error); }
      });
      panel.replaceChildren(signOffText(name), el("div", { class: "row" }, confirm, el("button", { class: "ghost", onclick: close }, "Cancel")));
    }

    /** The sign-off and exactly what Lima will add, then one Connect. */
    async function connect() {
      panel.hidden = false;
      panel.replaceChildren(el("p", { class: "muted", text: "Checking…" }));
      try {
        const plan = await bridge.browser("mcpSetupPreview", { id });
        const where = home(plan.path);
        if (plan.manual) {
          const copy = el("button", { class: "primary" }, "Allow and Copy");
          copy.addEventListener("click", async () => {
            copy.disabled = true;
            try { await call("mcp.access.signOff", { id, name }); bridge.copy(plan.added); note.textContent = `Copied. Add it to ${where}, then: ${plan.restart.toLowerCase()}.`; close(); }
            catch (error) { copy.disabled = false; note.textContent = errorText(error); }
          });
          panel.replaceChildren(signOffText(name), el("p", { class: "muted mcp-note", text: plan.reason }),
            el("pre", { class: "mcp-code", text: plan.added }), el("div", { class: "row" }, copy, el("button", { class: "ghost", onclick: close }, "Cancel")));
          return;
        }
        const keeps = plan.others ? ` Your other ${plan.others === 1 ? "server stays" : `${plan.others} servers stay`} as they are.` : "";
        const action = plan.exists ? `Lima will ${plan.replacing ? "update its entry in" : "add this to"} ${where} and save a backup next to it first.${keeps}`
          : `Lima will create ${where} with this.`;
        const confirm = el("button", { class: "primary" }, "Connect");
        confirm.addEventListener("click", async () => {
          confirm.disabled = true;
          try {
            await call("mcp.access.signOff", { id, name });
            const result = await bridge.browser("mcpSetupInstall", { id, expect: plan.after });
            await draw();
            const after = apps.querySelector(`.mcp-app[data-app="${CSS.escape(id)}"]`);
            after?.after(el("li", { class: "mcp-client-panel mcp-added" },
              el("p", { class: "muted mcp-note", text: `Added to ${where}${result.backup ? ` (backup: ${fileName(result.backup)})` : ""}. ${plan.restart} to start using Lima.` }),
              el("pre", { class: "mcp-code", text: plan.added })));
          } catch (error) { confirm.disabled = false; note.textContent = errorText(error); }
        });
        panel.replaceChildren(signOffText(name), el("p", { class: "muted mcp-note", text: action }),
          el("pre", { class: "mcp-code", text: plan.added }),
          el("div", { class: "row" }, confirm, el("button", { class: "ghost", onclick: close }, "Cancel")));
      } catch (error) {
        panel.replaceChildren(el("p", { class: "error", text: errorText(error) }), el("button", { class: "ghost", onclick: close }, "Close"));
      }
    }

    async function disconnect(button) {
      button.disabled = true;
      try {
        const result = await bridge.browser("mcpSetupRemove", { id });
        if (connection?.enabled) await call("mcp.access.setEnabled", { id, enabled: false });
        await draw();
        status.textContent = result.removed ? `${name} disconnected. Lima took its entry out of ${home(result.path)} and kept a backup next to it.` : `${name} disconnected.`;
      } catch (error) { button.disabled = false; note.textContent = errorText(error); }
    }
    return [row, panel];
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

const fileName = path => String(path).split("/").pop();

/** Connections Lima 5 and 6.0 made to other MCP servers. Lima no longer adds
 * them; existing ones keep working in ⌘K and Automations until removed. */
function olderConnections(connections) {
  const list = el("ul", { class: "list" });
  const node = el("details", { class: "mcp-older" }, el("summary", { text: "Older connections to other MCP servers" }),
    el("p", { class: "muted mcp-note", text: "Lima no longer adds connections to other MCP servers. These keep working in ⌘K and Automations until you remove them." }),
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
