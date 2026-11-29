import { bar, bridge, call, el, errorText, icon, onEvent, relativeTime, setPage } from "./lib.js";
import { collaborationMap } from "./components.js";

const STATUS = {
  discovered: "Discovered", queued: "Queued", working: "Working", waiting: "Waiting for dependency",
  attention: "Needs attention", paused: "Paused", completed: "Completed", failed: "Failed",
  cancelled: "Cancelled", disconnected: "Disconnected",
};
const PROVIDER = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const GRAPH_STATUS = { working: "running", attention: "blocked", cancelled: "canceled" };
const agentURL = id => `about:lima?view=agent&id=${encodeURIComponent(id)}`;
const chatURL = id => `about:lima?chat=${encodeURIComponent(id)}`;
const openAgentRow = row => bridge.openTab(row.origin === "provider" ? agentURL(row.id) : chatURL(row.id));
const statusText = row => STATUS[row.status] ?? row.status;
const agentLabel = row => `${PROVIDER[row.provider] ?? row.provider} · ${statusText(row)}`;

export function providerGraphRecord(record, agents) {
  if (!agents.length) return record;
  const chatNodes = new Map([record.task, ...record.children].filter(node => node.conversationID).map(node => [node.conversationID, node.id]));
  const agentIDs = new Set(agents.map(agent => agent.id));
  const children = agents.map(agent => ({
    id: agent.id, providerAgent: true, providerLabel: PROVIDER[agent.provider] ?? agent.provider,
    parentID: agentIDs.has(agent.parentAgentID) ? agent.parentAgentID : chatNodes.get(agent.rootChatID) ?? record.task.id,
    title: agent.name, agentName: agent.name, role: "general", state: GRAPH_STATUS[agent.status] ?? agent.status,
    observationLabel: statusText(agent), dependsOn: [],
  }));
  return { ...record, children: [...record.children, ...children] };
}

export function providerAgentListRow(row) {
  return el("li", {},
    el("button", { class: "ghost grow", type: "button", onclick: () => openAgentRow(row), text: row.name }),
    el("span", { class: "badge", text: agentLabel(row) }));
}

export function trackedAgentProgress(rows, chat) {
  if (!rows.length) return null;
  const users = rows.filter(row => !TERMINAL.has(row.status));
  const done = rows.filter(row => TERMINAL.has(row.status));
  const section = el("details", { class: "tracked-agent-progress" });
  const makeList = agents => el("ul", { class: "list" }, agents.map(providerAgentListRow));
  section.append(el("summary", { text: `Provider subagents · ${rows.length}` }));
  if (users.length) section.append(makeList(users));
  if (done.length) section.append(el("details", {}, el("summary", { text: `Finished · ${done.length}` }), makeList(done)));
  if (chat) section.append(collaborationMap(providerGraphRecord({
    task: { id: chat.id, conversationID: chat.id, title: chat.title, agentName: chat.title, chatNode: true,
      state: chat.messages?.some(message => message.status === "streaming") ? "running" : "completed" },
    children: [],
  }, rows)));
  return section;
}

