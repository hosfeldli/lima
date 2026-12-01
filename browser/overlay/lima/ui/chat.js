import { chatMarkers, duration, editedFiles, summarizeSteps } from "./chat-activity.sys.mjs";
import { withMention } from "./project-files.sys.mjs";
import { providerAgentListRow, providerGraphRecord, trackedAgentProgress } from "./agent-tracking.js";
import { SPRING } from "./motion.sys.mjs";
/* AI chat tab: one conversation per URL (about:lima?chat=<id>). For a
 * workspace or helper agent it is the agent's chat; a live line says where
 * the agent is working (the sidebar shows the same with the prism). */
import { imageCache, activityStatus, agentSetupAction, outsideChanges, replyAuthor, bridge, call, el, errorText, filesPrivacyButton, icon, markdown, onEvent, prefs, setPage, popButton, markTextLive } from "./lib.js";
import { failureActivity, isFolderPermissionError, replyActivity, stepParts, toolActivity } from "./tool-activity.sys.mjs";

import { agentControls, attachmentTray, composerMenu, preferredAgent, QUEUE_HINT, queuedActions, restoreDraft, sentAttachments, sendMode } from "./composer.js";
import { autonomyRunStats, replyResults, stepPhases } from "./agent-story.sys.mjs";
import { celebrateTask, companion, MASCOTS, setCompanionState, watchVisualActivity, setCompanionSeed } from "./companion.js";
import { workspacePrompts } from "./workspace-prompts.js";
import { collaborationMap, confirmAutonomy } from "./components.js";

export async function renderChat(app, chatId, initialPrompt) {
  setPage("AI Chat", "chat");
  if (!chatId || chatId === "new") {
    const conversation = await call("chat.create", await preferredAgent());
    if (initialPrompt) await call("chat.send", { id: conversation.id, text: initialPrompt });
    bridge.replaceURL(`about:lima?chat=${encodeURIComponent(conversation.id)}`);
    return;
  }
  mountChat(app, chatId);
}

/** The agent's own bookkeeping (tool lookup, todo lists) isn't a step. */
const visibleTools = tools => tools.filter(tool => !/^(ToolSearch|TodoWrite)\b/.test(tool));

function toolLabel(raw) {
  const { label, detail, server } = toolActivity(raw);
  return [label, detail, server].filter(Boolean).join(" · ");
}

function toolRow(raw, active = false, step = null, chatId = null) {
  const { icon: glyph, kind } = toolActivity(raw);
  return el("span", { class: "tool-row", "data-motion": active ? kind : null },
    icon(glyph, "icon tool-glyph"), el("span", { class: "tool-text", text: toolLabel(raw) }),
    step?.added || step?.removed ? el("span", { class: "tool-diff", title: `${step.added ?? 0} lines added, ${step.removed ?? 0} removed` },
      step.added ? el("span", { class: "diff-add", text: `+${step.added}` }) : null, step.removed ? el("span", { class: "diff-del", text: `−${step.removed}` }) : null) : null,
    step?.images?.length && chatId ? mediaStrip(chatId, step.images) : null);
}

/** One step in a reply's log: the action and what it acted on (a file with
 * its folder dimmed, a command as code, a pattern, a page). Reported line
 * counts aren't shown: they're added to the latest step, so with several
 * edits at once they can be on the wrong file. */
export function stepRow(step, { active = false, chatId = null, cwd = "" } = {}) {
  const parts = stepParts(step.tool, { cwd });
  const { icon: glyph, kind } = toolActivity(step.tool);
  const code = text => el("code", { class: "step-code", title: parts.full, text });
  const target = !parts.target ? null
    : parts.kind === "file" ? el("span", { class: "step-file", title: parts.full },
      parts.dir ? el("span", { class: "step-dir", text: parts.dir }) : null, el("span", { class: "step-name", text: parts.target }))
    : parts.kind === "pattern" || parts.kind === "files" ? code(parts.target)
    : parts.kind === "command" ? null
    : el("span", { class: "step-target", title: parts.full, text: parts.target });
  return el("div", { class: "step", "data-kind": parts.kind, "data-motion": active ? kind : null },
    el("div", { class: "step-line" }, icon(glyph, "icon tool-glyph"), el("span", { class: "step-verb", text: parts.verb }), target,
      parts.note ? el("span", { class: "step-note", text: parts.note }) : null,
      step.count > 1 ? el("span", { class: "step-count", title: `${step.count} times`, text: `×${step.count}` }) : null),
    parts.kind === "command" ? el("pre", { class: "step-command", title: parts.full }, el("code", { text: parts.target })) : null,
    step.images?.length && chatId ? mediaStrip(chatId, step.images) : null);
}

/** Back-to-back edits of one file read as one step: ×3. */
export function mergeSteps(steps, cwd = "") {
  const merged = [];
  for (const step of steps) {
    const parts = stepParts(step.tool, { cwd });
    const last = merged.at(-1);
    if (last && parts.kind === "file" && last.key === `${parts.verb}:${parts.full}`) {
      last.count += 1;
      last.added = (last.added ?? 0) + (step.added ?? 0) || undefined;
      last.removed = (last.removed ?? 0) + (step.removed ?? 0) || undefined;
      if (step.images?.length) last.images = [...(last.images ?? []), ...step.images].slice(-12);
      continue;
    }
    merged.push({ ...step, count: 1, key: parts.kind === "file" ? `${parts.verb}:${parts.full}` : null });
  }
  return merged;
}

// Images a step saw (screenshots, pictures it read): small thumbnails that
// open full size in Glance.
const mediaCache = imageCache(60);
function mediaURL(chatId, mediaId) {
  return mediaCache(`${chatId}/${mediaId}`, () => call("chat.media", { id: chatId, mediaId }));
}
export function mediaStrip(chatId, ids) {
  return el("span", { class: "tool-media" }, ids.map(mediaId => {
    const img = el("img", { alt: "Screenshot", loading: "lazy", decoding: "async" });
    const remove = () => img.closest("button")?.remove();
    const load = () => mediaURL(chatId, mediaId).then(url => { img.src = url; }, remove);
    img.addEventListener("error", () => {
      // A thumbnail can become visible after its cached URL was evicted.
      img.loading = "eager";
      img.addEventListener("error", remove, { once: true });
      load();
    }, { once: true });
    load();
    return el("button", { type: "button", class: "tool-thumb", title: "Open in Glance", onclick: event => {
      event.stopPropagation();
      bridge.browser("openGlance", { url: `about:lima?view=media&chat=${encodeURIComponent(chatId)}&media=${encodeURIComponent(mediaId)}` })
        .catch(() => bridge.openTab(`about:lima?view=media&chat=${encodeURIComponent(chatId)}&media=${encodeURIComponent(mediaId)}`));
    } }, img);
  }));
}

export function mountChat(app, chatId, { compact = false, initialChat } = {}) {
  const controller = new AbortController();
  const signal = controller.signal;
  initializeChat(app, chatId, compact, signal, initialChat);
  return () => controller.abort();
}

