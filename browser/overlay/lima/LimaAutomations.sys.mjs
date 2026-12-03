/* Automations run here, in the browser, step by step (ui/automations.sys.mjs
 * names the steps; the runtime only stores them). Deterministic and never a
 * model: each step does one plain thing and reports what it did. The first
 * step that fails stops the run, and the toast or ⌘K says which and why.
 *
 * Triggers:
 *   command   each saved automation is a ⌘K command under its own name
 *   shortcut  a <key> in every regular window, unless another key has it
 *   time      a timer while Lima is open (nothing runs in the background,
 *             and a time missed while Lima was closed is skipped)
 *   launch    once, a few seconds after the first window opens
 *
 * Automations don't run in private windows. */

import {
  DAILY_NOTE_FOLDER, DAILY_NOTE_TEMPLATE, DAILY_NOTE_TITLE, STEP, automationSummary, fillTemplate, nextDue, parseShortcut, problem,
} from "resource://lima/ui/automations.sys.mjs";
import { oneLine } from "resource://lima/ui/commands.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
});

const KEYSET = "limaAutomationKeys";
// A time trigger that comes due while the Mac sleeps still runs if Lima
// wakes within this long; later than that it waits for the next one.
const LATE_LIMIT_MS = 15 * 60_000;

let automations = [];
let synced = null;
let timer = null;
let launched = false;
const running = new Set();
const fired = new Map();
const windows = new Set();

const isRegular = win => !!win && !win.closed && !!win.gBrowser && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)
  && !win.document.documentElement.hasAttribute("lima-mini");
const frontWindow = () => {
  const front = Services.wm.getMostRecentWindow("navigator:browser");
  return isRegular(front) ? front : [...Services.wm.getEnumerator("navigator:browser")].find(isRegular) ?? null;
};
const runnable = automation => automation && automation.enabled !== false && !automation.cantRun && !problem(automation);

// MARK: Steps

function outputText(output) {
  const text = (output?.content ?? []).filter(part => part?.type === "text").map(part => part.text).join("\n\n").trim();
  if (output?.isError) throw new Error(oneLine(text, 200) || "The connected app reported a problem.");
  if (text) return text;
  if (output?.structuredContent !== undefined) return JSON.stringify(output.structuredContent, null, 2);
  return "";
}

