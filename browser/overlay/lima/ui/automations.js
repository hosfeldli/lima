/* Automations, a tool of its own (about:lima?view=automations, from Lima
 * Search, Tools and the sidebar's More menu): what's coming up, the list
 * (each with an on/off switch and its last run), a few starting points, and
 * a sheet for one automation.
 *
 * Creating one is a walkthrough (WALKTHROUGH in automations.sys.mjs): when it
 * runs, what it does, then a review where you name it, see what it would do
 * now, Try it (for real) and Save. Opening a saved one starts at the review,
 * which links back to each page. ⌘Return goes on (or saves on the review),
 * ⌥↑ and ⌥↓ move the step you're in, Esc closes. Settings → Integrations
 * keeps Download rules and a link here. ui/automations.sys.mjs names
 * everything; LimaAutomations runs it. */
import { bar, bridge, call, el, errorText, icon, onEvent, relativeTime, setPage } from "./lib.js";
import { buildSchemaForm } from "./schema-form.sys.mjs";
import { declaredFunctions, scriptBlocks } from "./note-scripts.sys.mjs";
import {
  DAILY_NOTE_TEMPLATE, DAILY_NOTE_TITLE, STEP, STEP_TYPES, TRIGGERS, automationSentence, automationSummary, clockTime, conditionSummary, dateText, exportAutomation,
  actionSummary, pageProblem, problem, recordedSteps, shortcutFrom, siteKey, targetName, triggerSummary, upcoming, walkthroughPages, webAddress,
} from "./automations.sys.mjs";
import { FILE_TYPES, ruleSite, ruleSummary } from "./download-rules.sys.mjs";

/** Settings → Integrations → Download rules: finished downloads move to a
 * folder you pick, by kind of file or the site they came from. */
export function downloadRuleSettings() {
  const list = el("ul", { class: "list download-rules", "aria-label": "Download rules" });
  const status = el("p", { class: "muted", role: "status" });
  const rules = (action, data = {}) => bridge.browser("downloadRules", { action, ...data });
  const paint = found => {
    list.replaceChildren(...found.map(rule => el("li", { "data-rule": rule.id },
      icon(rule.kind === "site" ? "web" : "folder"), el("span", { class: "grow", text: ruleSummary(rule), title: rule.folder }),
      el("button", { type: "button", class: "ghost icon-only", "aria-label": `Remove ${ruleSummary(rule)}`, title: "Remove this rule",
        onclick: async () => { try { paint(await rules("remove", { id: rule.id })); } catch (error) { status.textContent = errorText(error); } } }, icon("close")))));
    if (!found.length) list.replaceChildren(el("li", { class: "muted", text: "No rules. Downloads stay where macOS puts them." }));
  };
  const kind = el("select", { "aria-label": "Move downloads that are", onchange: () => { site.hidden = kind.value !== "site"; } },
    FILE_TYPES.map(type => el("option", { value: type.id, text: type.title })), el("option", { value: "site", text: "From a site…" }));
  const site = el("input", { type: "text", placeholder: "github.com", "aria-label": "Site", hidden: true });
  const add = el("button", { type: "button", class: "ghost", onclick: async () => {
    const isSite = kind.value === "site";
    if (isSite && !ruleSite(site.value)) { status.textContent = "Type a site, like github.com."; return; }
    const folder = await rules("pickFolder").catch(() => null);
    if (!folder) return;
    try {
      paint(await rules("add", { kind: isSite ? "site" : "type", match: isSite ? site.value : kind.value, folder }));
      status.textContent = "Saved. The next download that fits moves there, with Undo.";
      site.value = "";
    } catch (error) { status.textContent = errorText(error); }
  } }, "Choose Folder…");
  rules("list").then(paint).catch(error => { status.textContent = errorText(error); });
  return el("div", { class: "download-rule-settings" },
    el("p", { class: "muted", text: "When a download finishes, the first rule that fits moves it to the folder you chose. A notice says where, with Undo. Private windows' downloads stay put." }),
    list, el("div", { class: "row" }, el("span", { class: "muted", text: "Move" }), kind, site, el("span", { class: "muted", text: "to" }), add), status);
}

const DAYS = [[1, "S", "Sunday"], [2, "M", "Monday"], [3, "T", "Tuesday"], [4, "W", "Wednesday"], [5, "T", "Thursday"], [6, "F", "Friday"], [7, "S", "Saturday"]];
const EVERY = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720];
const TRIGGER_NAMES = { command: "⌘K", shortcut: "shortcut", time: "schedule", interval: "schedule", date: "schedule", launch: "Lima opening",
  wake: "coming back", site: "site", toolbar: "address bar", preview: "Try", retry: "Retry", shortcuts: "Shortcuts" };
const uid = () => crypto.randomUUID();