export function agentCenter() {
  let rows = [];
  let epoch = 0;
  const list = el("div", { class: "tracked-agent-list" });
  const count = el("p", { class: "muted", role: "status" });
  const controls = new Map();
  const filter = (key, label, options) => {
    const field = el("select", { "aria-label": label, onchange: draw });
    controls.set(key, { field, label });
    fill(key, options);
    return field;
  };
  function fill(key, options) {
    const { field, label } = controls.get(key);
    const saved = field.value;
    field.replaceChildren(el("option", { value: "", text: label }), ...options.map(([value, text]) => el("option", { value, text })));
    if (options.some(([value]) => value === saved)) field.value = saved;
  }
  const workspace = filter("workspaceID", "All workspaces", []);
  const chat = filter("rootChatID", "All chats", []);
  const panel = el("section", { class: "tracked-agent-center", hidden: true, "aria-label": "Agent Center" },
    el("h2", { text: "Agent Center" }),
    el("div", { class: "tracked-agent-filters" },
      filter("provider", "All providers", Object.entries(PROVIDER)),
      filter("origin", "All origins", [["lima", "Lima"], ["provider", "Provider"]]),
      filter("status", "All statuses", Object.entries(STATUS)), workspace, chat,
      filter("executionMode", "All execution modes", [["standard", "Standard"], ["autonomous", "Autonomous chat"]]),
      filter("tracking", "All tracking levels", [["full", "Full"], ["partial", "Partial"], ["unknown", "Unknown"]])),
    count, list);
  function draw() {
    const visible = rows.filter(row => [...controls].every(([key, { field }]) => !field.value || field.value === row[key]));
    const active = visible.filter(row => ["working", "attention", "queued", "waiting", "paused"].includes(row.status)).length;
    count.textContent = `${visible.length} agent${visible.length === 1 ? "" : "s"} · ${active} active`;
    list.replaceChildren(...visible.map(row => el("button", { class: "companion-entry", type: "button", onclick: () => openAgentRow(row) },
      icon(row.origin === "provider" ? "agents" : "chat"),
      el("span", { class: "companion-entry-main grow" }, el("strong", { text: row.name }),
        el("span", { class: "muted", text: [row.workspaceName, row.origin === "provider" ? row.chatTitle : null, agentLabel(row)].filter(Boolean).join(" · ") })),
      icon("chevron"))));
  }
  async function refresh() {
    const version = ++epoch;
    try {
      const result = await call("agents.list");
      if (version !== epoch || panel.hidden) return;
      rows = result;
      fill("workspaceID", [...new Map(rows.filter(row => row.workspaceName).map(row => [row.workspaceID, row.workspaceName]))]);
      fill("rootChatID", [...new Map(rows.map(row => [row.rootChatID, row.chatTitle]))]);
      draw();
    } catch (error) {
      if (version === epoch) count.textContent = errorText(error);
    }
  }
  let timer = 0;
  const off = onEvent(message => {
    if (panel.hidden || !["agents.updated", "chat.updated", "task.updated", "workspace.updated"].includes(message.event)) return;
    clearTimeout(timer);
    timer = setTimeout(refresh, 200);
  });
  window.addEventListener("pagehide", () => { off(); clearTimeout(timer); }, { once: true });
  return { panel, refresh };
}

