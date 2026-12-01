/* Provider-native subagents (Claude Code, Codex, OpenCode) under the chat
 * that started them. Each one at work always has its own row, with a status
 * dot and its parents above it; finished and disconnected ones are folded
 * into History. Origin is secondary metadata (the row's tooltip and detail page). */
const docNS = "http://www.w3.org/1999/xhtml";
const providerNames = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
const statusNames = {
  discovered: "Idle", queued: "Queued", working: "Working", waiting: "Waiting for dependency",
  attention: "Needs approval", paused: "Paused", completed: "Completed", failed: "Failed",
  cancelled: "Cancelled", disconnected: "Disconnected",
};
/** Disconnected ones are history too: they may never report again. */
const finished = new Set(["completed", "failed", "cancelled", "disconnected"]);
const panels = new WeakMap();

export const isActiveAgent = agent => !finished.has(agent.status);
export const agentStatusName = status => statusNames[status] ?? status;
export const agentProviderName = provider => providerNames[provider] ?? provider;

/** "5 agents · 3 working · 1 needs approval" for a chat's agents. */
export function providerAgentSummary(agents) {
  const count = status => agents.filter(agent => agent.status === status).length;
  const working = count("working");
  const approval = count("attention");
  const waiting = count("waiting");
  return [`${agents.length} agent${agents.length === 1 ? "" : "s"}`,
    working ? `${working} working` : "",
    approval ? `${approval} need${approval === 1 ? "s" : ""} approval` : "",
    waiting ? `${waiting} waiting` : ""].filter(Boolean).join(" · ");
}

export function paintProviderAgents(win, folder, chatTab, agents) {
  if (!chatTab) return;
  let state = panels.get(chatTab);
  if (!agents?.length) {
    state?.panel.remove();
    panels.delete(chatTab);
    countFolder(folder);
    return;
  }
  const make = (tag, text) => {
    const node = win.document.createElementNS(docNS, tag);
    if (text) node.textContent = text;
    return node;
  };
  if (!state) {
    const panel = make("div");
    panel.setAttribute("role", "group");
    panel.className = "lima-provider-subagents";
    for (const type of ["mousedown", "mouseup", "click"]) panel.addEventListener(type, event => event.stopPropagation());
    const list = make("ul");
    panel.append(list);
    state = { panel, list, signature: "" };
    panels.set(chatTab, state);
  }
  if (chatTab.nextElementSibling !== state.panel) chatTab.after(state.panel);
  state.panel.dataset.chatId = /chat=([^&]+)/.exec(chatTab.getAttribute("lima-url") ?? "")?.[1] ?? "";
  const signature = JSON.stringify(agents.map(row => [row.id, row.parentAgentID, row.name, row.status]));
  if (signature === state.signature) return;
  state.signature = signature;
  state.panel.dataset.count = String(agents.length);
  countFolder(folder);
  const active = agents.filter(isActiveAgent);
  state.panel.toggleAttribute("data-active", active.length > 0);
  const text = providerAgentSummary(agents);
  state.panel.setAttribute("aria-label", text);
  const completedDisclosure = new Set([...state.list.querySelectorAll("details[open]")].map(node => node.dataset.agentParent));
  const byParent = new Map();
  for (const agent of agents) {
    if (!byParent.has(agent.parentAgentID)) byParent.set(agent.parentAgentID, []);
    byParent.get(agent.parentAgentID).push(agent);
  }
  const ids = new Set(agents.map(agent => agent.id));
  const activeBranches = new Set();
  const byID = new Map(agents.map(agent => [agent.id, agent]));
  for (const agent of active) {
    let current = agent;
    while (current && !activeBranches.has(current.id)) {
      activeBranches.add(current.id);
      current = byID.get(current.parentAgentID);
    }
  }
  const visited = new Set();
  const build = (items, parent) => {
    const list = make("ul");
    const doneList = make("ul");
    for (const agent of items) {
      if (visited.has(agent.id)) continue;
      visited.add(agent.id);
      const row = make("li");
      const button = make("button");
      button.type = "button";
      button.dataset.status = agent.status;
      const dot = make("i");
      dot.className = "lima-agent-dot";
      dot.setAttribute("aria-hidden", "true");
      const status = statusNames[agent.status] ?? agent.status;
      button.append(dot, make("strong", agent.name), make("span", status));
      button.title = `${agent.name} · ${status} · ${providerNames[agent.provider] ?? agent.provider}`;
      button.setAttribute("aria-label", button.title);
      button.addEventListener("click", event => {
        event.stopPropagation();
        win.switchToTabHavingURI(`about:lima?view=agent&id=${encodeURIComponent(agent.id)}`, true);
      });
      row.append(button);
      const children = byParent.get(agent.id);
      if (children?.length) row.append(build(children, agent.id));
      (activeBranches.has(agent.id) ? list : doneList).append(row);
    }
    if (doneList.childElementCount) {
      const wrapper = make("li");
      const details = make("details");
      details.className = "lima-agent-history";
      details.dataset.agentParent = parent;
      details.open = completedDisclosure.has(parent);
      details.append(make("summary", `History · ${doneList.childElementCount}`), doneList);
      wrapper.append(details);
      list.append(wrapper);
    }
    return list;
  };
  const root = agents.filter(agent => !ids.has(agent.parentAgentID));
  const items = build(root, "root");
  const unresolved = agents.filter(agent => !visited.has(agent.id));
  if (unresolved.length) items.append(...build(unresolved, "unresolved").children);
  state.list.replaceChildren(...items.children);
}

function countFolder(folder) {
  if (!folder) return;
  let total = 0;
  for (const panel of folder.querySelectorAll(":scope .lima-provider-subagents")) total += Number(panel.dataset.count) || 0;
  if (total) folder.setAttribute("lima-provider-agent-count", String(total));
  else folder.removeAttribute("lima-provider-agent-count");
}