/** Each step: (win, step, { result, now }) → { result, detail }. */
const RUN = {
  async openURLs(win, step) {
    const urls = (step.urls ?? []).filter(url => /^https?:\/\//i.test(url));
    if (!urls.length) throw new Error("There's no web address to open.");
    const tabs = urls.map(url => win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), inBackground: true }));
    win.gBrowser.selectedTab = tabs[0];
    // The next step (Cleanup, say) sees these pages loaded, at their
    // addresses (a page still loading is one Cleanup leaves alone).
    const loading = tab => !tab.closing && (tab.hasAttribute("busy") || /^about:blank/.test(tab.linkedBrowser?.currentURI?.spec ?? ""));
    for (let tries = 0; tries < 100 && tabs.some(loading); tries++) {
      await new Promise(resolve => lazy.setTimeout(resolve, 100));
    }
    return { result: urls.join("\n"), detail: `Opened ${urls.length === 1 ? "1 tab" : `${urls.length} tabs`}` };
  },

  async openFolder(win, step) {
    const name = String(step.folder ?? "").trim().toLowerCase();
    const folder = [...(win.gBrowser.tabGroups ?? [])].find(group => group.isZenFolder && String(group.label ?? "").trim().toLowerCase() === name);
    if (!folder) throw new Error(`There's no folder named “${step.folder}”.`);
    const tabs = (folder.tabs ?? []).filter(tab => !tab.hasAttribute("zen-empty-tab"));
    if (!tabs.length) throw new Error(`The “${folder.label}” folder has no tabs.`);
    if (folder.collapsed) folder.collapsed = false;
    win.gBrowser.selectedTab = tabs[0];
    return { result: tabs.map(tab => lazy.LimaTabs.tabURL?.(tab) ?? tab.label).join("\n"), detail: `Opened “${folder.label}” (${tabs.length === 1 ? "1 tab" : `${tabs.length} tabs`})` };
  },

  async dailyNote(win, step, { now }) {
    const title = fillTemplate(step.title || DAILY_NOTE_TITLE, { now }).trim().slice(0, 120) || fillTemplate(DAILY_NOTE_TITLE, { now });
    const notes = await lazy.LimaBridge.request("notes.list").catch(() => []);
    const existing = notes.find(note => !note.trashed && !note.archived && note.title === title);
    const note = existing ?? await lazy.LimaNotesBookmarks.createNote({ title, kind: "classic", markdown: fillTemplate(step.template ?? DAILY_NOTE_TEMPLATE, { now }) });
    if (!existing) await lazy.LimaNotesBookmarks.organize(note.id, DAILY_NOTE_FOLDER).catch(() => {});
    lazy.LimaTabs.openOrFocus(win, `about:lima?note=${encodeURIComponent(note.id)}`);
    return { result: title, detail: existing ? `Opened “${title}”` : `Created “${title}”` };
  },

  async cleanup(win) {
    if (typeof win.limaCleanUpTabs !== "function") throw new Error("Cleanup isn't available in this window.");
    await win.limaCleanUpTabs();
    return { result: "", detail: "Cleaned up tabs" };
  },

  async clearAll(win) {
    if (typeof win.limaClearTemporaryTabs !== "function") throw new Error("Clear All isn't available in this window.");
    await win.limaClearTemporaryTabs();
    return { result: "", detail: "Cleared temporary tabs" };
  },

  async mcpTool(win, step) {
    // Runs with the connection's own grants; an automation never widens them.
    const output = await lazy.LimaBridge.request("mcp.connection.tool", { id: step.connection, name: step.tool,
      arguments: step.arguments && typeof step.arguments === "object" ? step.arguments : {}, requestId: Services.uuid.generateUUID().toString().slice(1, -1) });
    const text = outputText(output);
    return { result: text, detail: text ? oneLine(text, 120) : `Ran ${step.tool}` };
  },

  async copy(win, step, { result, now }) {
    const text = fillTemplate(step.template || "{result}", { now, result }).trim();
    if (!text) throw new Error("There's nothing to copy yet. Put this step after one that returns something.");
    Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
    return { result: text, detail: `Copied “${oneLine(text, 60)}”` };
  },
};

// MARK: Running

/** Runs `automation` (an object, or its id) in `win`. Resolves with
 * { ok, steps: [{ index, title, ok, detail }], failedStep, error }; never
 * throws for a failed step. `trigger` is what started it ("preview" for
 * the editor's Run Once). */
async function run(win, automationOrId, { trigger = "command" } = {}) {
  const automation = typeof automationOrId === "string"
    ? automations.find(item => item.id === automationOrId) ?? await lazy.LimaBridge.request("automation.get", { id: automationOrId })
    : automationOrId;
  if (!isRegular(win)) throw new Error("Automations run in your regular windows.");
  if (automation.cantRun) throw new Error(automation.cantRun);
  const issue = problem(automation);
  if (issue) throw new Error(issue);
  const key = automation.id ?? "preview";
  if (running.has(key)) throw new Error(`“${automation.title}” is already running.`);
  running.add(key);
  const steps = [];
  let result = "";
  let failedStep = null, error = null;
  const now = new Date();
  try {
    for (const [index, step] of automation.steps.entries()) {
      const title = STEP[step.type]?.title ?? step.type;
      try {
        const done = await RUN[step.type](win, step, { result, now });
        result = done.result ?? result;
        steps.push({ index: index + 1, title, ok: true, detail: done.detail });
      } catch (stepError) {
        failedStep = index + 1;
        error = oneLine(String(stepError?.message ?? stepError), 300) || "It didn't work.";
        steps.push({ index: index + 1, title, ok: false, detail: error });
        break;
      }
    }
  } finally { running.delete(key); }
  const ok = failedStep === null;
  if (automation.id && trigger !== "preview") {
    lazy.LimaBridge.request("automation.recordRun", { id: automation.id, run: { at: Date.now(), ok, stepsDone: steps.filter(step => step.ok).length,
      ...(ok ? {} : { failedStep, error }), trigger } }).catch(() => {});
  }
  return { ok, steps, failedStep, error, result };
}