export async function renderTrackedAgent(app, id) {
  setPage("Agent", "agents");
  const body = el("section", { class: "tracked-agent-detail" });
  app.replaceChildren(bar("Agent details"), el("div", { class: "page narrow" }, body));
  let selected = "overview";
  let revision = 0;
  let record;
  let processRevision = 0;
  function draw() {
    const { agent, chatTitle, canStopParent, capabilities } = record;
    const request = async (method, button) => {
      button.disabled = true;
      try { await call(method, { id: agent.id }); await refresh(); }
      catch (error) { body.prepend(el("p", { class: "error", text: errorText(error) })); }
      finally { button.disabled = false; }
    };
    const nav = el("div", { class: "segmented", role: "group", "aria-label": "Agent details" },
      [["overview", "Overview"], ["messages", "Messages"], ["activity", "Activity"], ["files", "Files"]].map(([key, label]) =>
        el("button", { type: "button", "aria-pressed": String(key === selected), onclick: () => {
          selected = key; draw(); body.querySelector(`[data-agent-section="${key}"]`)?.focus();
        }, "data-agent-section": key, text: label })));
    const messages = agent.activity.filter(event => event.kind === "message");
    const operations = agent.activity.filter(event => event.kind !== "message");
    const files = [...new Set(agent.activity.filter(event => event.kind === "file").flatMap(event => event.resources))];
    const content = {
      overview: () => el("div", { class: "tracked-agent-overview" },
        agent.objective ? el("p", {}, el("strong", { text: "Assigned objective" }), el("span", { text: agent.objective })) : null,
        el("p", { class: "muted", text: `Last activity ${relativeTime(agent.lastActivityAt)} · ${operations.length} recorded actions · ${files.length} files changed` }),
        el("p", { class: "muted", text: "Partial tracking. Lima shows the events this provider exposes." })),
      messages: () => messages.length ? el("ol", { class: "tracked-agent-events" }, messages.map(event => el("li", { text: event.detail })))
        : el("p", { class: "muted", text: "Conversation unavailable from provider" }),
      activity: () => operations.length ? el("ol", { class: "tracked-agent-events" }, operations.slice().reverse().map(event =>
        el("li", {}, el("time", { text: new Date(event.timestamp).toLocaleTimeString() }), " ", el("strong", { text: event.title }),
          event.detail ? ` · ${event.detail}` : ""))) : el("p", { class: "muted", text: "No attributable tool activity reported." }),
      files: () => files.length ? el("ul", { class: "tracked-agent-events" }, files.map(file => el("li", { text: file })))
        : el("p", { class: "muted", text: "No confirmed file changes reported." }),
    };
    const processes = el("details", { class: "tracked-agent-processes" });
    const processList = el("div");
    const showProcesses = async () => {
      if (!processes.open) return;
      const version = ++processRevision;
      processList.replaceChildren(el("p", { class: "muted", text: "Checking parent execution…" }));
      try {
        const rows = await call("agents.processes", { chatID: agent.rootChatID });
        if (!processes.isConnected || version !== processRevision) return;
        processList.replaceChildren(...(rows.length ? [el("ul", { class: "tracked-agent-events" }, rows.map(row =>
          el("li", { text: `${row.name} · ${row.type} · ${Math.round(row.memoryBytes / 1048576)} MB` })))]
          : [el("p", { class: "muted", text: "No supervised processes are running for this chat." })]));
      } catch (error) {
        if (processes.isConnected) processList.replaceChildren(el("p", { class: "error", text: errorText(error) }));
      }
    };
    processes.append(el("summary", { text: "Parent execution processes" }), processList);
    processes.open = body.querySelector(".tracked-agent-processes")?.open ?? false;
    processes.addEventListener("toggle", showProcesses);
    body.replaceChildren(
      el("div", { class: "row" }, el("div", { class: "grow" }, el("h1", { text: agent.name }), el("p", { class: "muted", text: agentLabel(agent) })),
        el("button", { type: "button", class: "ghost", text: "Parent chat", title: chatTitle, onclick: () => bridge.openTab(chatURL(agent.rootChatID)) }),
        ["codex", "opencode"].includes(agent.provider) ? el("button", { type: "button", class: "ghost", text: "Refresh",
          onclick: event => request("agents.refresh", event.currentTarget) }) : null,
        capabilities?.cancel ? el("button", { type: "button", class: "ghost", text: "Stop agent", onclick: event => {
          if (confirm(`Stop “${agent.name}”?`)) request("agents.stopChild", event.currentTarget);
        } }) : canStopParent ? el("button", { type: "button", class: "ghost", text: "Stop parent run", onclick: event => {
          if (confirm(`Stop the active run in “${chatTitle}”?`)) request("agents.stopParent", event.currentTarget);
        } }) : null),
      nav, content[selected](), selected === "overview" ? processes : null);
  }
  async function refresh() {
    const version = ++revision;
    try {
      const result = await call("agents.detail", { id });
      if (version === revision) { record = result; draw(); }
    } catch (error) {
      if (version === revision) body.replaceChildren(el("p", { class: "error", text: errorText(error) }));
    }
  }
  const off = onEvent(message => {
    if (["agents.updated", "chat.updated"].includes(message.event) &&
        (message.data?.chatID ?? message.data?.id) === record?.agent.rootChatID) refresh();
  });
  window.addEventListener("pagehide", off, { once: true });
  await refresh();
}
