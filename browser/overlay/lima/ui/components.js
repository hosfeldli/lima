/* Prism components shared by every Lima surface. */
import { bridge, call, CATEGORY_HUES, el, errorText, icon, markdown, onEvent } from "./lib.js";
import { elapsed, layoutTask, stateGroup } from "./agent-graph.sys.mjs";
import { companion } from "./companion.js";

let manifest = null;
/** The capability manifest — the single source for tiles, palette and tools. */
export function capabilities() {
  manifest ??= call("capabilities.list").catch(() => []);
  return manifest;
}

export function aurora() {
  return el("div", { class: "aurora", "aria-hidden": "true" }, el("i"), el("i"), el("i"));
}

export function hueFor(category) {
  return CATEGORY_HUES[category] ?? 225;
}

export function tile(capability, onActivate) {
  return el("button", {
    class: "tile", "data-category": capability.category, title: capability.summary,
    onclick: () => onActivate(capability),
  }, el("span", { class: "chip" }, icon(capability.icon)), el("strong", { text: capability.title }), el("span", { text: capability.summary }));
}

export function empty(iconName, message, ...actions) {
  return el("div", { class: "empty" }, icon(iconName), el("p", { text: message }), actions.length ? el("div", { class: "row", style: { justifyContent: "center" } }, ...actions) : null);
}

export function skeleton(lines = 3) {
  return el("div", {}, Array.from({ length: lines }, (_, i) => el("div", { class: "skeleton", style: { width: `${90 - i * 15}%` } })));
}

let toastHost = null;
export function toast(message, tone = "ok", iconName = tone === "bad" ? "warning" : "check") {
  toastHost ??= document.body.appendChild(el("div", { class: "toasts", role: "status" }));
  const node = el("div", { class: `toast ${tone}` }, icon(iconName), el("span", { text: message }));
  toastHost.append(node);
  setTimeout(() => node.remove(), 3200);
}

/** Runs a capability through the single runtime entry point. `open` results
 * navigate (same tab or new tab); everything else is returned for display.
 * Each invocation has its own execution ID, so a repeated request returns
 * the stored result instead of running the command again. */
export async function runCapability(id, input = "", { inPlace = false, executionId = crypto.randomUUID() } = {}) {
  const result = await call("capabilities.run", { id, input, executionId });
  if (result?.type === "open") {
    if (inPlace) bridge.replaceURL(result.url);
    else bridge.openTab(result.url);
    return null;
  }
  return result;
}

/** Renders every capability result shape identically everywhere. */
export function resultView(result) {
  const root = el("div", { class: "result" });
  if (!result) return root;
  switch (result.type) {
    case "text":
      root.append(el("pre", { text: result.text }), el("div", { class: "row" },
        el("button", { class: "primary", onclick: () => { bridge.copy(result.text); toast("Copied"); } }, icon("copy"), "Copy")));
      break;
    case "list":
      root.append(result.items.length ? el("ul", { class: "list" }, result.items.map(item => el("li", {
        class: "clickable",
        onclick: () => { if (/^https?:/.test(item.value)) bridge.openTab(item.value); else { bridge.copy(item.value); toast(`Copied ${item.title}`); } },
      }, el("strong", { text: item.title, style: { minWidth: "48px" } }), el("span", { class: "grow muted", text: item.subtitle }),
        /^https?:/.test(item.value) ? icon("external") : icon("copy"))))
        : empty("search", "No results"));
      break;
    case "markdown":
      root.append(markdown(result.markdown));
      break;
    case "notice":
      root.append(el("div", { class: `notice ${result.tone ?? "ok"}` }, icon(result.tone === "bad" ? "warning" : "check"), result.message));
      break;
    case "image":
      root.append(el("img", { class: "capture", src: `data:image/png;base64,${result.png}`, alt: "Capture" }),
        el("div", { class: "row", style: { marginTop: "12px" } },
          el("button", { class: "primary", onclick: () => bridge.openTab("about:lima?view=studio") }, icon("studio"), "Open in Studio"),
          el("span", { class: "muted", text: `${result.width} × ${result.height}` })));
      break;
    case "devices": {
      const draw = items => root.replaceChildren(el("ul", { class: "list" }, items.map(d => el("li", {
        class: "clickable", "aria-selected": String(d.isDefault),
        onclick: async () => { draw(await call("audio.setOutput", { id: d.id })); toast(`Output: ${d.name}`); },
      }, el("span", { class: "dot", style: { color: d.isDefault ? "var(--ok)" : "var(--muted)" } }), el("span", { class: "grow", text: d.name }), el("span", { class: "badge", text: d.transport })))));
      draw(result.items);
      break;
    }
    default:
      root.append(el("pre", { text: JSON.stringify(result, null, 2) }));
  }
  return root;
}