/** "Step 2 (Open a Folder) stopped: There's no folder named “Work”." */
export function failureText(outcome) {
  const step = outcome.steps.find(item => !item.ok);
  return step ? `Step ${step.index} (${step.title}) stopped: ${step.detail}` : outcome.error ?? "It didn't finish.";
}

/** Runs from a shortcut, a time or launch: the result is a toast. */
async function runAndReport(win, automation, trigger) {
  try {
    const outcome = await run(win, automation, { trigger });
    if (outcome.ok) lazy.showSidebarNotice(win, { title: `“${automation.title}” finished`, detail: outcome.steps.length === 1 ? outcome.steps[0].detail : `${outcome.steps.length} steps` });
    else lazy.showSidebarNotice(win, { title: `“${automation.title}” stopped`, detail: failureText(outcome), tone: "bad",
      actions: [["Edit", () => lazy.LimaTabs.openOrFocus(win, editorURL(automation.id))]] });
  } catch (error) {
    lazy.showSidebarNotice(win, { title: `“${automation.title}” didn't run`, detail: String(error?.message ?? error), tone: "bad" });
  }
}

export const editorURL = id => `about:lima?view=integrations&section=automations${id ? `&automation=${encodeURIComponent(id)}` : ""}`;

// MARK: Triggers

function registerCommands() {
  lazy.LimaCommands.unregisterPrefix("automation:");
  for (const automation of automations) {
    if (!runnable(automation)) continue;
    lazy.LimaCommands.register({
      id: `automation:${automation.id}`, title: automation.title, description: automationSummary(automation), icon: "bolt",
      group: "Automations", aliases: ["automation", "run automation"],
      shortcut: automation.trigger?.kind === "shortcut" ? automation.trigger.shortcut : undefined,
      run: async ctx => {
        const outcome = await run(ctx.win, automation, { trigger: "command" });
        if (!outcome.ok) throw new Error(failureText(outcome));
        return { notice: `“${automation.title}” finished` };
      },
    });
  }
}

/** Whether `label` ("⌃⌥1") is taken in `win` by another shortcut. */
function shortcutOwner(win, label, ignoreId = null) {
  const parsed = parseShortcut(label);
  if (!parsed) return null;
  const want = new Set(parsed.modifiers.split(",").map(name => name === "accel" ? "meta" : name));
  for (const key of win.document.querySelectorAll("key")) {
    if (key.closest(`#${KEYSET}`) && key.dataset.automation === ignoreId) continue;
    if (String(key.getAttribute("key") ?? "").toUpperCase() !== parsed.key || key.hasAttribute("disabled")) continue;
    const have = new Set(String(key.getAttribute("modifiers") ?? "").split(/[,\s]+/).filter(Boolean).map(name => name === "accel" || name === "os" ? "meta" : name === "control" ? "control" : name));
    if (have.size === want.size && [...want].every(name => have.has(name))) {
      return key.closest(`#${KEYSET}`) ? `the automation “${automations.find(item => item.id === key.dataset.automation)?.title ?? "another automation"}”`
        : key.getAttribute("label") || key.id || "a browser shortcut";
    }
  }
  return null;
}