async function initializeChat(app, chatId, compact, signal, initialChat) {
  const watching = bridge.browser("watchChat", { id: chatId });
  // A helper shows the autonomy it inherits from its lead's chat.
  async function refreshInherited() {
    if (!workspace?.parentID) { paintMode(); return; }
    const lead = await call("workspace.get", { id: workspace.parentID }).catch(() => null);
    const leadChat = lead?.conversationID ? await call("chat.get", { id: lead.conversationID }).catch(() => null) : null;
    helperAutonomous = leadChat?.autonomous === true;
    paintMode();
  }
  let conversation;
  let workspace = null;
  let modulesRequest = 0;
  let helperChats = new Set();
  let helperVisuals = {};
  let shownTaskID;
  const messages = el("div", { class: "messages", role: "log" });
  const activity = activityStatus();
  const recovery = el("div", { class: "row chat-recovery", hidden: true });
  let lastStepList;
  let visualActivity;
  const messageElements = new Map();
  let pendingRequest = false;
  let loaded = false;
  let requestError;
  let eventRevision = 0;
  let deltaPaint = 0;
  const settledMessages = new Map();
  /** Replies whose steps you opened, kept as the chat redraws. */
  const openLogs = new Set();
  const context = el("div", { class: "chat-context", hidden: true });
  let branch = null;
  /** Whether new text should stay in view: until you scroll up. */
  let following = true;
  const markers = el("nav", { class: "chat-markers", "aria-label": "Jump to a message", hidden: true });
  const latest = el("button", { type: "button", class: "chat-latest", hidden: true, onclick: () => { following = true; followLatest(); } }, "Jump to Latest");
  const nearEnd = () => messages.scrollHeight - messages.scrollTop - messages.clientHeight < 60;
  function followLatest() {
    if (following) messages.scrollTop = messages.scrollHeight;
    latest.hidden = following || nearEnd();
  }
  const noteScroll = () => {
    following = nearEnd();
    latest.hidden = following;
  };
  messages.addEventListener("scroll", noteScroll, { passive: true, signal });
  function drawMarkers() {
    const places = compact ? [] : chatMarkers(conversation.messages);
    const key = JSON.stringify(places);
    if (markers.dataset.key === key) return;
    markers.dataset.key = key;
    markers.hidden = !places.length;
    // Past about 60 they'd be too close to point at: keep them evenly spaced.
    const every = Math.ceil(places.length / 60);
    markers.replaceChildren(...places.filter((place, index) => index % every === 0 || place.kind === "error" || index === places.length - 1)
      .map(place => el("button", { type: "button", "data-kind": place.kind, title: place.label, "aria-label": place.label, onclick: () => {
        const index = conversation.messages.findIndex(message => message.id === place.id);
        const node = messages.children[index];
        if (!node) return;
        messages.scrollTop += node.getBoundingClientRect().top - messages.getBoundingClientRect().top - 12;
        // The scroll event can come late, after a redraw.
        noteScroll();
      } })));
  }
  const ticking = setInterval(() => {
    for (const node of messages.querySelectorAll(".steps-time")) node.textContent = `· ${duration(Date.now() - Number(node.dataset.since))}`;
  }, 1000);
  signal.addEventListener("abort", () => clearInterval(ticking), { once: true });
  const input = el("textarea", { placeholder: "Message…", rows: 1, "aria-label": "Message" });
  const controls = agentControls({
    onChange: async choice => {
      conversation = await call("chat.configure", { id: chatId, ...choice });
      requestError = undefined;
      draw();
    },
    onError: reportError,
  });
  const completionMenu = composerMenu(input, async () => {
    await controls.settled();
    return call("chat.resources", { id: chatId });
  });
  const character = companion("chat-avatar");
  const mascot = el("select", { class: "chat-mascot-picker", "aria-label": "Chat mascot", title: "Chat mascot",
    onchange: async () => {
      const revision = eventRevision;
      try {
        const updated = await call("chat.mascot", { id: chatId, mascot: mascot.value });
        if (revision === eventRevision) conversation = updated;
        draw();
      } catch (error) { reportError(error); }
    },
  }, Object.entries(MASCOTS).map(([value, text]) => el("option", { value, text })));
  const prompts = workspacePrompts({ workspace: () => workspace?.id ?? "", signal });
  const permissions = el("details", { class: "workspace-permissions", hidden: true });
  const permissionRows = el("ul", { class: "list" });
  const permissionTitle = el("summary", { text: "Agent permissions" });
  permissions.append(permissionTitle, permissionRows);
  let grants = [];
  let grantRequest = 0;
  let grantTimer;
  function paintPermissions() {
    const now = Date.now();
    const active = grants.filter(grant => grant.expiresAt > now);
    permissions.hidden = !active.length;
    permissionTitle.textContent = `Agent permissions (${active.length})`;
    for (const row of permissionRows.children) {
      const grant = active.find(item => item.id === row.dataset.grant);
      row.hidden = !grant;
      if (grant) row.querySelector("time").textContent = `${Math.ceil((grant.expiresAt - now) / 60_000)} min left`;
    }
  }
  async function refreshPermissions() {
    if (!workspace) return;
    const request = ++grantRequest;
    const result = await call("workspace.permissions", { id: workspace.id }).catch(() => null);
    if (!result || signal.aborted || request !== grantRequest) return;
    grants = result;
    permissionRows.replaceChildren(...grants.map(grant => el("li", { "data-grant": grant.id },
      el("div", { class: "grow" }, el("strong", { text: grant.request }),
        el("div", { class: "muted", text: [grant.site, ...grant.paths, ...grant.actions].filter(Boolean).join(" · ") || grant.detail || "" })),
      el("time", { class: "muted" }),
      el("button", { type: "button", class: "ghost", onclick: async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try { await call("workspace.revokePermission", { id: workspace.id, grantId: grant.id }); await refreshPermissions(); }
        catch (error) { button.disabled = false; reportError(error); }
      } }, "Revoke"))));
    clearInterval(grantTimer);
    if (grants.length) grantTimer = setInterval(paintPermissions, 30000);
    paintPermissions();
  }
  signal.addEventListener("abort", () => clearInterval(grantTimer), { once: true });
  const sendButton = el("button", { class: "send", title: "Send (↩)", onclick: () => send("queue"), disabled: true, hidden: true }, "Send");
  // Files dropped or pasted in; long pastes become a text attachment.
  const tray = attachmentTray({ conversation: () => chatId, input, onChange: () => draw() });
  // While a reply runs, Send queues and Send Now interrupts (⌘↩).
  const nowButton = el("button", { class: "ghost send-now", title: "Stop the reply and send this now (⌘↩)", onclick: () => send("interrupt"), hidden: true }, "Send Now");
  const stopButton = el("button", { class: "send stop", title: "Stop the reply", onclick: stop, hidden: true }, "Stop");
  const waitBanner = el("section", { class: "chat-waiting", role: "status", hidden: true });
  const queueHint = el("p", { class: "composer-hint", text: QUEUE_HINT, hidden: true });
  const title = el("h1", { class: "chat-title", text: "AI Chat" });
  const subtitle = el("div", { class: "chat-sub" });
  const draftKey = `draft.${chatId}`;
  let sendFailed = false;
  input.value = prefs.get(draftKey, "");

  // One column. Chat, Task Progress, Agents, Activity and Files are views
  // inside this tab; nothing is pinned to the right of the conversation.
  const counted = (label, n) => [label, n ? el("span", { class: "count", text: String(n) }) : null].filter(Boolean);
  const steps = el("ol", { class: "steps" });
  const agents = el("ul", { class: "list" });
  const files = el("ul", { class: "list" });
  const progress = el("div", { class: "task-progress" });
  const views = { chat: messages, progress, agents, activity: steps, files };
  const viewTab = (name, label) => el("button", { class: "tab", role: "tab", "data-view": name, "aria-selected": String(name === "chat"),
    onclick: () => showView(name) }, label);
  const chatTab = viewTab("chat", "Chat");
  const progressTab = viewTab("progress", "Task Progress");
  const agentsTab = viewTab("agents", "Agents");
  const stepsTab = viewTab("activity", "Activity");
  const filesTab = viewTab("files", "Files");
  progressTab.hidden = agentsTab.hidden = filesTab.hidden = true;
  let currentView = "chat";
  function showView(name) {
    currentView = name;
    for (const tab of [chatTab, progressTab, agentsTab, stepsTab, filesTab]) tab.setAttribute("aria-selected", String(tab.dataset.view === name));
    for (const [key, node] of Object.entries(views)) node.hidden = key !== name;
    messages.parentElement.hidden = name !== "chat";
    if (name === "progress") drawProgress();
  }
  for (const [key, node] of Object.entries(views)) { node.classList.add("chat-view"); node.hidden = key !== "chat"; }
  // The model, its provider and effort (and Pip's style) sit behind one
  // button in the composer, so the message stays the focus.
  const modelSummary = el("span", { class: "model-summary" });
  const modelPopover = el("div", { class: "model-popover", role: "dialog", "aria-label": "Model settings", hidden: true },
    el("label", {}, el("span", { text: "Provider" }), controls.provider),
    el("label", {}, el("span", { text: "Model" }), controls.model),
    el("label", { class: "model-effort" }, el("span", { text: "Effort" }), controls.effort),
    compact ? null : el("label", {}, el("span", { text: "Pip" }), mascot));
  const modelButton = el("button", { type: "button", class: "model-button", "aria-haspopup": "dialog", "aria-expanded": "false",
    title: "Model, provider and effort", onclick: event => { event.stopPropagation(); toggleModelPopover(); } }, icon("spark"), modelSummary, icon("chevron", "icon model-chevron"));
  function toggleModelPopover(open = modelPopover.hidden) {
    modelPopover.hidden = !open;
    modelButton.setAttribute("aria-expanded", String(open));
    if (open) (controls.model.disabled ? controls.provider : controls.model).focus();
  }
  document.addEventListener("click", event => { if (!modelPopover.hidden && !modelPopover.contains(event.target)) toggleModelPopover(false); }, { signal });
  modelPopover.addEventListener("keydown", event => { if (event.key === "Escape") { toggleModelPopover(false); modelButton.focus(); } });
  function paintModelSummary() {
    const pick = select => select?.selectedOptions?.[0]?.textContent?.replace(/^Effort: /, "") ?? "";
    const effort = controls.effort.hidden || controls.effort.value === "default" ? "" : pick(controls.effort);
    modelSummary.textContent = [pick(controls.provider), pick(controls.model), effort].filter(Boolean).join(" · ") || "Choose a model";
  }
  for (const control of [controls.provider, controls.model, controls.effort]) control.addEventListener("change", () => setTimeout(paintModelSummary, 0));
  new MutationObserver(paintModelSummary).observe(controls.model, { childList: true });
  new MutationObserver(paintModelSummary).observe(controls.provider, { childList: true });
  const keysHint = el("span", { class: "composer-keys", text: "↩ to send · ⇧↩ new line" });
  /* Autonomous mode (Autonomy.swift): per chat, set only by you. The
   * selector sits in the composer; the header and sidebar show a lightning
   * mark; while it works, a small panel keeps you in control. */
  const modeButton = el("button", { type: "button", class: "ghost composer-mode", "aria-haspopup": "dialog", "aria-label": "Execution mode", hidden: true, onclick: () => chooseMode() }, "Standard");
  const autonomyLabel = el("span", { class: "chat-autonomy", hidden: true, title: "Autonomous mode: standing authorization for this chat. Payments stay with you." }, "⚡ Autonomous");
  const autonomyPanel = el("section", { class: "autonomy-panel", hidden: true, "aria-label": "Autonomous execution" });
  const autonomySummary = el("section", { class: "autonomy-summary", hidden: true });
  const inherited = () => !!workspace?.parentID;
  function paintMode() {
    const on = conversation?.autonomous === true;
    modeButton.hidden = !conversation?.workspaceID || inherited();
    modeButton.replaceChildren(el("span", { class: "switch-track", "aria-hidden": "true" }), "Autonomous");
    modeButton.setAttribute("aria-label", "Autonomous mode");
    modeButton.setAttribute("role", "switch");
    modeButton.setAttribute("aria-checked", String(on));
    modeButton.title = on ? "Autonomous: works without routine approvals. Payments stay with you. Click to return to Standard." : "Standard: asks before sensitive actions. Click for Autonomous mode.";
    autonomyLabel.hidden = !(inherited() && helperAutonomous);
    autonomyLabel.textContent = inherited() ? "⚡ Inherited autonomy" : "⚡ Autonomous";
    paintAutonomyPanel();
  }
  let helperAutonomous = false;
  async function setAutonomy(on) {
    try { conversation = await call("chat.setAutonomy", { id: chatId, on, acknowledged: on }); paintMode(); draw(); }
    catch (error) { reportError(error); }
  }
  function chooseMode() {
    if (conversation?.autonomous) {
      if (confirm("Return this chat to Standard mode? Its standing authorization (and its helpers') ends now; it asks before sensitive actions again.")) setAutonomy(false);
      return;
    }
    confirmAutonomy().then(yes => { if (yes) setAutonomy(true); });
  }
  let autonomyTimer = 0;
  let autonomyPaused = null;
  async function paintAutonomyPanel() {
    clearTimeout(autonomyTimer);
    const running = runningReply();
    const on = conversation?.autonomous === true;
    if (running) autonomyPaused = null;
    // Paused from this panel: it stays, with Resume.
    if (on && !running && autonomyPaused) {
      autonomyPanel.hidden = false;
      const button = (label, run, primary = false) => el("button", { type: "button", class: primary ? "primary" : "ghost", onclick: run }, label);
      autonomyPanel.replaceChildren(
        el("div", { class: "autonomy-head" }, el("strong", { text: "⏸ Paused" }), el("span", { class: "muted", text: " · autonomy stays on until you revoke it" })),
        el("div", { class: "row autonomy-controls" },
          button("Resume", async () => {
            const paused = autonomyPaused;
            autonomyPaused = null;
            try {
              if (paused.task) await call("task.resume", { id: paused.task });
              else { input.value = "Continue where you left off."; await send(); }
            } catch (error) { reportError(error); }
            paintAutonomyPanel();
          }, true),
          button("Stop", async () => { autonomyPaused = null; try { await call("chat.stopAll", { id: chatId }); } catch (error) { reportError(error); } paintAutonomyPanel(); }),
          button("Revoke autonomy", () => { autonomyPaused = null; setAutonomy(false); })));
      return;
    }
    autonomyPanel.hidden = !(on && running);
    if (on && !running) paintAutonomySummary();
    if (!on || !running) return;
    const status = await call("chat.autonomyStatus", { id: chatId }).catch(() => ({ actions: 0, files: 0, helpers: 0 }));
    const minutes = Math.max(0, Math.round((Date.now() - (running.createdAt ?? Date.now())) / 60000));
    const live = autonomyRunStats(conversation?.messages, { since: status.since ?? 0, cwd: workspace?.directory ?? conversation?.workingDirectory ?? "" });
    const stat = (label, value) => el("div", { class: "autonomy-stat" }, el("span", { class: "muted", text: label }), el("strong", { text: String(value) }));
    const control = (label, run, primary = false) => el("button", { type: "button", class: primary ? "primary" : "ghost", onclick: run }, label);
    autonomyPanel.replaceChildren(
      el("div", { class: "autonomy-head" }, el("strong", { text: "⚡ Working autonomously" }), el("span", { class: "muted", text: ` · ${minutes ? `${minutes} min` : "just started"}` })),
      el("div", { class: "autonomy-stats" }, stat("Actions", live.actions), stat("Helpers", status.helpers), stat("Files changed", live.filesChanged)),
      el("p", { class: "autonomy-now", text: visualActivity?.label ? `Now: ${visualActivity.label}` : "Working…" }),
      el("div", { class: "row autonomy-controls" },
        control("Pause", async () => {
          try {
            const task = shownTaskID;
            autonomyPaused = { task: task ?? null };
            if (task) await call("task.pause", { id: task });
            await call("chat.cancel", { id: chatId });
          } catch (error) { reportError(error); }
          paintAutonomyPanel();
        }),
        control("Redirect", () => { input.placeholder = "New direction, sent right away…"; input.focus(); input.dataset.redirect = "true"; }),
        control("Take over", async () => {
          await call("chat.cancel", { id: chatId }).catch(() => {});
          const page = workspace?.tabs?.at(-1)?.url;
          if (page) bridge.openTab(page);
        }),
        control("Stop", async () => { try { await call("chat.stopAll", { id: chatId }); } catch (error) { reportError(error); } }),
        control("Revoke autonomy", () => setAutonomy(false))));
    autonomyTimer = setTimeout(paintAutonomyPanel, 5000);
  }
  let summarized = null;
  async function paintAutonomySummary() {
    const last = conversation?.messages.filter(message => message.role === "assistant").at(-1);
    // Not finished while it waits on background work to continue.
    if (conversation?.waitingFor) { autonomySummary.hidden = true; return; }
    if (!last || last.status !== "complete" || summarized === last.id) return;
    summarized = last.id;
    const status = await call("chat.autonomyStatus", { id: chatId }).catch(() => null);
    if (!status) { autonomySummary.hidden = true; return; }
    // Counted from the replies' own steps, so edits and commands the agent made
    // with its CLI's tools count, not only Lima's.
    const cwd = workspace?.directory ?? conversation.workingDirectory ?? "";
    const run = autonomyRunStats(conversation.messages, { since: status.since ?? 0, cwd, now: conversation.updatedAt ?? Date.now() });
    if (!run.actions) { autonomySummary.hidden = true; return; }
    const seconds = Math.max(1, Math.round((run.ended - run.started) / 1000));
    const duration = seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.round(seconds / 60)} min` : `${Math.floor(seconds / 3600)} h ${Math.round(seconds % 3600 / 60)} min`;
    const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
    const stat = (label, value, extra = null) => el("div", { class: "autonomy-stat" }, el("span", { class: "muted", text: label }), el("strong", { text: String(value) }), extra);
    const diff = run.added || run.removed ? el("span", { class: "tool-diff" },
      run.added ? el("span", { class: "diff-add", text: `+${run.added}` }) : null, run.removed ? el("span", { class: "diff-del", text: `−${run.removed}` }) : null) : null;
    const done = [run.commands ? plural(run.commands, "command") + " run" : "", run.pages ? plural(run.pages, "page") + " visited" : "",
      run.searches ? plural(run.searches, "web search", "web searches") : "", run.filesRead ? plural(run.filesRead, "file") + " read" : "",
      status.helpers ? plural(status.helpers, "helper") : "", run.failed ? plural(run.failed, "failed reply", "failed replies") : ""].filter(Boolean);
    autonomySummary.hidden = false;
    autonomySummary.replaceChildren(
      el("div", { class: "autonomy-head" }, el("strong", { text: "Autonomous task finished" }), el("span", { class: "muted", text: ` · ${duration}` })),
      el("div", { class: "autonomy-stats" },
        stat("Files changed", run.filesChanged, diff),
        stat("Actions", run.actions),
        stat("Replies", run.replies)),
      done.length ? el("p", { class: "muted autonomy-detail", text: done.join(" · ") }) : null,
      status.outside ? el("p", { class: "muted", text: `${plural(status.outside, "action")} happened outside Lima (publishing, sending, deleting) and can't be undone here.` }) : null,
      run.filesChanged ? el("button", { type: "button", class: "ghost", onclick: () => showView("activity") }, "Show steps") : null);
  }
  // A workspace's other chats each have their own row in the sidebar.
  const chatActions = el("div", { class: "row chat-actions", hidden: true });
  function drawChatActions() {
    const owner = !compact && workspace && !workspace.parentID && !workspace.browserTestURL ? workspace : null;
    chatActions.hidden = !owner;
    if (!owner) return;
    const main = owner.conversationID === chatId;
    const act = (label, run) => el("button", { class: "ghost", onclick: async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try { await run(); } catch (error) { reportError(error); } finally { button.disabled = false; }
    } }, label);
    chatActions.replaceChildren(
      act("New chat", async () => {
        const chat = await call("workspace.newChat", { id: owner.id });
        bridge.openTab(`about:lima?chat=${encodeURIComponent(chat.id)}`);
      }),
      main ? null : act("Rename", async () => {
        const name = prompt("Chat name", conversation.title)?.trim();
        if (!name || name === conversation.title) return;
        await call("workspace.renameChat", { id: owner.id, chatId, title: name });
        conversation = await call("chat.get", { id: chatId });
        draw();
      }),
      main ? null : act("Delete chat", async () => {
        if (conversation.messages.length && !confirm(`Delete “${conversation.title}”? Its messages are deleted too.`)) return;
        const mainChat = `about:lima?chat=${encodeURIComponent(owner.conversationID)}`;
        await call("workspace.closeChat", { id: owner.id, chatId });
        bridge.openTab(mainChat);
      }));
  }
  const body = el("div", { class: "chat-body solo" },
    el("section", { class: "chat-main" },
      el("div", { class: "chat-scroll" }, messages, markers, latest), progress, agents, steps, files,
      el("div", { class: "composer" }, waitBanner, autonomySummary, autonomyPanel, prompts.node, permissions, activity.node, recovery,
        el("div", { class: "composer-box" }, tray.node, input, completionMenu.node,
          el("div", { class: "composer-row" }, el("div", { class: "model-anchor" }, modelButton, modelPopover), modeButton, keysHint,
            el("span", { class: "spacer" }), stopButton, nowButton, sendButton)), queueHint,
        el("div", { class: "chat-foot" }, context, el("p", { class: "ai-disclaimer", text: "AI can make mistakes. Check important details." })))));
  // Two rows: the workspace's chats (above, in the workspace) and this one:
  // who it is, then its views. Nothing pinned beside the conversation.
  app.replaceChildren(el("div", { class: compact ? "chat-page assistant-chat" : "chat-page" },
    el("header", { class: "chat-head" }, character, el("div", { class: "chat-identity" }, title, subtitle), autonomyLabel, el("span", { class: "spacer" }),
      chatActions, el("nav", { class: "chat-views", role: "tablist", "aria-label": "Views" }, chatTab, progressTab, agentsTab, stepsTab, filesTab)),
    body));

  const autosize = () => { input.style.height = "auto"; input.style.height = `${Math.min(220, input.scrollHeight)}px`; };
  input.addEventListener("input", () => { prefs.set(draftKey, input.value); autosize(); paintButtons(); });

  /* Ask in Chat (files.js) leaves a file's path here. It goes after whatever
   * you've written, once, and isn't sent. The Companion's small copy of a
   * chat leaves it for the chat's own tab. */
  const insertKey = `insert.${chatId}`;
  const takeInsert = async () => {
    if (compact) return;
    // Reading it removes it, so only one tab adds it.
    const path = await call("pages.takePref", { key: insertKey }).catch(() => null);
    if (!path) return;
    input.value = withMention(input.value, path);
    input.dispatchEvent(new Event("input"));
    input.focus();
  };
  const offInsert = onEvent(({ event, data }) => { if (event === "pages.pref" && data?.key === insertKey) takeInsert(); });
  window.addEventListener("pagehide", offInsert, { once: true });
  setTimeout(takeInsert, 0);

  /* Send (and, while a reply runs, Send Now) appear only once there's
   * something to send; Stop appears while a reply runs. Each pops in and out. */
  function paintButtons() {
    const running = busy();
    const typed = Boolean(input.value.trim()) || tray.count > 0;
    popButton(stopButton, running);
    popButton(nowButton, running && typed);
    popButton(sendButton, typed);
    queueHint.hidden = !(running && typed);
  }
  input.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(sendMode(e)); } });

  /** Nothing has come back yet. The run carries on, so a slow reply still
   * arrives here. */
  function quietNotice(message) {
    const { label, detail } = replyActivity(message, { provider: message.provider ?? conversation.provider });
    return el("div", { class: "failure", "data-quiet": "" },
      el("strong", { text: label }),
      el("span", { class: "grow", text: detail }),
      el("button", { text: "Stop", onclick: stop }),
      el("button", { text: "Try Again", onclick: async event => {
        const button = event.currentTarget;
        button.disabled = true;
        const revision = eventRevision;
        try {
          const response = await call("chat.retry", { id: chatId, messageId: message.id });
          if (eventRevision === revision) conversation = response;
        } catch (error) { button.disabled = false; reportError(error); }
        draw();
      } }));
  }

  /** Stops the reply; messages queued behind it come back to the box. */
  async function stop() {
    try {
      const result = await call("chat.cancel", { id: chatId });
      if (result?.unsent?.length) { restoreDraft(input, result.unsent); input.focus(); }
    } catch (error) { reportError(error); }
  }

  async function send(mode = "queue") {
    // Redirect (autonomous panel): the new direction goes in right away.
    if (input.dataset.redirect) { mode = "interrupt"; delete input.dataset.redirect; input.placeholder = "Message…"; }
    const text = input.value.trim() || (tray.count ? "See the attached files." : "");
    if (!text || !loaded || pendingRequest || completionMenu.handle(text) || !controls.settings().provider) return;
    let attachments;
    try { attachments = tray.ready(); } catch (error) { reportError(error); return; }
    requestError = undefined;
    sendFailed = false;
    pendingRequest = true;
    sendButton.disabled = true;
    paintNow();
    try {
      await controls.settled();
      const revision = eventRevision;
      // The workspace's main chat goes through the workspace; other chats in it are ordinary chats.
      const response = workspace && !workspace.parentID && workspace.conversationID === chatId
        ? await call("workspace.instruct", { id: workspace.id, text, mode, attachments })
        : await call("chat.send", { id: chatId, text, mode, attachments });
      tray.clear();
      if (eventRevision === revision) conversation = response;
      if (input.value.trim() === text || !input.value.trim()) {
        input.value = "";
        prefs.set(draftKey, "");
        autosize();
      }
    } catch (error) {
      // The draft stays in the composer; the conversation is untouched.
      requestError = error;
      sendFailed = true;
    } finally { pendingRequest = false; draw(); }
  }

  function adopt(updated) {
    if (updated) { eventRevision++; conversation = updated; draw(); }
  }

  function runningReply() {
    return conversation?.messages.findLast(message => message.status === "streaming");
  }

  /* The agent ended its reply with background work still running (a build,
   * tests, its helpers). Its CLI starts a follow-up reply here by itself when
   * that work finishes; until then the chat says so instead of looking done. */
  function paintWaiting() {
    const wait = conversation?.waitingFor;
    waitBanner.hidden = !wait;
    if (!wait) return;
    const tasks = wait.tasks ?? [];
    const since = new Date(wait.since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const what = tasks.length === 0 ? "background work" : tasks.length === 1 ? tasks[0] : `${tasks.length} background tasks`;
    waitBanner.replaceChildren(
      el("span", { class: "chat-waiting-dot", "aria-hidden": "true" }),
      el("div", { class: "grow" },
        el("strong", { text: `Waiting for ${what}` }),
        el("p", { class: "muted", text: `Since ${since}. The agent continues in this chat when it finishes. Messages you send now run after that.` }),
        tasks.length > 1 ? el("ul", {}, tasks.slice(0, 6).map(task => el("li", { text: task }))) : null),
      el("button", { type: "button", class: "ghost", onclick: () => stop() }, "Stop waiting"));
  }
  const busy = () => !!runningReply() || !!conversation?.waitingFor;

  function reportError(error) {
    requestError = error;
    paintNow();
  }

  function draw() {
    cancelAnimationFrame(deltaPaint);
    deltaPaint = 0;
    if (!conversation) return;
    const name = workspace?.name ?? conversation.title;
    character.classList.toggle("workspace-chat-avatar", Boolean(conversation.workspaceID) && !compact);
    mascot.value = character.dataset.variant = conversation.mascot ?? "classic";
    prompts.draw();
    const mainChat = !workspace || workspace.conversationID === chatId;
    if (!compact) setPage(workspace && mainChat ? "Chat" : conversation.title, "chat");
    // The workspace, then which of its chats this is.
    title.textContent = mainChat ? name : `${name} / ${conversation.title}`;
    drawChatActions();
    const folder = workspace?.directory.split("/").filter(Boolean).pop();
    subtitle.textContent = workspace?.parentID ? `Helper · ${workspace.task ?? ""}` : [conversation.provider, conversation.model && conversation.model !== "default" ? conversation.model : null, folder].filter(Boolean).join(" · ");
    subtitle.title = workspace?.directory ?? "";
    const running = busy();
    paintWaiting();
    paintButtons();
    sendButton.textContent = running ? "Queue" : "Send";
    sendButton.title = running ? "Send after this reply (↩)" : "Send (↩)";
    sendButton.disabled = nowButton.disabled = !loaded || pendingRequest || tray.busy || !controls.settings().provider;
    input.placeholder = running ? "Add a message… it runs after this reply" : "Message…";
    // Status and Activity must never stop the transcript from rendering.
    try { drawSteps(); } catch (error) { console.error(error); }
    try { paintNow(); } catch (error) { console.error(error); }
    const top = messages.scrollTop;
    const ids = new Set(conversation.messages.map(message => message.id));
    for (const id of settledMessages.keys()) if (!ids.has(id)) settledMessages.delete(id);
    messageElements.clear();
    messages.replaceChildren(...conversation.messages.map(message => {
      if (message.role !== "assistant" || message.status !== "complete") {
        settledMessages.delete(message.id);
        const node = messageNode(message);
        messageElements.set(message.id, node);
        return node;
      }
      const entry = settledMessages.get(message.id);
      if (entry?.text === message.text) return entry.node;
      const node = messageNode(message);
      settledMessages.set(message.id, { text: message.text, node });
      return node;
    }));
    if (!conversation.messages.length) {
      messages.append(el("div", { class: "chat-empty" },
        el("p", { text: workspace ? "Tell the agent what to do. It can open pages, work in the project’s files, write notes and start helper agents. You can follow its work in the sidebar." : `Chat with ${conversation.provider}.` })));
    }
    // Redrawing clears the scroll position: put it back, or stay at the end.
    if (following) followLatest(); else messages.scrollTop = top;
    latest.hidden = following || nearEnd();
    drawMarkers();
    drawContext();
  }

  // Where this chat works.
  function drawContext() {
    const folder = workspace?.directory ?? conversation?.workingDirectory ?? "";
    context.hidden = compact || !workspace;
    context.replaceChildren(el("span", { text: "This Mac" }), folder ? el("span", { title: folder, text: folder.split("/").filter(Boolean).pop() ?? folder }) : null,
      branch ? el("span", { text: branch }) : null);
  }
  async function refreshBranch() {
    if (!workspace || compact) return;
    const next = await call("fs.gitBranch", { path: workspace.directory }).catch(() => null);
    if (signal.aborted || next === branch) return;
    branch = next;
    drawContext();
  }

  function messageNode(message) {
    if (message.role === "user" && message.status === "queued") {
      return el("div", { class: "msg user queued" }, el("div", { class: "bubble", text: message.text }),
        queuedActions({
          interrupt: () => call("chat.interrupt", { id: chatId, messageId: message.id }).then(adopt, reportError),
          edit: () => call("chat.unqueue", { id: chatId, messageId: message.id }).then(updated => {
            adopt(updated);
            restoreDraft(input, [message.text]);
            input.focus();
          }, reportError),
        }));
    }
    if (message.role === "user") {
      return el("div", { class: "msg user" }, sentAttachments(message.attachments, chatId), el("div", { class: "bubble", text: message.text }),
        el("button", { class: "ghost edit", title: "Edit and resend", onclick: e => edit(message, e.currentTarget.parentElement) }, "Edit"));
    }
    const node = el("div", { class: "msg assistant" }, replyAuthor(message));
    if (message.notice) node.append(el("p", { class: "msg-notice", role: "note" }, icon("redo"), el("span", { text: message.notice })));
    const outside = outsideChanges(message);
    if (outside) node.append(outside);
    // Every step stays visible: what it did, lines it changed (+/−) and
    // images it saw. Long runs fold the earlier steps.
    const cwd = workspace?.directory ?? conversation.workingDirectory ?? "";
    const steps = mergeSteps((message.steps?.length ? message.steps : (message.tools ?? []).map(tool => ({ tool })))
      .filter(step => visibleTools([step.tool]).length), cwd);
    if (steps.length) {
      const streaming = message.status === "streaming";
      const row = (step, index) => el("li", {}, stepRow(step, { active: streaming && index === steps.length - 1, chatId, cwd }));
      // Phases: runs of the same kind of work, each folding its steps. The
      // phase in progress stays open while the agent works.
      const phases = stepPhases(steps, { cwd });
      let index = 0;
      const phaseNodes = phases.map((phase, position) => {
        const first = index;
        index += phase.steps.length;
        const current = streaming && position === phases.length - 1;
        const details = el("details", { class: "step-phase", "data-current": current ? "" : null },
          el("summary", {}, icon(phase.icon), el("span", { class: "phase-title", text: phase.title }),
            el("span", { class: "phase-count", text: `${phase.steps.length} step${phase.steps.length === 1 ? "" : "s"}` })),
          el("ol", { class: "steps-list" }, phase.steps.map((step, offset) => row(step, first + offset))));
        if (current) details.open = true;
        return details;
      });
      // One quiet row for the reply's work. Steps are saved apart from its
      // text, so their place between its paragraphs isn't known.
      const open = streaming || openLogs.has(message.id);
      const failed = message.status === "failed" && message.error?.kind !== "cancelled";
      const log = el("details", { class: "steps-log", open, "data-state": streaming ? "working" : failed ? "failed" : null,
        ontoggle: event => { if (event.currentTarget.open) openLogs.add(message.id); else openLogs.delete(message.id); } },
        el("summary", { class: "steps-head" },
          streaming ? null : icon(failed ? "warning" : message.status === "complete" ? "check" : "stop"),
          el("span", { text: summarizeSteps(steps, { cwd }) }),
          streaming ? el("span", { class: "muted steps-time", "data-since": String(message.createdAt) }, `· ${duration(Date.now() - message.createdAt)}`) : null),
        el("div", { class: "step-phases" }, phaseNodes));
      node.append(log);
    }
    const body = markdown(message.text, { onTaskToggle: () => {}, breaks: true, taskReports: true });
    if (message.status === "streaming") body.classList.add("typing");
    node.append(body);
    if (message.status === "streaming" && message.progress === "quiet" && !message.text) node.append(quietNotice(message));
    if (message.status === "failed" && message.error) {
      node.append(el("div", { class: "failure" },
        el("strong", { text: message.error.kind === "cancelled" ? "Response interrupted" : failureActivity(message.error, "Reply failed").label }),
        el("span", { class: "grow", text: message.error.message }),
        agentSetupAction(message.error),
        message.error.kind === "cancelled" ? null : el("button", { onclick: async event => {
          const button = event.currentTarget;
          button.disabled = true;
          requestError = undefined;
          const revision = eventRevision;
          try {
            const response = await call("chat.retry", { id: chatId, messageId: message.id });
            if (eventRevision === revision) conversation = response;
          }
          catch (error) { button.disabled = false; reportError(error); }
          draw();
        } }, message.retryAt ? "Retry Now" : "Retry Message")));
      // Out of usage or credit: Lima retries by itself when the limit resets.
      if (message.retryAt && message.error.kind !== "cancelled") {
        const when = new Date(message.retryAt);
        const sameDay = when.toDateString() === new Date().toDateString();
        const time = when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        node.append(el("div", { class: "auto-retry", role: "status" }, icon("history"),
          el("span", { class: "grow", text: `Lima will try again ${sameDay ? `at ${time}` : `on ${when.toLocaleDateString([], { weekday: "long" })} at ${time}`}${message.autoRetries ? ` (attempt ${message.autoRetries + 1})` : ""}.` }),
          el("button", { class: "ghost", onclick: async () => {
            try { conversation = await call("chat.cancelRetry", { id: chatId, messageId: message.id }); draw(); } catch (error) { reportError(error); }
          } }, "Don't retry")));
      }
    } else if (message.status === "complete" && message.text) {
      const changes = changesCard(message);
      if (changes) node.append(changes);
      const results = resultCards(message, { files: !changes });
      if (results) node.append(results);
      // Copy it, or keep it as a note.
      node.append(el("div", { class: "reply-actions" },
        el("button", { class: "ghost copy", title: "Copy this reply", onclick: () => bridge.copy(message.text) }, icon("copy"), "Copy"),
        el("button", { class: "ghost", title: "Save this reply as a note", onclick: async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const note = await call("notes.create", { title: `${workspace?.name ?? conversation?.title ?? "Chat"} — reply`, markdown: message.text });
            button.replaceChildren(icon("check"), "Saved");
            button.onclick = () => bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
            button.disabled = false;
            button.title = "Open the note";
          } catch (error) { button.disabled = false; reportError(error); }
        } }, icon("note"), "Save to Note")));
    }
    return node;
  }

  /** Cards for what a finished reply changed, each one opens it. */
  /** The files this reply's edits name. Counts are Git's, for everything
   * since the last commit, which can include other people's changes. */
  function changesCard(message) {
    if (!workspace || workspace.parentID || compact) return null;
    const files = editedFiles(message.steps ?? [], { cwd: workspace.directory });
    if (!files.length) return null;
    const rows = files.slice(0, 30).map(path => {
      const counted = el("span", { class: "file-counts" });
      const open = path => bridge.openTab(`about:lima?view=files&project=${encodeURIComponent(workspace.id)}&path=${encodeURIComponent(path)}`);
      return { path, counted, node: el("li", {}, el("button", { class: "ghost", title: "Open in Project files", onclick: () => open(path) }, el("span", { text: path })), counted) };
    });
    let loaded = false;
    return el("details", { class: "changes-card", ontoggle: async event => {
      if (!event.currentTarget.open || loaded) return;
      loaded = true;
      // One at a time: each one runs Git.
      for (const row of rows) {
        if (signal.aborted) return;
        const diff = await call("project.diff", { id: workspace.id, path: row.path }).catch(() => null);
        if (diff && diff.added !== null && diff.removed !== null) {
          row.counted.replaceChildren(el("span", { class: "added", text: `+${diff.added}` }), " ", el("span", { class: "removed", text: `−${diff.removed}` }));
        }
      }
    } },
      el("summary", {}, icon("file"), el("strong", { text: `${files.length} file${files.length === 1 ? "" : "s"} edited` }), el("span", { class: "spacer" }),
        el("span", { class: "muted", text: "View changes" })),
      el("ul", {}, rows.map(row => row.node)),
      files.length > rows.length ? el("p", { class: "muted", text: `And ${files.length - rows.length} more.` }) : null,
      el("p", { class: "muted", text: "Line counts are from Git and cover every change since the last commit, not only this reply’s." }));
  }

  function resultCards(message, { files: showFiles = true } = {}) {
    const found = replyResults(message, { cwd: workspace?.directory ?? conversation?.workingDirectory ?? "" });
    const cards = [];
    const card = (glyph, heading, detail, label, run) => el("div", { class: "result-card" },
      el("span", { class: "result-icon" }, icon(glyph)),
      el("div", { class: "result-text" }, el("strong", { text: heading }), detail ? el("span", { class: "muted", text: detail }) : null),
      label ? el("button", { class: "ghost", onclick: run }, label) : null);
    for (const note of found.notes) {
      const node = card("note", note.title ?? "Note", `${note.verb} · Note`, note.id ? "Open note" : null,
        () => bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`));
      if (note.id && !note.title) call("notes.get", { id: note.id }).then(full => { node.querySelector("strong").textContent = full?.title || "Note"; }).catch(() => {});
      cards.push(node);
    }
    for (const page of found.pages) cards.push(card("globe", page.title, page.url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60), "Open", () => bridge.openTab(page.url)));
    if (showFiles && found.files.length) cards.push(card("file", found.files.length === 1 ? found.files[0].name : `${found.files.length} files changed`,
      found.files.map(file => file.name).slice(0, 4).join(", "), "Show", () => showView("files")));
    if (found.arranged) cards.push(card("folder", "Sidebar reorganized", "Folders, icons and tab names", null));
    if (found.scheduled) cards.push(card("calendar", "Scheduled task", "Runs on its own; see Scheduled Tasks", "Open", () => bridge.openTab("about:lima?view=schedules")));
    if (!cards.length) return null;
    return el("section", { class: "result-cards", "aria-label": "What this reply changed" }, cards);
  }

  function edit(message, node) {
    const area = el("textarea", { rows: 3 });
    area.value = message.text;
    node.replaceChildren(area, el("div", { class: "row" },
      el("button", { class: "primary", onclick: async () => {
        const revision = eventRevision;
        try {
          const response = await call("chat.edit", { id: chatId, messageId: message.id, text: area.value });
          if (eventRevision === revision) conversation = response;
          draw();
        }
        catch (error) { node.append(el("p", { class: "error", text: errorText(error) })); }
      } }, "Resend"),
      el("button", { onclick: draw }, "Cancel")));
    area.focus();
  }

  // Task Progress: the Orchestrator's record for this workspace's latest
  // task: its state, helpers, dependencies, history and outcome.
  const TASK_STATES = {
    accepted: "Preparing your task…", planned: "Planned", queued: "Waiting for available capacity", waiting: "Waiting for dependencies",
    running: "Working", paused: "Work paused", blocked: "Needs you", verifying: "Verifying results…", completed: "Task completed",
    completed_with_warnings: "Done, with notes", failed: "Failed", canceled: "Stopped",
  };
  const TASK_DONE = new Set(["completed", "completed_with_warnings", "failed", "canceled"]);
  let progressRequest = 0;
  async function drawProgress() {
    if (signal.aborted) return;
    const owner = workspace?.parentID ?? workspace?.id;
    const request = ++progressRequest;
    const [records, subagents] = await Promise.all([
      owner ? call("task.list", { workspaceId: owner, limit: 1 }).catch(() => []) : Promise.resolve([]),
      call("agents.list", { chatID: chatId, providerOnly: true }).catch(() => []),
    ]);
    if (!records || signal.aborted || request !== progressRequest) return;
    const record = records[0];
    shownTaskID = record?.task.id;
    // The originating workspace celebrates its finished task (once).
    if (record) celebrateTask(character, record.task, record.children);
    if (!record) {
      progress.replaceChildren(trackedAgentProgress(subagents, conversation) ??
        el("p", { class: "muted", text: "Tasks you hand to this workspace from the Companion appear here, with their agents and results." }));
      return;
    }
    const { task, children } = record;
    const graph = providerGraphRecord(record, record.providerAgents ?? []);
    const events = task.events.slice(-12).reverse();
    const eventRows = items => el("ol", { class: "task-events" }, items.map(event => el("li", {},
      el("time", { text: new Date(event.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }),
      el("span", { text: event.message }))));
    const names = new Map(children.map(child => [child.id, child.title]));
    const control = (label, method) => el("button", { class: "ghost", onclick: async () => {
      try { await call(method, { id: task.id }); drawProgress(); } catch (error) { reportError(error); }
    } }, label);
    progress.replaceChildren(
      el("section", { class: "task-card", "data-state": task.state },
        el("div", { class: "row" }, el("strong", { class: "grow", text: task.title }), el("span", { class: "badge", text: TASK_STATES[task.state] ?? task.state })),
        task.context?.length ? el("p", { class: "muted", text: task.context.join(" · ") }) : null,
        task.attention && !task.attention.dismissed ? el("p", { class: "task-attention" }, el("strong", { text: task.attention.reason }), " ", task.attention.remedy) : null,
        task.outcome ? el("p", { class: "task-outcome", text: task.outcome }) : null,
        el("div", { class: "row" },
          !TASK_DONE.has(task.state) ? control("Stop Task", "task.cancel") : null,
          ["running", "waiting", "queued"].includes(task.state) ? control("Pause", "task.pause") : null,
          ["paused", "blocked", "failed"].includes(task.state) ? control(task.state === "paused" ? "Resume" : "Retry", "task.resume") : null,
          task.attention && !task.attention.dismissed ? control("Dismiss", "task.dismiss") : null)),
      graph.children.length ? el("h3", { text: "How the agents work together" }) : null,
      graph.children.length ? collaborationMap(graph, { onChanged: drawProgress, autonomous: conversation?.autonomous === true || helperAutonomous }) : null,
      children.length ? el("details", { class: "agent-list-details" }, el("summary", {}, "As a list"), el("ul", { class: "list" }, children.map(child => el("li", {
        class: child.conversationID ? "clickable" : "", title: child.objective,
        onclick: () => { if (child.conversationID) bridge.openTab(`about:lima?chat=${encodeURIComponent(child.conversationID)}`); },
      }, el("span", { class: "grow" }, el("strong", { text: child.title }),
          el("span", { class: "muted", text: ` · ${child.events.at(-1)?.message ?? ""}` }),
          child.dependsOn.length ? el("span", { class: "muted", text: ` · after ${child.dependsOn.map(id => names.get(id) ?? "another task").join(", ")}` }) : null),
        el("span", { class: "badge", text: TASK_STATES[child.state] ?? child.state }))))) : null,
      el("h3", { text: "Activity" }),
      eventRows(events.slice(0, 3)),
      events.length > 3 ? el("details", {}, el("summary", { text: "Earlier activity" }), eventRows(events.slice(3))) : null);
  }

  // Steps: every tool call, timestamped by its reply; nothing disappears.
  function drawSteps() {
    const stepList = JSON.stringify([visualActivity?.state, visualActivity?.label, conversation.messages.map(message => [message.id, message.status, message.tools])]);
    if (stepList === lastStepList) return;
    lastStepList = stepList;
    const rows = [];
    for (const message of conversation.messages) {
      if (message.role !== "assistant") continue;
      const time = new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
      visibleTools(message.tools ?? []).forEach((tool, i, tools) => {
        const current = message.status === "streaming" && visualActivity?.state === "working" && toolLabel(tool) === visualActivity.label && i === tools.length - 1;
        rows.push(el("li", { class: current ? "now" : message.status === "failed" ? "failed" : "" }, el("time", { text: time }), toolRow(tool, current)));
      });
    }
    stepsTab.replaceChildren(...counted("Activity", rows.length));
    steps.replaceChildren(...(rows.length ? rows.slice(-40) : [el("li", { class: "muted" }, el("time", { text: "" }), el("span", { text: "Tool calls appear here as the agent works." }))]));
    if (!compact && currentView === "steps") steps.lastElementChild?.scrollIntoView?.({ block: "nearest" });
  }

  async function drawWorkspaceModules() {
    if (compact || signal.aborted) return;
    refreshBranch();
    if (workspace) progressTab.hidden = false;
    const request = ++modulesRequest;
    const [all, chats, providerAgents] = await Promise.all([
      workspace ? call("workspace.list").catch(() => []) : Promise.resolve([]),
      workspace ? call("chat.list").catch(() => []) : Promise.resolve([]),
      call("agents.list", { chatID: chatId, providerOnly: true }).catch(() => []),
    ]);
    if (signal.aborted || request !== modulesRequest) return;
    const summaries = new Map(chats.map(chat => [chat.id, chat]));
    const helpers = workspace ? all.filter(w => w.parentID === workspace.id) : [];
    helperChats = new Set(helpers.map(helper => helper.conversationID));
    const count = helpers.length + providerAgents.length;
    if (providerAgents.length) progressTab.hidden = false;
    agentsTab.hidden = !count;
    agentsTab.replaceChildren(...counted("Agents", count));
    agents.replaceChildren(...helpers.map(h => {
      const summary = summaries.get(h.conversationID);
      const avatar = companion("agent-avatar", h.id);
      avatar.dataset.variant = summary?.mascot ?? "classic";
      return el("li", { class: "clickable", "data-agent-chat": h.conversationID,
        onclick: () => bridge.openTab(`about:lima?chat=${encodeURIComponent(h.conversationID)}`) },
        avatar, el("span", { class: "grow", text: h.name, title: h.task ?? "" }),
        h.browserTestURL ? el("span", { class: "muted", text: "Browser only" }) : null,
        el("span", { class: "badge" }));
    }), ...providerAgents.map(providerAgentListRow));
    paintAgents();
    if (!workspace) return;
    const entries = await call("fs.list", { path: workspace.directory }).catch(() => []);
    if (signal.aborted || request !== modulesRequest) return;
    filesTab.hidden = false;
    filesTab.replaceChildren(...counted("Files", entries.length));
    files.replaceChildren(...(entries.length ? entries.slice(0, 30).map(f => el("li", {}, icon(f.directory ? "folder" : "file"), el("span", { class: "grow", text: f.name })))
      : [el("li", { class: "muted", text: "Empty folder" })]));
  }

  function paintAgents() {
    for (const row of agents.querySelectorAll("[data-agent-chat]")) {
      const activity = helperVisuals[row.dataset.agentChat];
      setCompanionState(row.firstElementChild, activity?.motion ?? "idle");
      const badge = row.lastElementChild;
      badge.textContent = activity?.label ?? "Ready";
      badge.className = "badge " + ({ working: "warn", complete: "ok", failed: "bad", blocked: "bad" }[activity?.state] ?? "");
    }
  }

  /** A task that needs the user says what to do next, with the button that does it. */
  function attentionActions(next) {
    const attention = next.notice;
    if (!attention || !next.taskId) return [];
    const task = method => async () => {
      try { await call(method, { id: next.taskId }); } catch (error) { reportError(error); }
    };
    const primary = {
      retry: el("button", { class: "ghost", onclick: task("task.resume") }, "Retry"),
      resume: el("button", { class: "ghost", onclick: task("task.resume") }, "Resume"),
      settings: el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?view=integrations&section=agents") }, "Open Settings"),
      review: el("button", { class: "ghost", onclick: () => showView("progress") }, "Review Task"),
    }[attention.action];
    return [el("span", { class: "attention-remedy", text: attention.remedy }), primary,
      attention.needsUser ? el("button", { class: "ghost", onclick: task("task.cancel") }, "Stop Task") : null,
      el("button", { class: "ghost", onclick: task("task.dismiss") }, "Dismiss")];
  }

  function paintNow() {
    if (signal.aborted) return;
    const reply = runningReply() ?? conversation?.messages.findLast(item => item.role === "assistant");
    const next = requestError ? { ...failureActivity(requestError, loaded ? (sendFailed ? "Message not sent" : "Request failed") : "Conversation unavailable"),
        ...(sendFailed ? { label: "Message not sent" } : {}) }
      : !loaded ? { state: "starting", label: "Opening conversation", icon: "notebook", motion: "think" }
      : pendingRequest && !runningReply() ? { state: "starting", label: "Sending request", icon: "send", motion: "think" }
      : (visualActivity ?? { state: "idle", label: "Ready", motion: "idle" });
    // The strip above the composer speaks only while something's happening
    // (or went wrong); a finished reply already says what it did.
    activity.update(["idle", "complete"].includes(next.state) ? { ...next, lastResult: undefined } : next);
    activity.node.hidden = ["idle", "complete"].includes(next.state) && !requestError;
    setCompanionState(character, next.motion ?? "idle", next.label);
    const working = ["starting", "working"].includes(next.state);
    if (chatTab.hasAttribute("data-working") !== working) {
      chatTab.toggleAttribute("data-working", working);
      chatTab.replaceChildren(...(working ? [el("i", { class: "live" }), "Chat · working"] : ["Chat"]));
    }
    const folderError = requestError ?? reply?.error;
    recovery.replaceChildren(
      !loaded && requestError ? el("button", { class: "ghost", onclick: () => loadConversation() }, "Retry") : null,
      loaded && sendFailed && requestError ? el("button", { class: "ghost", onclick: () => send() }, "Retry Message") : null,
      isFolderPermissionError(folderError) ? filesPrivacyButton(reportError) : null,
      ...(!requestError ? attentionActions(next) : []));
    recovery.hidden = !recovery.childElementCount;
  }

  const unsubscribe = onEvent(message => {
    const data = message.data;
    if (message.event === "chat.autonomy") {
      if (data?.id === chatId) call("chat.get", { id: chatId }).then(next => { conversation = next; draw(); }).catch(() => {});
      else if (workspace?.parentID) refreshInherited();
    }
    if (message.event === "workspace.permissionsChanged") refreshPermissions();
    if (message.event === "agents.updated" && (data?.chatID === chatId || currentView === "progress")) {
      if (data?.chatID === chatId) drawWorkspaceModules();
      if (currentView === "progress") drawProgress();
    }
    if (message.event === "task.updated" && workspace && (data?.workspaceID === (workspace.parentID ?? workspace.id) ||
        (!!shownTaskID && (data?.id === shownTaskID || data?.parentID === shownTaskID)))) {
      if (currentView === "progress") drawProgress();
      return;
    }
    if (message.event === "integrations.setup.updated" && data?.phase === "done" && conversation) {
      controls.refresh(conversation, false).then(draw);
    }
    if (message.event === "chat.delta" && data.conversationId === chatId) {
      const target = conversation?.messages.find(m => m.id === data.messageId);
      if (target) {
        eventRevision++;
        target.text += data.text;
        markTextLive();
        if (!deltaPaint) deltaPaint = requestAnimationFrame(() => {
          deltaPaint = 0;
          const body = messageElements.get(target.id)?.querySelector(".typing");
          if (!body) return;
          const atBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 60;
          body.replaceChildren(...markdown(target.text, { onTaskToggle: () => {}, breaks: true, taskReports: true }).childNodes);
          if (atBottom) messages.scrollTop = messages.scrollHeight;
        });
      }
    } else if (message.event === "chat.updated" && data.id === chatId && Array.isArray(data.messages)) {
      eventRevision++;
      const previous = runningReply();
      conversation = data;
      const running = runningReply();
      if (previous?.id !== running?.id) requestError = undefined;
      draw();
      // A reply just finished: render the stored final text, as a reload
      // would, in case a streamed chunk arrived out of order.
      if (previous && previous.id !== running?.id) {
        const revision = eventRevision;
        call("chat.get", { id: chatId }).then(fresh => {
          if (signal.aborted || revision !== eventRevision || !fresh) return;
          settledMessages.delete(previous.id);
          conversation = fresh;
          draw();
        }).catch(() => {});
      }
    } else if (message.event === "chat.updated" && helperChats.has(data.id)) {
      const avatar = [...agents.children].find(row => row.dataset.agentChat === data.id)?.firstElementChild;
      if (avatar) avatar.dataset.variant = data.mascot ?? "classic";
    } else if (message.event === "workspace.updated" && data.id === workspace?.id) {
      workspace = data; draw(); drawWorkspaceModules(); refreshPermissions();
    } else if (workspace && ["workspace.created", "workspace.deleted"].includes(message.event)) {
      drawWorkspaceModules();
    } else if (workspace && message.event === "terminal.command") {
      drawWorkspaceModules();
    }
  });

  const unwatch = watchVisualActivity(snapshot => snapshot.chats[chatId], activity => {
    visualActivity = activity;
    paintNow();
    if (conversation) drawSteps();
  });
  const unwatchAgents = watchVisualActivity(snapshot => snapshot.chats, chats => { helperVisuals = chats; paintAgents(); });
  signal.addEventListener("abort", () => {
    unwatch();
    unwatchAgents();
    unsubscribe();
    cancelAnimationFrame(deltaPaint);
  }, { once: true });

  async function loadConversation(initial) {
    requestError = undefined;
    paintNow();
    try {
      await watching;
      if (signal.aborted) return;
      if (!conversation) {
        const opened = await (initial ?? call("chat.get", { id: chatId }));
        conversation ??= opened;
      }
      if (conversation.workspaceID) { workspace = await call("workspace.get", { id: conversation.workspaceID }); refreshInherited(); }
      // The workspace's own mascot (or this chat's, outside a workspace).
      setCompanionSeed(character, conversation.workspaceID ?? conversation.id);
    } catch (error) {
      reportError(error);
      return;
    }
    if (signal.aborted) return;
    loaded = true;
    draw();
    drawWorkspaceModules();
      refreshPermissions();
    controls.show(conversation, false).then(draw);
    if (workspace?.browserTestURL) controls.provider.disabled = true;
    autosize();
    input.focus();
  }
  loadConversation(initialChat);
}

/** about:lima?view=media: one image an agent saw, full size (opened in Glance). */
export async function renderMedia(app, chatId, mediaId) {
  setPage("Screenshot", "image");
  const img = el("img", { class: "media-full", alt: "Image from an agent step" });
  const status = el("p", { class: "muted", text: "Loading…" });
  app.replaceChildren(el("div", { class: "media-page" }, img, status));
  try {
    img.src = await mediaURL(chatId, mediaId);
    status.remove();
  } catch (error) { status.textContent = errorText(error); }
}