// ── Command palette ──────────────────────────────────────────────────────
// ⌘K in any Lima tab: capabilities (the manifest), Lima content, and a
// Quick Ask row. Capabilities that need input take it inline.

let paletteOpen = false;

export function installPalette() {
  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (!paletteOpen) openPalette();
    }
  });
}

export async function openPalette(initial = "") {
  paletteOpen = true;
  const previousFocus = document.activeElement;
  const input = el("input", { type: "text", placeholder: "Search Lima or run a command…", "aria-label": "Command", value: initial, autocomplete: "off" });
  const results = el("div", { class: "palette-results", role: "listbox" });
  const timing = el("span");
  const palette = el("div", { class: "palette", role: "dialog", "aria-label": "Command palette" },
    el("div", { class: "palette-input" }, icon("search"), input, el("kbd", { text: "esc" })),
    results,
    el("div", { class: "palette-foot" }, el("span", {}, el("kbd", { text: "↑↓" }), " navigate"), el("span", {}, el("kbd", { text: "↵" }), " run"),
      el("span", {}, el("kbd", { text: "⇥" }), " add input"), el("span", { style: { flex: 1 } }), timing));
  const scrim = el("div", { class: "palette-scrim", onclick: e => { if (e.target === scrim) close(); } }, palette);
  document.body.append(scrim);
  input.focus();

  let items = [];
  let selected = 0;
  let pending = null; // capability awaiting input
  const all = await capabilities();

  function close() {
    scrim.remove();
    paletteOpen = false;
    previousFocus?.focus?.();
  }

  function row(item, index) {
    const node = el("div", {
      class: "palette-item", role: "option", "aria-selected": String(index === selected), style: { "--hue": item.hue },
      onmousemove: () => { if (selected !== index) { selected = index; paint(); } },
      onclick: () => activate(item),
    }, el("span", { class: "chip" }, icon(item.icon)), el("span", { class: "text" }, el("b", { text: item.title }), el("span", { text: item.subtitle })), el("kbd", { text: "↵" }));
    return node;
  }

  function paint() {
    results.replaceChildren();
    let group = null;
    items.forEach((item, index) => {
      if (item.group !== group) { group = item.group; results.append(el("div", { class: "group", text: group })); }
      results.append(row(item, index));
    });
    if (!items.length) results.append(empty("search", "Nothing found"));
    results.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }

  async function refresh() {
    const text = input.value.trim();
    if (pending) {
      items = [{ group: pending.title, title: text ? `Run with “${text}”` : `Run ${pending.title}`, subtitle: pending.input?.placeholder ?? "", icon: pending.icon, hue: hueFor(pending.category), capability: pending, input: text }];
      selected = 0;
      paint();
      return;
    }
    const started = performance.now();
    const lower = text.toLowerCase();
    const matches = all
      .filter(c => c.surfaces.palette && (!lower || c.title.toLowerCase().includes(lower) || c.keywords.some(k => k.includes(lower)) || c.id.includes(lower)))
      .sort((a, b) => (a.title.toLowerCase().startsWith(lower) ? -1 : 0) - (b.title.toLowerCase().startsWith(lower) ? -1 : 0) || a.rank - b.rank)
      .slice(0, text ? 8 : 12)
      .map(c => ({ group: "Commands", title: c.title, subtitle: c.summary, icon: c.icon, hue: hueFor(c.category), capability: c }));
    let content = [];
    if (text.length >= 2) {
      try {
        const response = await call("search.query", { query: text, limit: 10 });
        content = response.results
          .filter(r => !["tool", "web", "tab", "app"].includes(r.source) && r.action.type !== "agentAsk")
          .slice(0, 8)
          .map(r => ({ group: r.source === "ai" ? "Ask" : "Lima", title: r.title, subtitle: r.subtitle, icon: SOURCE_ICONS[r.source] ?? "search", hue: 268, action: r.action, key: r.key }));
      } catch {}
    }
    if (input.value.trim() !== text) return; // a newer keystroke won
    items = [...matches, ...content];
    selected = Math.min(selected, Math.max(0, items.length - 1));
    timing.textContent = `${Math.round(performance.now() - started)} ms`;
    paint();
  }

  async function activate(item, { withInput = false } = {}) {
    if (item.capability) {
      const capability = item.capability;
      if (!pending && capability.input && (capability.input.required || withInput)) {
        pending = capability;
        input.value = "";
        input.placeholder = capability.input.placeholder;
        refresh();
        return;
      }
      try {
        const result = await runCapability(capability.id, item.input ?? "");
        if (!result) { close(); return; }
        results.replaceChildren(el("div", { class: "group", text: capability.title }), el("div", { class: "palette-result" }, resultView(result)));
        pending = null;
      } catch (error) {
        results.replaceChildren(el("div", { class: "palette-result" }, el("div", { class: "notice bad" }, icon("warning"), errorText(error))));
      }
      return;
    }
    if (item.action) {
      call("search.select", { key: item.key, query: input.value.trim() }).catch(() => {});
      const url = urlForAction(item.action);
      if (url) bridge.openTab(url);
      close();
    }
  }

  input.addEventListener("input", () => { selected = 0; refresh(); });
  input.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); if (pending) { pending = null; input.value = ""; input.placeholder = "Search Lima or run a command…"; refresh(); } else close(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); selected = Math.min(items.length - 1, selected + 1); paint(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); selected = Math.max(0, selected - 1); paint(); }
    else if (event.key === "Enter" && items[selected]) { event.preventDefault(); activate(items[selected]); }
    else if (event.key === "Tab" && items[selected]?.capability?.input) { event.preventDefault(); activate(items[selected], { withInput: true }); }
  });
  refresh();
}