function installShortcuts(win) {
  const doc = win.document;
  doc.getElementById(KEYSET)?.remove();
  doc.getElementById(`${KEYSET}Commands`)?.remove();
  const keyset = doc.createXULElement("keyset");
  keyset.id = KEYSET;
  const commands = doc.createXULElement("commandset");
  commands.id = `${KEYSET}Commands`;
  for (const automation of automations) {
    if (!runnable(automation) || automation.trigger?.kind !== "shortcut") continue;
    const parsed = parseShortcut(automation.trigger.shortcut);
    if (!parsed || shortcutOwner(win, automation.trigger.shortcut, automation.id)) continue;
    const key = doc.createXULElement("key");
    key.id = `lima-automation-key-${automation.id}`;
    key.dataset.automation = automation.id;
    key.setAttribute("key", parsed.key);
    key.setAttribute("modifiers", parsed.modifiers);
    // As LimaShortcuts does: the <key> points at a <command> that runs it.
    const command = doc.createXULElement("command");
    command.id = `cmd_limaAutomation_${automation.id.replace(/[^\w-]/g, "")}`;
    command.addEventListener("command", () => runAndReport(win, automation, "shortcut"));
    commands.append(command);
    key.setAttribute("command", command.id);
    keyset.append(key);
  }
  if (!keyset.children.length) return;
  const mainCommands = doc.getElementById("mainCommandSet");
  (mainCommands?.parentNode ?? doc.documentElement).append(commands);
  const main = doc.getElementById("mainKeyset");
  (main?.parentNode ?? doc.documentElement).append(keyset);
}

function scheduleTimes() {
  if (timer) lazy.clearTimeout(timer);
  timer = null;
  const now = new Date();
  const timed = automations.filter(automation => runnable(automation) && automation.trigger?.kind === "time");
  const next = timed.map(automation => nextDue(automation.trigger, now)).filter(Boolean).sort((a, b) => a - b)[0];
  if (!next) return;
  // Wake at the next one (at most every six hours, so a clock change or
  // sleep never leaves a stale timer).
  const wait = Math.max(1000, Math.min(next - now, 6 * 3600_000));
  timer = lazy.setTimeout(() => {
    timer = null;
    const at = Date.now();
    for (const automation of timed) {
      // Due within the last minutes and not run for that time yet.
      const due = nextDue(automation.trigger, new Date(at - LATE_LIMIT_MS));
      if (!due || due > at || fired.get(automation.id) === +due) continue;
      fired.set(automation.id, +due);
      const win = frontWindow();
      if (win) runAndReport(win, automation, "time");
    }
    scheduleTimes();
  }, wait);
}

async function sync() {
  synced = (async () => {
    automations = await lazy.LimaBridge.request("automation.list").catch(() => automations);
    registerCommands();
    for (const win of windows) if (!win.closed) installShortcuts(win);
    scheduleTimes();
  })();
  return synced;
}

// MARK: Public API

export const LimaAutomations = {
  run,
  failureText,
  editorURL,
  sync,
  /** The automations as last loaded. */
  list: () => automations,
  shortcutOwner,

  /** A regular window: shortcuts, and (once) the launch trigger. */
  install(win) {
    if (!isRegular(win) || windows.has(win)) return;
    windows.add(win);
    win.addEventListener("unload", () => windows.delete(win), { once: true });
    if (windows.size === 1 && !this.listening) {
      this.listening = true;
      lazy.LimaBridge.onEvent(message => { if (message.event === "automation.changed") sync(); });
    }
    (synced ?? sync()).then(() => {
      installShortcuts(win);
      if (launched) return;
      launched = true;
      const atLaunch = automations.filter(automation => runnable(automation) && automation.trigger?.kind === "launch");
      if (!atLaunch.length) return;
      // After the session is back, so its tabs don't race the steps.
      lazy.setTimeout(() => {
        const front = frontWindow();
        if (front) for (const automation of atLaunch) runAndReport(front, automation, "launch");
      }, 3000);
    }).catch(() => {});
  },
};