/** Starting points: a name, when, and steps, ready to adjust and save. */
const TEMPLATES = [
  { title: "Start my day", icon: "sun", trigger: { kind: "time", time: 9 * 60, days: [2, 3, 4, 5, 6] },
    steps: [{ type: "openToday" }, { type: "dailyNote" }] },
  { title: "Wrap up", icon: "archive", trigger: { kind: "time", time: 17 * 60 + 30, days: [2, 3, 4, 5, 6] },
    steps: [{ type: "saveTabs", title: "Open at the end of {date}" }, { type: "clearAll" }] },
  { title: "Stretch", icon: "bell", trigger: { kind: "interval", every: 60, days: [2, 3, 4, 5, 6] },
    steps: [{ type: "notify", title: "Time to stand up and stretch" }] },
  { title: "Back at my desk", icon: "bolt", trigger: { kind: "wake" }, steps: [{ type: "cleanup" }] },
  { title: "Archive on Fridays", icon: "archive", trigger: { kind: "time", time: 18 * 60, days: [6] },
    steps: [{ type: "archiveFolder", folder: "" }] },
];

function download(name, text) {
  const link = el("a", { href: URL.createObjectURL(new Blob([text], { type: "application/json" })), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** "in 12 min", "in 3 h", "tomorrow at 9:00 AM". */
function untilText(at, now = Date.now()) {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes < 1) return "in a moment";
  if (minutes < 60) return `in ${minutes} min`;
  const date = new Date(at), today = new Date(now);
  const time = clockTime(date.getHours() * 60 + date.getMinutes());
  if (date.toDateString() === today.toDateString()) return `today at ${time}`;
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return dateText(at);
}

const runWords = run => run.skipped ? `Skipped: ${run.skipped.replace(/^Only/, "only")}` : run.ok ? `Ran ${run.stepsDone === 1 ? "1 step" : `${run.stepsDone} steps`}`
  : `Stopped at step ${run.failedStep ?? "?"}${run.error ? `: ${run.error}` : ""}`;

/** about:lima?view=automations: the Automations tool. Old Settings links
 * (view=integrations&section=automations, view=schedules) land here too. */
export function renderAutomations(app) {
  setPage("Automations", "bolt");
  app.replaceChildren(bar("Automations"), el("main", { class: "page narrow automations-page" }, automationList()));
}

/** Settings → Integrations: where Automations went. */
export function automationsLink() {
  return el("div", { class: "settings-link-row" },
    el("span", {}, el("strong", { text: "Automations" }),
      el("small", { class: "muted", text: "Steps Lima runs for you, from ⌘K, a shortcut, a schedule or a site. They're a tool of their own now." })),
    el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?view=automations") }, "Open Automations"));
}

export function automationList() {
  const root = el("div", { class: "automations" });
  const coming = el("section", { class: "automation-coming", "aria-label": "Coming up", hidden: true });
  const list = el("ul", { class: "list automation-list", "aria-label": "Automations" });
  const status = el("p", { class: "muted", role: "status" });
  let automations = [];
  root.append(
    el("p", { class: "muted", text: "Steps Lima runs for you: from ⌘K, a shortcut, a schedule, a site you open, or when you come back to your Mac. Schedules run only while Lima is open; a time missed while it's closed is skipped." }),
    coming,
    list,
    el("div", { class: "row automation-new" },
      el("button", { type: "button", class: "primary", onclick: () => openEditor(null) }, icon("plus"), "New Automation"),
      el("button", { type: "button", class: "ghost automation-teach", title: "Do it once in Lima, and Lima writes the steps",
        onclick: async () => { try { await bridge.browser("teachStart", {}); status.textContent = "Teaching Lima: go to another tab, do it once, then press Done at the top of the window."; } catch (error) { status.textContent = errorText(error); } } },
        icon("bolt"), "Teach Lima…"),
      el("span", { class: "muted", text: "or start from" }),
      TEMPLATES.map(template => el("button", { type: "button", class: "ghost", onclick: () => openEditor(null, template) }, icon(template.icon), template.title))),
    status);

  function paintComing() {
    const next = upcoming(automations).slice(0, 4);
    coming.hidden = !next.length;
    coming.replaceChildren(el("h3", { class: "automation-subhead", text: "Coming up" }),
      el("ol", { class: "automation-coming-list" }, next.map(({ automation, at }) => el("li", {},
        el("time", { datetime: at.toISOString(), text: untilText(+at) }),
        el("span", { class: "grow", text: automation.title }),
        el("span", { class: "muted", text: triggerSummary(automation.trigger) })))));
  }

  async function setEnabled(automation, enabled) {
    try {
      await call("automation.save", { automation: { ...automation, enabled } });
    } catch (error) { status.textContent = errorText(error); }
  }

  async function refresh() {
    automations = await call("automation.list");
    list.replaceChildren(...automations.map(automation => {
      const last = automation.runs?.at(-1);
      const on = el("label", { class: "appearance-checkbox automation-switch", title: automation.enabled === false ? "Off" : "On",
        onclick: event => event.stopPropagation(), onkeydown: event => event.stopPropagation() },
        el("input", { type: "checkbox", checked: automation.enabled !== false && !automation.cantRun, disabled: !!automation.cantRun,
          "aria-label": `${automation.title} is on`, onchange: event => setEnabled(automation, event.target.checked) }));
      return el("li", { class: "clickable", "data-automation": automation.id, "data-off": String(automation.enabled === false), tabindex: "0", role: "button",
        onclick: () => openEditor(automation), onkeydown: event => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openEditor(automation); }
        } },
        icon(automation.trigger?.kind === "site" ? "web" : ["time", "interval", "date"].includes(automation.trigger?.kind) ? "clock" : "bolt"),
        el("span", { class: "grow" }, el("strong", { text: automation.title }),
          el("span", { class: "muted", text: ` · ${triggerSummary(automation.trigger)}${automation.conditions ? ` (${conditionSummary(automation.conditions).replace(/^Only/, "only")})` : ""} · ${automationSummary(automation)}` })),
        automation.cantRun ? el("span", { class: "badge bad", text: "Can't run" })
          : last && !last.ok ? el("span", { class: "badge bad", title: last.error ?? "", text: `Stopped at step ${last.failedStep ?? "?"}` })
            : last ? el("span", { class: "muted", title: new Date(last.at).toLocaleString(), text: relativeTime(last.at) }) : null,
        on);
    }));
    if (!automations.length) list.append(el("li", { class: "muted", text: "No automations yet." }));
    paintComing();
    return automations;
  }

  function openEditor(saved, template = null, page = null) {
    const editor = automationEditor(saved, { template, page, onSaved: () => refresh().catch(() => {}) });
    document.body.append(editor);
    editor.showModal();
  }

  const off = onEvent(message => { if (message.event === "automation.changed") refresh().catch(() => {}); });
  window.addEventListener("pagehide", off, { once: true });
  // "in 12 min" stays true while the page is open.
  const tick = setInterval(paintComing, 30_000);
  window.addEventListener("pagehide", () => clearInterval(tick), { once: true });
  refresh().then(all => {
    const params = new URLSearchParams(location.search);
    const wanted = params.get("automation") ?? (params.get("view") === "automations" ? params.get("id") : null);
    const site = params.get("site");
    // A site automation from ⌘K already knows when it runs: start at its steps.
    if (wanted === "new" && params.get("taught")) {
      // What you just taught: choose when it runs first, then check the steps.
      bridge.browser("teachDraft", {}).then(draft => { if (draft?.steps?.length) openEditor(null, draft, "trigger"); }).catch(() => {});
    } else if (wanted === "new") openEditor(null, site ? { title: "", trigger: { kind: "site", sites: [site] }, steps: [] } : null, site ? "steps" : null);
    else if (wanted) { const found = all.find(item => item.id === wanted); if (found) openEditor(found); }
  }).catch(error => { status.textContent = errorText(error); });
  return root;
}

/** The editor sheet: a <dialog> with the name, when it runs, the steps,
 * what the last Try did, its history, and Save. */
function automationEditor(saved, { template = null, page: startPage = null, onSaved }) {
  const start = template ? { title: template.title, trigger: structuredClone(template.trigger),
    ...(template.conditions ? { conditions: structuredClone(template.conditions) } : {}),
    steps: template.steps.map(step => ({ id: uid(), ...structuredClone(step) })) } : null;
  const automation = structuredClone(saved ?? { id: uid(), title: "", trigger: { kind: "command" }, steps: [], enabled: true, ...start });
  if (!saved && start) automation.id = uid();
  const legacy = !!automation.cantRun;
  let running = false;
  const dialog = el("dialog", { class: "automation-sheet", "aria-label": saved ? `Edit ${saved.title}` : "New automation" });
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("keydown", event => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    if (legacy) return;
    if (pages[at]?.id !== "review") advance();
    else if (!save.disabled) doSave();
  });

  const title = el("input", { type: "text", class: "automation-name", placeholder: "Name, as it appears in ⌘K", value: automation.title,
    "aria-label": "Name", maxlength: 120, oninput: () => { automation.title = title.value; named = true; check(); } });
  // A name you didn't type follows what it does, until you type one.
  let named = !!automation.title;
  const message = el("p", { class: "automation-message", role: "status" });
  const sentence = el("p", { class: "automation-sentence" });
  const results = el("ol", { class: "automation-results", hidden: true, "aria-label": "What each step did" });
  const steps = el("ol", { class: "automation-steps", "aria-label": "Steps" });
  const trigger = el("div", { class: "automation-trigger" });
  const save = el("button", { type: "button", class: "primary", text: "Save", title: "⌘Return", onclick: () => doSave() });
  const tryButton = el("button", { type: "button", text: "Try", title: "Runs each step now, for real", onclick: () => preview() });
  // What it would do right now, before anything runs.
  const consequences = el("ol", { class: "automation-consequences", "aria-label": "If it ran now", hidden: true });
  let lastPreview = null;
  let previewTimer = 0;
  function paintConsequences() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      if (legacy || !automation.steps.length) { consequences.hidden = true; return; }
      try {
        lastPreview = await bridge.browser("automationPreview", { automation: { ...automation, title: automation.title || "Untitled" } });
        consequences.replaceChildren(el("li", { class: "automation-subhead", text: "If it ran now" }),
          ...lastPreview.steps.map(step => el("li", { "data-changes": String(!!step.changes), "data-problem": String(!!step.problem) },
            icon(step.problem ? "warning" : step.changes ? "undo" : "check"), el("span", {}, el("strong", { text: `${step.index}. ` }), step.text))),
          lastPreview.skipped ? el("li", { class: "muted", text: `On its own it would skip today: ${lastPreview.skipped.replace(/^Only/, "only")}.` }) : null);
        consequences.hidden = false;
      } catch { consequences.hidden = true; }
    }, 250);
  }

  // MARK: Trigger

  function dayPicker() {
    return el("span", { class: "automation-days", role: "group", "aria-label": "Days (none means every day)" }, DAYS.map(([day, letter, name]) => {
      const on = () => (automation.trigger.days ?? []).includes(day);
      const button = el("button", { type: "button", class: "ghost", title: name, "aria-label": name, "aria-pressed": String(on()), text: letter,
        onclick: () => {
          const set = new Set(automation.trigger.days ?? []);
          if (set.has(day)) set.delete(day); else set.add(day);
          automation.trigger.days = [...set].sort();
          button.setAttribute("aria-pressed", String(on()));
          paintWhen();
          check();
        } });
      return button;
    }));
  }

  const when = el("p", { class: "automation-when muted", role: "status" });
  function paintWhen() {
    const kind = automation.trigger?.kind;
    const [next] = upcoming([{ ...automation, enabled: true }]);
    when.textContent = next ? `Next: ${untilText(+next.at)}. Runs only while Lima is open.` : kind === "date" && automation.trigger.at ? "That time has passed." : "";
  }

  function localInput(ms) {
    const date = new Date(ms);
    const pad = value => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function paintTrigger() {
    const kind = automation.trigger?.kind ?? "command";
    const pick = next => {
      if (next !== automation.trigger?.kind) {
        const defaults = {
          time: { kind: "time", time: 9 * 60, days: [] },
          interval: { kind: "interval", every: 30, days: [] },
          date: { kind: "date", at: (() => { const soon = new Date(); soon.setHours(soon.getHours() + 1, 0, 0, 0); return +soon; })() },
          site: { kind: "site", sites: [], auto: false },
        };
        automation.trigger = defaults[next] ?? { kind: next };
        paintTrigger();
        check();
      }
      trigger.querySelector(`[data-kind="${next}"]`)?.focus();
    };
    // One choice, as radio buttons: arrows move between them.
    const choose = el("div", { class: "automation-choices", role: "radiogroup", "aria-label": "When it runs",
      onkeydown: event => {
        const delta = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        if (!delta) return;
        event.preventDefault();
        const index = TRIGGERS.findIndex(item => item.kind === (automation.trigger?.kind ?? "command"));
        pick(TRIGGERS[(index + delta + TRIGGERS.length) % TRIGGERS.length].kind);
      } },
      TRIGGERS.map(item => el("button", { type: "button", role: "radio", class: "automation-choice", "data-kind": item.kind,
        "aria-checked": String(item.kind === kind), tabindex: item.kind === kind ? "0" : "-1", onclick: () => pick(item.kind) },
        icon(item.icon), el("span", {}, el("strong", { text: item.title }), el("small", { class: "muted", text: item.description })))));
    const extra = [];
    if (kind === "shortcut") {
      const hint = el("span", { class: "muted" });
      const field = el("input", { type: "text", readonly: true, class: "automation-shortcut", placeholder: "Press a shortcut",
        value: automation.trigger.shortcut ?? "", "aria-label": "Shortcut",
        onkeydown: async event => {
          if (event.key === "Tab" || event.key === "Escape") return;
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) return;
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
      extra.push(el("div", { class: "row" }, field, hint));
    } else if (kind === "time") {
      const minutes = automation.trigger.time ?? 540;
      const time = el("input", { type: "time", "aria-label": "Time", value: `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`,
        onchange: () => { const [h, m] = time.value.split(":").map(Number); automation.trigger.time = h * 60 + m; paintWhen(); check(); } });
      extra.push(el("div", { class: "row" }, time, dayPicker()));
    } else if (kind === "interval") {
      const every = el("select", { "aria-label": "How often", onchange: () => { automation.trigger.every = Number(every.value); paintWhen(); check(); } },
        EVERY.map(value => el("option", { value, selected: value === automation.trigger.every,
          text: value < 60 ? `${value} minutes` : value === 60 ? "hour" : value % 60 ? `${Math.floor(value / 60)} h ${value % 60} min` : `${value / 60} hours` })));
      extra.push(el("div", { class: "row" }, el("span", { text: "Every" }), every, dayPicker()));
    } else if (kind === "date") {
      const at = el("input", { type: "datetime-local", "aria-label": "Date and time", value: automation.trigger.at ? localInput(automation.trigger.at) : "",
        onchange: () => { const value = Date.parse(at.value); automation.trigger.at = Number.isFinite(value) ? value : undefined; paintWhen(); check(); } });
      extra.push(el("div", { class: "row" }, at, el("span", { class: "muted", text: "Runs once" })));
    } else if (kind === "site") {
      const sites = el("input", { type: "text", "aria-label": "Sites", placeholder: "example.com, docs.example.org/guide",
        value: (automation.trigger.sites ?? []).join(", "),
        oninput: () => { automation.trigger.sites = sites.value.split(/[\s,]+/).filter(Boolean); check(); },
        onchange: () => { automation.trigger.sites = (automation.trigger.sites ?? []).map(site => siteKey(site) || site); sites.value = automation.trigger.sites.join(", "); check(); } });
      const auto = el("input", { type: "checkbox", checked: !!automation.trigger.auto, onchange: () => { automation.trigger.auto = auto.checked; check(); } });
      extra.push(sites, el("label", { class: "toggle" }, auto, "Also run by itself when one opens, once per tab"),
        el("small", { class: "muted", text: "On these sites a bolt appears in the address field. Click it to run this automation." }));
    } else {
      const words = { launch: "Once, a few seconds after Lima opens", wake: "After your Mac slept, or you were away for 10 minutes",
        command: "Type its name in ⌘K" };
      extra.push(el("span", { class: "muted", text: words[kind] ?? "" }));
    }
    trigger.replaceChildren(choose, extra.length ? el("div", { class: "automation-trigger-detail" }, ...extra) : null, when);
    paintWhen();
  }

  // MARK: Only when

  const onlyWhen = el("details", { class: "automation-only" });
  function paintConditions() {
    const conditions = automation.conditions ?? {};
    const set = next => {
      const merged = { ...(automation.conditions ?? {}), ...next };
      if (!merged.days?.length) delete merged.days;
      if (!String(merged.folderHasTabs ?? "").trim()) delete merged.folderHasTabs;
      automation.conditions = Object.keys(merged).length ? merged : undefined;
      summary.textContent = conditionSummary(automation.conditions) || "Only when… (optional)";
      paintConsequences();
      check();
    };
    const summary = el("summary", { text: conditionSummary(conditions) || "Only when… (optional)" });
    const days = el("span", { class: "automation-days", role: "group", "aria-label": "Only on these days" }, DAYS.map(([day, letter, name]) => {
      const on = () => (automation.conditions?.days ?? []).includes(day);
      const button = el("button", { type: "button", class: "ghost", title: name, "aria-label": `Only on ${name}`, "aria-pressed": String(on()), text: letter,
        onclick: () => {
          const chosen = new Set(automation.conditions?.days ?? []);
          if (chosen.has(day)) chosen.delete(day); else chosen.add(day);
          set({ days: [...chosen].sort() });
          button.setAttribute("aria-pressed", String(on()));
        } });
      return button;
    }));
    const listId = `automation-only-folders-${automation.id}`;
    const folder = el("input", { type: "text", list: listId, placeholder: "Any folder", value: conditions.folderHasTabs ?? "", "aria-label": "Only if this folder has tabs",
      oninput: () => set({ folderHasTabs: folder.value }) });
    const options = el("datalist", { id: listId });
    bridge.browser("automationFolders", {}).then(names => options.replaceChildren(...names.map(name => el("option", { value: name })))).catch(() => {});
    onlyWhen.open = !!conditionSummary(conditions);
    onlyWhen.replaceChildren(summary,
      el("div", { class: "row" }, el("span", { class: "muted", text: "On" }), days),
      el("label", { class: "row" }, el("span", { class: "muted", text: "If this folder has tabs" }), folder, options),
      el("small", { class: "muted", text: "When it comes due and these don't hold, it skips that run. Running it yourself ignores them." }));
  }

  // MARK: Steps

  function commandPicker(step) {
    const select = el("select", { "aria-label": "Command", onchange: () => {
      step.command = select.value || undefined;
      step.title = select.selectedOptions[0]?.dataset.title || undefined;
      check();
    } }, el("option", { value: "", text: "Choose a command…" }));
    bridge.browser("automationCommands", {}).then(commands => {
      select.append(...commands.map(command => el("option", { value: command.id, text: command.title, title: command.description,
        "data-title": command.title, selected: command.id === step.command })));
    }).catch(() => {});
    return [select, el("small", { class: "muted", text: "Commands from ⌘K that need nothing typed." })];
  }

  /** A note with a script, and which of its functions runs (onSchedule
   * unless you pick another). */
  function noteScriptFields(step) {
    const notes = el("select", { "aria-label": "Note", onchange: () => {
      step.note = notes.value || undefined;
      step.title = notes.selectedOptions[0]?.dataset.title || undefined;
      loadFunctions();
      check();
    } }, el("option", { value: "", text: "Choose a note…" }));
    const functions = el("select", { "aria-label": "Function", onchange: () => { step.function = functions.value || undefined; check(); } });
    const note = el("small", { class: "muted", text: "It runs only if you've let the note's scripts run, with the permissions you gave that note." });
    async function loadFunctions() {
      functions.replaceChildren();
      if (!step.note) return;
      try {
        const full = await call("notes.get", { id: step.note });
        const names = scriptBlocks(full.markdown ?? "").flatMap(block => declaredFunctions(block.source)).map(fn => fn.name);
        const chosen = step.function || (names.includes("onSchedule") ? "onSchedule" : names[0]);
        functions.append(...names.map(name => el("option", { value: name, text: name === "onSchedule" ? "onSchedule (for schedules)" : name, selected: name === chosen })));
        if (!names.length) functions.append(el("option", { value: "", text: "This note has no script functions" }));
        step.function = names.length ? chosen : undefined;
        check();
      } catch (error) { note.textContent = errorText(error); }
    }
    call("notes.list").then(list => {
      notes.append(...list.filter(item => !item.trashed && !item.secured).map(item => el("option", { value: item.id, text: item.title || "Untitled",
        "data-title": item.title || "Untitled", selected: item.id === step.note })));
      loadFunctions();
    }).catch(() => {});
    return [el("div", { class: "row" }, notes, functions), note];
  }

  function folderField(step) {
    const listId = `automation-folders-${step.id}`;
    const input = el("input", { type: "text", list: listId, placeholder: "Folder name", value: step.folder ?? "", "aria-label": "Folder",
      oninput: () => { step.folder = input.value; check(); } });
    const options = el("datalist", { id: listId });
    bridge.browser("automationFolders", {}).then(names => options.replaceChildren(...names.map(name => el("option", { value: name })))).catch(() => {});
    return [input, options];
  }

  function fieldsFor(step) {
    switch (step.type) {
      case "openURLs": {
        const area = el("textarea", { rows: Math.min(6, Math.max(2, (step.urls?.length ?? 0) + 1)), placeholder: "One address per line, like example.com",
          "aria-label": "Addresses", text: (step.urls ?? []).join("\n"),
          oninput: () => { step.urls = area.value.split("\n").map(line => line.trim()).filter(Boolean); check(); },
          onchange: () => { step.urls = (step.urls ?? []).map(webAddress); area.value = step.urls.join("\n"); check(); } });
        return [area];
      }
      case "openFolder": return folderField(step);
      case "archiveFolder": return [...folderField(step), el("small", { class: "muted", text: "Its tabs close and stay in History; Undo brings them back." })];
      case "dailyNote": {
        const name = el("input", { type: "text", placeholder: DAILY_NOTE_TITLE, value: step.title ?? "", "aria-label": "Note title",
          oninput: () => { step.title = name.value || undefined; check(); } });
        const body = el("textarea", { rows: 3, "aria-label": "Template", text: step.template ?? DAILY_NOTE_TEMPLATE,
          oninput: () => { step.template = body.value; check(); } });
        return [el("details", {}, el("summary", { text: "Title and template" }), el("label", {}, "Title", name), el("label", {}, "Template", body),
          el("small", { class: "muted", text: "{date}, {weekday} and {time} fill in. It opens today's note if there's one already." }))];
      }
      case "saveTabs": {
        const name = el("input", { type: "text", placeholder: "Tabs, {date}", value: step.title ?? "", "aria-label": "Note title",
          oninput: () => { step.title = name.value || undefined; check(); } });
        return [name, el("small", { class: "muted", text: "A new note listing this window's open pages, Essentials aside." })];
      }
      case "notify": {
        const name = el("input", { type: "text", placeholder: "What it says", value: step.title ?? "", "aria-label": "Notice", maxlength: 200,
          oninput: () => { step.title = name.value; check(); } });
        const detail = el("input", { type: "text", placeholder: "More detail (optional; {result} is the step before)", value: step.template ?? "",
          "aria-label": "Notice detail", oninput: () => { step.template = detail.value || undefined; check(); } });
        return [name, detail];
      }
      case "wait": {
        const seconds = el("input", { type: "number", min: 1, max: 600, step: 1, value: step.seconds ?? 5, "aria-label": "Seconds", class: "automation-seconds",
          oninput: () => { step.seconds = Number(seconds.value); check(); } });
        return [el("div", { class: "row" }, seconds, el("span", { class: "muted", text: "seconds" }))];
      }
      case "mcpTool": return [toolPicker(step)];
      case "command": return commandPicker(step);
      case "noteScript": return noteScriptFields(step);
      case "pageActions": return pageActionFields(step);
      case "copy": {
        const text = el("input", { type: "text", placeholder: "{result}", value: step.template ?? "", "aria-label": "What to copy",
          oninput: () => { step.template = text.value || undefined; check(); } });
        return [el("details", {}, el("summary", { text: "What to copy" }), text, el("small", { class: "muted", text: "{result} is what the step before returned." }))];
      }
      default: return [el("small", { class: "muted", text: STEP[step.type]?.description ?? "" })];
    }
  }

  /** A taught page step: the page, and each click and typing, which you
   * can remove (or retype what it types). */
  function pageActionFields(step) {
    const list = el("ol", { class: "automation-page-actions", "aria-label": "What it does on the page" });
    const paint = () => list.replaceChildren(...(step.actions ?? []).map((action, index) => el("li", {},
      action.kind === "type"
        ? el("label", { class: "row" }, el("span", { text: `Type in ${targetName(action.target)}` }),
          el("input", { type: "text", value: action.value ?? "", "aria-label": `What to type in ${targetName(action.target)}`,
            oninput: event => { action.value = event.target.value; check(); } }))
        : el("span", { class: "grow", text: actionSummary(action).replace(/^\w/, c => c.toUpperCase()) }),
      el("button", { type: "button", class: "ghost icon-only", "aria-label": `Remove “${actionSummary(action)}”`,
        onclick: () => { step.actions.splice(index, 1); paint(); check(); } }, "×"))));
    paint();
    return [el("small", { class: "muted", text: `On ${step.urls?.[0] ?? "the page"}` }), list,
      el("small", { class: "muted", text: "It uses the page's tab if it's open. Lima never records passwords: stay signed in to the site." })];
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
      if (!found.length) { note.textContent = "Connect an app in Settings → Integrations to use its tools."; connections.disabled = true; return; }
      connections.append(...found.map(connection => el("option", { value: connection.id, text: connection.name, selected: connection.id === step.connection })));
      if (step.connection) loadTools();
    }).catch(error => { note.textContent = errorText(error); });
    return root;
  }

  function moveStep(index, delta, focus = false) {
    const target = Math.max(0, Math.min(automation.steps.length - 1, index + delta));
    if (target === index) return;
    const [item] = automation.steps.splice(index, 1);
    automation.steps.splice(target, 0, item);
    paintSteps();
    check();
    if (focus) steps.children[target]?.querySelector(".automation-step-main :is(input, textarea, select, summary)")?.focus();
  }

  function paintSteps() {
    steps.replaceChildren(...automation.steps.map((step, index) => el("li", { class: "automation-step", "data-type": step.type,
      onkeydown: event => {
        if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        moveStep(index, event.key === "ArrowUp" ? -1 : 1, true);
      } },
      el("span", { class: "automation-step-icon" }, icon(STEP[step.type]?.icon ?? "bolt")),
      el("div", { class: "automation-step-main" }, el("strong", { text: `${index + 1}. ${STEP[step.type]?.title ?? step.type}` }), ...fieldsFor(step)),
      el("span", { class: "automation-step-actions" },
        el("button", { type: "button", class: "ghost icon-only", "aria-label": "Move up", title: "Move up (⌥↑)", disabled: index === 0, onclick: () => moveStep(index, -1) }, "↑"),
        el("button", { type: "button", class: "ghost icon-only", "aria-label": "Move down", title: "Move down (⌥↓)", disabled: index === automation.steps.length - 1, onclick: () => moveStep(index, 1) }, "↓"),
        el("button", { type: "button", class: "ghost icon-only", "aria-label": `Remove step ${index + 1}`, onclick: () => { automation.steps.splice(index, 1); paintSteps(); check(); } }, "×")))));
  }

  function addStep(type) {
    const step = { id: uid(), type };
    if (step.type === "openURLs") step.urls = [];
    if (step.type === "wait") step.seconds = 5;
    automation.steps.push(step);
    paintSteps();
    check();
    (steps.lastElementChild?.querySelector(".automation-step-main :is(textarea, input, select)") ?? steps.lastElementChild)?.focus();
  }
  const add = el("div", { class: "automation-add", role: "group", "aria-label": "Add a step" },
    el("h3", { class: "automation-subhead", text: "Add a step" }),
    el("div", { class: "automation-choices compact" }, STEP_TYPES.filter(item => !item.taughtOnly).map(item => el("button", { type: "button", class: "automation-choice", "data-step": item.type,
      title: item.description, onclick: () => addStep(item.type) }, icon(item.icon), el("span", {}, el("strong", { text: item.title }),
      el("small", { class: "muted", text: item.description }))))));

  // MARK: Try, save

  function check() {
    paintConsequences();
    if (!named && !legacy) { automation.title = automation.steps.length ? automationSummary(automation).slice(0, 80) : ""; title.value = automation.title; }
    const issue = problem({ ...automation, title: automation.title || "untitled" });
    save.disabled = legacy || running || !!problem(automation);
    tryButton.disabled = legacy || running || !!issue;
    sentence.textContent = automationSentence(automation);
    if (running) return;
    message.dataset.tone = "";
    // Only the review names what's missing; earlier pages say so when you go on.
    message.textContent = legacy ? automation.cantRun : pages[at]?.id === "review" ? issue ?? "" : "";
  }

  async function preview() {
    if (running) return;
    const changing = (lastPreview?.steps ?? []).filter(step => step.changes);
    if (changing.length && !confirm(`Try runs every step for real:\n\n${changing.map(step => `${step.index}. ${step.text}`).join("\n")}\n\nRun it now?`)) return;
    running = true;
    check();
    message.textContent = "Running…";
    results.hidden = true;
    try {
      const outcome = await bridge.browser("automationRun", { automation: { ...automation, title: automation.title || "Untitled" } });
      results.replaceChildren(...outcome.steps.map(step => el("li", { "data-ok": String(step.ok) },
        icon(step.ok ? "check" : "close"), el("span", {}, el("strong", { text: `${step.index}. ${step.title}` }), ` ${step.detail}`))));
      results.hidden = false;
      running = false;
      check();
      message.dataset.tone = outcome.ok ? "ok" : "bad";
      message.textContent = outcome.ok ? (problem(automation) ?? "Every step worked.") : `Step ${outcome.failedStep} stopped: ${outcome.error}`;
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

  // The last runs, newest first, with why one stopped.
  const runs = [...(saved?.runs ?? [])].reverse().slice(0, 10);
  const history = runs.length ? el("details", { class: "automation-history" }, el("summary", { text: `History (${runs.length})` }),
    el("ol", {}, runs.map(run => el("li", { "data-ok": String(run.ok) },
      icon(run.ok ? "check" : "warning"),
      el("time", { datetime: new Date(run.at).toISOString(), title: new Date(run.at).toLocaleString(), text: relativeTime(run.at) }),
      el("span", { class: "muted", text: TRIGGER_NAMES[run.trigger] ?? run.trigger }),
      el("span", { class: "grow", text: runWords(run) }),
      !run.ok && run.failedStep ? el("button", { type: "button", class: "ghost", text: `Retry from step ${run.failedStep}`, onclick: () => retry(run.failedStep) }) : null)))) : null;

  async function retry(from) {
    if (running || !saved) return;
    running = true;
    check();
    message.textContent = "Running…";
    try {
      const outcome = await bridge.browser("automationRun", { automation: saved, retry: true, from });
      results.replaceChildren(...outcome.steps.map(step => el("li", { "data-ok": String(step.ok) },
        icon(step.ok ? "check" : "close"), el("span", {}, el("strong", { text: `${step.index}. ${step.title}` }), ` ${step.detail}`))));
      results.hidden = false;
      message.dataset.tone = outcome.ok ? "ok" : "bad";
      message.textContent = outcome.ok ? "It finished this time." : `Step ${outcome.failedStep} stopped again: ${outcome.error}`;
    } catch (error) { message.dataset.tone = "bad"; message.textContent = errorText(error); }
    running = false;
    check();
  }

  if (legacy) {
    title.readOnly = true;
    dialog.append(el("header", { class: "automation-sheet-head" }, title),
      el("p", { class: "muted", text: "Recorded with Teach Lima. These steps are kept so you can read and export them." }),
      el("ol", { class: "automation-recorded" }, recordedSteps(automation).map(label => el("li", { text: label }))),
      message, history,
      el("footer", { class: "automation-sheet-foot" }, remove, exportButton, el("span", { class: "grow" }),
        el("button", { type: "button", class: "ghost", text: "Cancel", onclick: close })));
    check();
    return dialog;
  }

  // MARK: Walkthrough

  // One section per page of WALKTHROUGH that's built (a "logic" page for
  // conditions slots in here when it is).
  const PAGES = {
    trigger: () => [trigger],
    steps: () => [steps, add],
    review: () => [el("label", { class: "automation-name-row" }, el("span", { class: "muted", text: "Name" }), title), sentence,
      el("div", { class: "row automation-review-links" },
        el("button", { type: "button", class: "ghost", onclick: () => go(pages.findIndex(page => page.id === "trigger")) }, icon("clock"), "Change when"),
        el("button", { type: "button", class: "ghost", onclick: () => go(pages.findIndex(page => page.id === "steps")) }, icon("bolt"), "Change steps")),
      // Conditions saved by earlier versions keep working and stay editable here.
      automation.conditions ? onlyWhen : null, consequences, results, history],
  };
  const pages = walkthroughPages().filter(page => PAGES[page.id]);
  const sections = pages.map(page => el("section", { class: "automation-page", "data-page": page.id, "aria-label": page.title }, ...PAGES[page.id]()));
  let at = Math.max(0, saved ? pages.length - 1 : pages.findIndex(page => page.id === (startPage ?? "trigger")));
  const heading = el("h2", { class: "automation-page-title" });
  const progress = el("ol", { class: "automation-progress", "aria-label": "Walkthrough" }, pages.map((page, index) => el("li", {},
    el("button", { type: "button", class: "ghost", text: page.short, onclick: () => go(index) }))));
  const back = el("button", { type: "button", class: "ghost", text: "Back", onclick: () => go(at - 1) });
  const next = el("button", { type: "button", class: "primary", text: "Next", title: "⌘Return", onclick: () => advance() });

  /** Moves to a page; going forward needs the pages before it done. */
  function go(index) {
    if (index < 0 || index >= pages.length) return;
    for (let page = at; page < index; page++) {
      const issue = pageProblem(pages[page].id, automation);
      if (issue) { at = page; paintPage(); message.dataset.tone = "bad"; message.textContent = issue; return; }
    }
    at = index;
    paintPage();
    const section = sections[at];
    (section.querySelector("[aria-checked=true], .automation-name, .automation-step-main :is(input, textarea, select)") ?? section.querySelector("button, input"))?.focus();
    if (pages[at].id === "review" && !named) title.select();
  }
  function advance() { go(at + 1); }

  function paintPage() {
    const id = pages[at].id;
    heading.textContent = pages[at].title;
    sections.forEach((section, index) => { section.hidden = index !== at; });
    progress.querySelectorAll("li").forEach((item, index) => {
      item.toggleAttribute("data-done", index < at);
      item.querySelector("button").setAttribute("aria-current", String(index === at));
    });
    back.hidden = at === 0;
    next.hidden = id === "review";
    tryButton.hidden = save.hidden = id !== "review";
    if (remove) remove.hidden = id !== "review";
    exportButton.hidden = id !== "review";
    check();
  }

  save.title = "⌘Return";
  dialog.append(
    el("header", { class: "automation-sheet-head" }, progress, heading),
    ...sections,
    message,
    el("footer", { class: "automation-sheet-foot" }, remove, exportButton, el("span", { class: "grow" }),
      el("button", { type: "button", class: "ghost", text: "Cancel", onclick: close }), back, next, tryButton, save));
  paintTrigger();
  paintConditions();
  paintSteps();
  paintPage();
  queueMicrotask(() => go(at));
  return dialog;
}