const SOURCE_ICONS = { note: "note", conversation: "chat", report: "context", terminal: "terminal", context: "activity", ai: "spark" };

export function urlForAction(action) {
  const p = action.payload ?? {};
  const q = encodeURIComponent;
  switch (action.type) {
    case "openNote": return `about:lima?note=${q(p.id)}`;
    case "openConversation": return `about:lima?chat=${q(p.id)}`;
    case "openReport": return `about:lima?view=context&report=${q(p.id)}`;
    case "openContext": return "about:lima?view=activity";
    case "quickAsk": return `about:lima?ask=${q(p.prompt)}`;
    case "runCapability": return `about:lima?run=${q(p.id)}`;
    default: return null;
  }
}

/** Live counter of capability runs from every surface, for headers. */
export function onCapabilityRun(fn) {
  return onEvent(message => { if (message.event === "capability.finished") fn(message.data); });
}

// MARK: Agent Collaboration Map

const MAP_LABELS = { working: "Working", waiting: "Waiting", attention: "Needs you", done: "Completed", failed: "Stopped" };
const ROLE_NAMES = { coordinator: "Workspace agent", research: "Research", implementation: "Implementation", testing: "Testing", review: "Review", browser: "Browser", general: "Agent" };

/* A task's agents as a graph (agent-graph.sys.mjs): who delegated to whom
 * and who waits on whom. A node opens its agent's chat; its buttons pause,
 * resume, retry or stop it through the Companion's orchestration (the map
 * only shows it). Filter by state; zoom for large teams. */
