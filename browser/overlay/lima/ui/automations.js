/* Settings → Integrations → Automations: a plain list, and an editor sheet
 * for one automation. The sheet picks a trigger, then steps from a menu;
 * Run Once runs them (for real) and shows what each step did, then Save
 * keeps it. ui/automations.sys.mjs names everything; LimaAutomations runs it. */
import { bridge, call, el, errorText, icon, onEvent, relativeTime } from "./lib.js";
import { buildSchemaForm } from "./schema-form.sys.mjs";
import {
  DAILY_NOTE_TEMPLATE, DAILY_NOTE_TITLE, STEP, STEP_TYPES, TRIGGERS, automationSummary, exportAutomation, problem, recordedSteps,
  shortcutFrom, triggerSummary, webAddress,
} from "./automations.sys.mjs";

const DAYS = [[1, "S", "Sunday"], [2, "M", "Monday"], [3, "T", "Tuesday"], [4, "W", "Wednesday"], [5, "T", "Thursday"], [6, "F", "Friday"], [7, "S", "Saturday"]];
const uid = () => crypto.randomUUID();
const stepsKey = automation => JSON.stringify(automation.steps ?? []);

function download(name, text) {
  const link = el("a", { href: URL.createObjectURL(new Blob([text], { type: "application/json" })), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function automationSettings() {
  const root = el("div", { class: "automations" });
  const list = el("ul", { class: "list automation-list", "aria-label": "Automations" });
  const status = el("p", { class: "muted", role: "status" });
  let automations = [];
  root.append(
    el("p", { class: "muted", text: "Steps Lima runs for you, from ⌘K, a shortcut, a time of day or when Lima opens. They run only while Lima is open." }),
    list,
    el("div", { class: "row" }, el("button", { type: "button", onclick: () => openEditor(null) }, icon("plus"), "New Automation")),
    status);

  async function refresh() {
    automations = await call("automation.list");
    list.replaceChildren(...automations.map(automation => {
      const last = automation.runs?.at(-1);
      return el("li", { class: "clickable", "data-automation": automation.id, tabindex: "0", role: "button",
        onclick: () => openEditor(automation), onkeydown: event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openEditor(automation); } } },
        icon("bolt"),
        el("span", { class: "grow" }, el("strong", { text: automation.title }),
          el("span", { class: "muted", text: ` · ${triggerSummary(automation.trigger)} · ${automationSummary(automation)}` })),
        automation.cantRun ? el("span", { class: "badge bad", text: "Can't run" })
          : last && !last.ok ? el("span", { class: "badge bad", title: last.error ?? "", text: `Stopped at step ${last.failedStep ?? "?"}` })
            : last ? el("span", { class: "muted", text: relativeTime(last.at) }) : null);
    }));
    if (!automations.length) list.append(el("li", { class: "muted", text: "No automations yet." }));
    return automations;
  }

  function openEditor(saved) {
    const editor = automationEditor(saved, { onSaved: () => refresh().catch(() => {}) });
    document.body.append(editor);
    editor.showModal();
  }

  const off = onEvent(message => { if (message.event === "automation.changed") refresh().catch(() => {}); });
  window.addEventListener("pagehide", off, { once: true });
  refresh().then(all => {
    const params = new URLSearchParams(location.search);
    const wanted = params.get("automation") ?? (params.get("view") === "automations" ? params.get("id") : null);
    if (wanted === "new") openEditor(null);
    else if (wanted) { const found = all.find(item => item.id === wanted); if (found) openEditor(found); }
    if (wanted) root.closest(".card")?.scrollIntoView({ block: "start" });
  }).catch(error => { status.textContent = errorText(error); });
  return root;
}

/** The editor sheet: a <dialog> with the name, the trigger, the steps,
 * what the last Run Once did, and Save. */
function automationEditor(saved, { onSaved }) {
  const automation = structuredClone(saved ?? { id: uid(), title: "", trigger: { kind: "command" }, steps: [], enabled: true });
  const legacy = !!automation.cantRun;
  let previewed = saved && !legacy ? stepsKey(saved) : null;
  let running = false;
  const dialog = el("dialog", { class: "automation-sheet", "aria-label": saved ? `Edit ${saved.title}` : "New automation" });
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });

  const title = el("input", { type: "text", class: "automation-name", placeholder: "Name, as it appears in ⌘K", value: automation.title,
    "aria-label": "Name", maxlength: 120, oninput: () => { automation.title = title.value; check(); } });
  const message = el("p", { class: "automation-message", role: "status" });
  const results = el("ol", { class: "automation-results", hidden: true, "aria-label": "What each step did" });
  const steps = el("ol", { class: "automation-steps" });
  const trigger = el("div", { class: "automation-trigger" });
  const save = el("button", { type: "button", class: "primary", text: "Save", onclick: () => doSave() });
  const runOnce = el("button", { type: "button", text: "Run Once", onclick: () => preview() });

  // MARK: Trigger

  function paintTrigger() {
    const kind = automation.trigger?.kind ?? "command";
    const choose = el("select", { "aria-label": "When it runs", onchange: () => {
      automation.trigger = { kind: choose.value };
      if (choose.value === "time") automation.trigger = { kind: "time", time: 9 * 60, days: [] };
      paintTrigger();
      check();
    } }, TRIGGERS.map(item => el("option", { value: item.kind, text: item.title, selected: item.kind === kind })));
    const extra = [];
    if (kind === "shortcut") {
      const hint = el("span", { class: "muted" });
      const field = el("input", { type: "text", readonly: true, class: "automation-shortcut", placeholder: "Press a shortcut",
        value: automation.trigger.shortcut ?? "", "aria-label": "Shortcut",
        onkeydown: async event => {
          if (event.key === "Tab" || event.key === "Escape") return;
          event.preventDefault();
          if (event.key === "Backspace" || event.key === "Delete") { automation.trigger.shortcut = ""; field.value = ""; check(); return; }
          const pressed = shortcutFrom(event);
          if (!pressed) return;
          if (pressed.error) { hint.textContent = pressed.error; return; }
          const owner = await bridge.browser("automationShortcut", { shortcut: pressed.label, id: automation.id }).catch(() => null);
          if (owner) { hint.textContent = `${pressed.label} is already used by ${owner}.`; return; }
          automation.trigger.shortcut = pressed.label;
          field.value = pressed.label;
          hint.textContent = "";
          check();
        } });
      extra.push(field, hint);
    } else if (kind === "time") {
      const minutes = automation.trigger.time ?? 540;
      const time = el("input", { type: "time", "aria-label": "Time", value: `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`,
        onchange: () => { const [h, m] = time.value.split(":").map(Number); automation.trigger.time = h * 60 + m; check(); } });
      const days = el("span", { class: "automation-days", role: "group", "aria-label": "Days (none means every day)" }, DAYS.map(([day, letter, name]) => {
        const on = () => (automation.trigger.days ?? []).includes(day);
        const button = el("button", { type: "button", class: "ghost", title: name, "aria-label": name, "aria-pressed": String(on()), text: letter,
          onclick: () => {
            const set = new Set(automation.trigger.days ?? []);
            if (set.has(day)) set.delete(day); else set.add(day);
            automation.trigger.days = [...set].sort();
            button.setAttribute("aria-pressed", String(on()));
            check();
          } });
        return button;
      }));
      extra.push(time, days, el("span", { class: "muted", text: "Only while Lima is open" }));
    } else if (kind === "launch") extra.push(el("span", { class: "muted", text: "Once, a few seconds after Lima opens" }));
    else extra.push(el("span", { class: "muted", text: "Type its name in ⌘K" }));
    trigger.replaceChildren(el("label", { class: "row" }, el("span", { text: "Runs" }), choose), el("div", { class: "row" }, ...extra));
  }

  // MARK: Steps

  function fieldsFor(step) {
    switch (step.type) {
      case "openURLs": {
        const area = el("textarea", { rows: Math.min(6, Math.max(2, (step.urls?.length ?? 0) + 1)), placeholder: "One address per line, like example.com",
          "aria-label": "Addresses", text: (step.urls ?? []).join("\n"),
          oninput: () => { step.urls = area.value.split("\n").map(line => line.trim()).filter(Boolean); check(); },
          onchange: () => { step.urls = (step.urls ?? []).map(webAddress); area.value = step.urls.join("\n"); check(); } });
        return [area];
      }
      case "openFolder": {
        const listId = `automation-folders-${step.id}`;
        const input = el("input", { type: "text", list: listId, placeholder: "Folder name", value: step.folder ?? "", "aria-label": "Folder",
          oninput: () => { step.folder = input.value; check(); } });
        const options = el("datalist", { id: listId });
        bridge.browser("automationFolders", {}).then(names => options.replaceChildren(...names.map(name => el("option", { value: name })))).catch(() => {});
        return [input, options];
      }
      case "dailyNote": {
        const name = el("input", { type: "text", placeholder: DAILY_NOTE_TITLE, value: step.title ?? "", "aria-label": "Note title",
          oninput: () => { step.title = name.value || undefined; check(); } });
        const body = el("textarea", { rows: 3, "aria-label": "Template", text: step.template ?? DAILY_NOTE_TEMPLATE,
          oninput: () => { step.template = body.value; check(); } });
        return [el("details", {}, el("summary", { text: "Title and template" }), el("label", {}, "Title", name), el("label", {}, "Template", body),
          el("small", { class: "muted", text: "{date}, {weekday} and {time} fill in. It opens today's note if there's one already." }))];
      }
      case "mcpTool": return [toolPicker(step)];
      case "copy": {
        const text = el("input", { type: "text", placeholder: "{result}", value: step.template ?? "", "aria-label": "What to copy",
          oninput: () => { step.template = text.value || undefined; check(); } });
        return [el("details", {}, el("summary", { text: "What to copy" }), text, el("small", { class: "muted", text: "{result} is what the step before returned." }))];
      }
      default: return [el("small", { class: "muted", text: STEP[step.type]?.description ?? "" })];
    }
  }

  /** A connected app's tool, with its inputs as the same plain form ⌘K shows. */
  function toolPicker(step) {
    const root = el("div", { class: "automation-tool" });
    const connections = el("select", { "aria-label": "Connected app" }, el("option", { value: "", text: "Choose an app…" }));
    const tools = el("select", { "aria-label": "Tool", hidden: true });
    const inputs = el("div", {});
    const note = el("small", { class: "muted" });
    root.append(el("div", { class: "row" }, connections, tools), inputs, note);
    let catalog = [];
    const showForm = () => {
      const tool = catalog.find(item => item.name === tools.value);
      step.tool = tools.value || undefined;
      inputs.replaceChildren();
      if (!tool) { check(); return; }
      const form = buildSchemaForm(document, tool.inputSchema ?? { type: "object", properties: {} },
        { values: step.arguments ?? {}, idPrefix: `automation-${step.id}` });
      const read = () => { try { step.arguments = form.read(); } catch {} check(); };
      form.node.addEventListener("input", read);
      form.node.addEventListener("change", read);
      inputs.append(form.node);
      read();
    };
    const loadTools = async () => {
      step.connection = connections.value || undefined;
      tools.hidden = true;
      inputs.replaceChildren();
      if (!connections.value) { check(); return; }
      note.textContent = "Loading its tools…";
      try {
        const result = await call("mcp.connection.inspect", { id: connections.value, requestId: uid() });
        catalog = result.tools ?? [];
        tools.replaceChildren(el("option", { value: "", text: "Choose a tool…" }),
          ...catalog.map(tool => el("option", { value: tool.name, text: tool.title || tool.name, selected: tool.name === step.tool })));
        tools.hidden = false;
        note.textContent = "It runs with the access you already gave this app.";
        showForm();
      } catch (error) { note.textContent = errorText(error); }
    };
    connections.onchange = () => { step.tool = undefined; step.arguments = undefined; loadTools(); };
    tools.onchange = () => { step.arguments = undefined; showForm(); };
    call("mcp.connection.list").then(found => {
      if (!found.length) { note.textContent = "Connect an app in MCP Connections above to use its tools."; connections.disabled = true; return; }
      connections.append(...found.map(connection => el("option", { value: connection.id, text: connection.name, selected: connection.id === step.connection })));
      if (step.connection) loadTools();
    }).catch(error => { note.textContent = errorText(error); });
    return root;
  }

  function paintSteps() {
    steps.replaceChildren(...automation.steps.map((step, index) => {
      const move = delta => () => {
        const [item] = automation.steps.splice(index, 1);
        automation.steps.splice(Math.max(0, Math.min(automation.steps.length, index + delta)), 0, item);
        paintSteps();
        check();
      };
      return el("li", { class: "automation-step", "data-type": step.type },
        el("span", { class: "automation-step-icon" }, icon(STEP[step.type]?.icon ?? "bolt")),
        el("div", { class: "automation-step-main" }, el("strong", { text: `${index + 1}. ${STEP[step.type]?.title ?? step.type}` }), ...fieldsFor(step)),
        el("span", { class: "automation-step-actions" },
          el("button", { type: "button", class: "ghost icon-only", "aria-label": "Move up", disabled: index === 0, onclick: move(-1) }, "↑"),
          el("button", { type: "button", class: "ghost icon-only", "aria-label": "Move down", disabled: index === automation.steps.length - 1, onclick: move(1) }, "↓"),
          el("button", { type: "button", class: "ghost icon-only", "aria-label": `Remove step ${index + 1}`, onclick: () => { automation.steps.splice(index, 1); paintSteps(); check(); } }, "×")));
    }));
  }

  const add = el("select", { "aria-label": "Add a step", class: "automation-add", onchange: () => {
    if (!add.value) return;
    const step = { id: uid(), type: add.value };
    if (step.type === "openURLs") step.urls = [];
    automation.steps.push(step);
    add.value = "";
    paintSteps();
    check();
    steps.lastElementChild?.querySelector("textarea, input, select")?.focus();
  } }, el("option", { value: "", text: "Add a step…" }), STEP_TYPES.map(item => el("option", { value: item.type, text: item.title })));

  // MARK: Run once, save

  function check() {
    const issue = problem({ ...automation, title: automation.title || "untitled" });
    const fresh = previewed === stepsKey(automation);
    save.disabled = legacy || running || !!problem(automation) || !fresh;
    runOnce.disabled = legacy || running || !!issue;
    if (running) return;
    message.dataset.tone = "";
    message.textContent = legacy ? automation.cantRun : issue ?? (fresh ? "" : "Run it once to see what each step does, then save.");
  }

  async function preview() {
    if (running) return;
    running = true;
    check();
    message.textContent = "Running…";
    results.hidden = true;
    const ran = stepsKey(automation);
    try {
      const outcome = await bridge.browser("automationRun", { automation: { ...automation, title: automation.title || "Untitled" } });
      results.replaceChildren(...outcome.steps.map(step => el("li", { "data-ok": String(step.ok) },
        icon(step.ok ? "check" : "close"), el("span", {}, el("strong", { text: `${step.index}. ${step.title}` }), ` ${step.detail}`))));
      results.hidden = false;
      if (outcome.ok) previewed = ran;
      running = false;
      check();
      message.dataset.tone = outcome.ok ? "ok" : "bad";
      message.textContent = outcome.ok ? (problem(automation) ?? "Every step worked. Save it to keep it.")
        : `Step ${outcome.failedStep} stopped: ${outcome.error}`;
    } catch (error) {
      running = false;
      check();
      message.dataset.tone = "bad";
      message.textContent = errorText(error);
    }
  }

  async function doSave() {
    const issue = problem(automation);
    if (issue) { message.textContent = issue; return; }
    try {
      await call("automation.save", { automation: { ...automation, title: automation.title.trim(), createdAt: automation.createdAt ?? Date.now(), updatedAt: Date.now() } });
      onSaved();
      close();
    } catch (error) { message.dataset.tone = "bad"; message.textContent = errorText(error); }
  }

  const exportButton = el("button", { type: "button", class: "ghost", text: "Export", onclick: () =>
    download(`${(automation.title || "automation").replace(/[^\w -]+/g, "").trim() || "automation"}.json`, exportAutomation(automation)) });
  const remove = saved ? el("button", { type: "button", class: "ghost danger", text: "Delete", onclick: async () => {
    if (!confirm(`Delete “${saved.title}”?`)) return;
    try { await call("automation.delete", { id: saved.id }); onSaved(); close(); } catch (error) { message.textContent = errorText(error); }
  } }) : null;

  const body = legacy
    ? [el("p", { class: "muted", text: "Recorded with Teach Lima. These steps are kept so you can read and export them." }),
      el("ol", { class: "automation-recorded" }, recordedSteps(automation).map(label => el("li", { text: label })))]
    : [trigger, steps, add];
  dialog.append(
    el("header", { class: "automation-sheet-head" }, title),
    ...body,
    results,
    message,
    el("footer", { class: "automation-sheet-foot" }, remove, exportButton, el("span", { class: "grow" }),
      el("button", { type: "button", class: "ghost", text: "Cancel", onclick: close }), legacy ? null : runOnce, legacy ? null : save));
  if (legacy) title.readOnly = true;
  paintTrigger();
  paintSteps();
  check();
  queueMicrotask(() => (automation.title ? null : title)?.focus());
  return dialog;
}