export function collaborationMap(record, { onChanged = () => {}, compact = false, autonomous = false } = {}) {
  let filter = "all";
  let zoom = 1;
  const expanded = new Set();
  const NS = "http://www.w3.org/2000/svg";
  const canvas = el("div", { class: "agent-map-canvas" });
  const filters = el("div", { class: "segmented agent-map-filters", role: "group", "aria-label": "Show agents" },
    [["all", "All"], ["working", "Working"], ["waiting", "Waiting"], ["attention", "Needs you"], ["done", "Done"]].map(([id, label]) =>
      el("button", { type: "button", "data-filter": id, onclick: () => { filter = id; draw(); } }, label)));
  const zoomOut = el("button", { type: "button", class: "ghost", "aria-label": "Zoom out", onclick: () => { zoom = Math.max(0.5, zoom / 1.2); draw(); } }, "−");
  const zoomIn = el("button", { type: "button", class: "ghost", "aria-label": "Zoom in", onclick: () => { zoom = Math.min(1.6, zoom * 1.2); draw(); } }, "+");
  const root = el("section", { class: `agent-map${compact ? " compact" : ""}`, "aria-label": "How the agents work together" },
    el("div", { class: "agent-map-bar" }, filters, el("span", { class: "spacer" }), zoomOut, zoomIn), canvas,
    el("p", { class: "muted agent-map-legend", text: "Arrows show delegation or dependencies." }));
  const control = async (method, id) => { try { await call(method, { id }); onChanged(); } catch (error) { toast(errorText(error), "bad"); } };
  function nodeView(node) {
    if (node.group) {
      const members = record.children.filter(child => node.group.members.includes(child.id));
      const counts = members.reduce((sum, member) => ({ ...sum, [stateGroup(member)]: (sum[stateGroup(member)] ?? 0) + 1 }), {});
      return el("button", { type: "button", class: "agent-node agent-group", onclick: () => { expanded.add(node.id); draw(); },
        title: members.map(member => member.title).join("\n") },
        el("strong", { text: `${members.length} ${(ROLE_NAMES[node.group.role] ?? "agent").toLowerCase()} agents` }),
        el("span", { class: "muted", text: Object.entries(counts).map(([group, count]) => `${count} ${MAP_LABELS[group].toLowerCase()}`).join(" · ") }),
        el("span", { class: "muted", text: "Show each" }));
    }
    const task = node.task;
    const group = stateGroup(task);
    const last = task.events?.at(-1)?.message ?? "";
    const avatar = companion("agent-avatar", task.workspaceID ?? task.id);
    const buttons = [];
    if (!task.providerAgent && !task.chatNode && ["running", "waiting", "queued"].includes(task.state)) buttons.push(el("button", { type: "button", class: "ghost", onclick: event => { event.stopPropagation(); control("task.pause", task.id); } }, "Pause"));
    if (!task.providerAgent && !task.chatNode && ["paused", "blocked", "failed"].includes(task.state)) buttons.push(el("button", { type: "button", class: "ghost", onclick: event => { event.stopPropagation(); control("task.resume", task.id); } }, task.state === "paused" ? "Resume" : "Retry"));
    if (!task.providerAgent && !task.chatNode && !["completed", "completed_with_warnings", "failed", "canceled"].includes(task.state)) buttons.push(el("button", { type: "button", class: "ghost", onclick: event => { event.stopPropagation(); control("task.cancel", task.id); } }, "Stop"));
    const summary = [task.objective, last && `Latest: ${last}`, task.attention && !task.attention.dismissed ? `${task.attention.reason} ${task.attention.remedy}` : ""].filter(Boolean).join("\n");
    return el("div", { class: `agent-node${node.coordinator ? " coordinator" : ""}`, "data-group": group, role: "group", "aria-label": `${task.agentName ?? task.title}: ${MAP_LABELS[group]}`, title: summary },
      el("button", { type: "button", class: "agent-node-main", disabled: !task.conversationID && !task.providerAgent,
        onclick: () => task.providerAgent ? bridge.openTab(`about:lima?view=agent&id=${encodeURIComponent(task.id)}`)
          : task.conversationID && bridge.openTab(`about:lima?chat=${encodeURIComponent(task.conversationID)}`) },
        avatar,
        el("span", { class: "agent-node-copy" },
          el("strong", { text: node.coordinator ? (task.agentName ?? "Workspace agent") : (task.agentName ?? ROLE_NAMES[task.role] ?? "Agent") },
            autonomous && !task.providerAgent ? el("span", { class: "agent-autonomous", title: node.coordinator ? "Autonomous" : "Inherited autonomy from its lead", text: " ⚡" }) : null),
          el("span", { class: "agent-node-task", text: task.providerLabel ?? task.title }),
          el("span", { class: "agent-node-meta" }, el("span", { class: "agent-state", text: task.observationLabel ?? MAP_LABELS[group] }), elapsed(task) ? ` · ${elapsed(task)}` : "",
            task.browserURL ? " · browser" : ""),
          last ? el("span", { class: "agent-node-last", text: last }) : null)),
      task.attention && !task.attention.dismissed && task.attention.needsUser
        ? el("button", { type: "button", class: "primary agent-node-respond", onclick: () => task.conversationID && bridge.openTab(`about:lima?chat=${encodeURIComponent(task.conversationID)}`) }, "Respond") : null,
      buttons.length ? el("div", { class: "agent-node-controls" }, buttons) : null,
      task.report?.summary && group === "done" ? el("details", { class: "agent-node-output" }, el("summary", {}, "Output"), el("p", { text: task.report.summary })) : null);
  }
  function draw() {
    for (const button of filters.children) button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
    const layout = layoutTask(record, { filter, collapseOver: expanded.size ? Infinity : compact ? 5 : 8 });
    const width = compact ? 200 : 240, height = compact ? 104 : 120, gapX = compact ? 40 : 56, gapY = 16;
    const total = { w: layout.columns * (width + gapX) - gapX, h: layout.rows * (height + gapY) - gapY };
    const place = node => ({ x: node.column * (width + gapX), y: node.row * (height + gapY) });
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "agent-map-edges");
    svg.setAttribute("width", String(total.w));
    svg.setAttribute("height", String(total.h));
    const marker = document.createElementNS(NS, "marker");
    for (const [key, value] of Object.entries({ id: "agent-arrow", viewBox: "0 0 8 8", refX: "7", refY: "4", markerWidth: "7", markerHeight: "7", orient: "auto" })) marker.setAttribute(key, value);
    const tip = document.createElementNS(NS, "path");
    tip.setAttribute("d", "M0,0 L8,4 L0,8 z");
    marker.append(tip);
    const defs = document.createElementNS(NS, "defs");
    defs.append(marker);
    svg.append(defs);
    const byId = new Map(layout.nodes.map(node => [node.id, node]));
    for (const edge of layout.edges) {
      const a = place(byId.get(edge.from)), b = place(byId.get(edge.to));
      const path = document.createElementNS(NS, "path");
      const [x1, y1, x2, y2] = [a.x + width, a.y + height / 2, b.x, b.y + height / 2];
      path.setAttribute("d", `M${x1},${y1} C${x1 + gapX / 2},${y1} ${x2 - gapX / 2},${y2} ${x2 - 2},${y2}`);
      path.setAttribute("class", `agent-edge ${edge.kind}`);
      path.setAttribute("marker-end", "url(#agent-arrow)");
      svg.append(path);
    }
    const stage = el("div", { class: "agent-map-stage", style: { width: `${total.w}px`, height: `${total.h}px`, transform: `scale(${zoom})` } }, svg,
      layout.nodes.map(node => { const at = place(node); const view = nodeView(node); view.style.left = `${at.x}px`; view.style.top = `${at.y}px`; view.style.width = `${width}px`; view.style.height = `${height}px`; return view; }));
    canvas.style.height = `${total.h * zoom + 8}px`;
    canvas.replaceChildren(stage);
  }
  root.limaUpdate = next => { record = next; draw(); };
  draw();
  return root;
}


/** The one confirmation for Autonomous mode (a chat, a Companion request or
 * a scheduled task). Resolves true only when the user ticks the box and
 * enables it. */
export function confirmAutonomy({ subject = "this chat", scope = "Applies only to this chat." } = {}) {
  return new Promise(resolve => {
    const opener = document.activeElement;
    const understood = el("input", { type: "checkbox" });
    const enable = el("button", { type: "button", class: "primary", disabled: true }, "Enable Autonomous mode");
    understood.addEventListener("change", () => { enable.disabled = !understood.checked; });
    const finish = value => { sheet.remove(); if (opener?.isConnected) opener.focus(); resolve(value); };
    const sheet = el("div", { class: "autonomy-sheet", role: "dialog", "aria-modal": "true", "aria-label": "Enable Autonomous mode" },
      el("div", { class: "autonomy-dialog" },
        el("h2", { text: "Enable Autonomous mode?" }),
        el("p", { text: `${subject[0].toUpperCase()}${subject.slice(1)} will work independently to complete the request without asking for routine approval.` }),
        el("ul", { class: "autonomy-grants" }, ["Browse websites and use available tools", "Read and modify authorized files and resources",
          "Execute commands and complete workflows", "Submit forms and perform authorized external actions", "Create and coordinate helper agents"].map(text => el("li", { text }))),
        el("p", { class: "autonomy-limits" }, el("strong", { text: "Lima’s restrictions remain active. " }), "Lima tools hand payments back to you. Provider tools follow their own permissions and the workspace sandbox."),
        el("label", { class: "autonomy-ack" }, understood, el("span", { text: "I understand that it can make changes without asking me first." })),
        el("div", { class: "row" }, el("button", { type: "button", class: "ghost", onclick: () => finish(false) }, "Cancel"), el("span", { class: "spacer" }), enable),
        el("p", { class: "muted", text: `${scope} You can stop it or return to Standard at any time.` })));
    enable.addEventListener("click", () => finish(true));
    sheet.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); finish(false); }
      // Keep focus inside the dialog.
      if (event.key === "Tab") {
        const items = [...sheet.querySelectorAll("button:not([disabled]), input")];
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    });
    sheet.addEventListener("click", event => { if (event.target === sheet) finish(false); });
    document.body.append(sheet);
    understood.focus();
  });
}
