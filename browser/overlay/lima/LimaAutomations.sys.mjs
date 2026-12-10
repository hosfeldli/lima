/* Automations run here, in the browser, step by step (ui/automations.sys.mjs
 * names the steps; the runtime only stores them). Deterministic and never a
 * model: each step does one plain thing and reports what it did. The first
 * step that fails stops the run, and the toast or ⌘K says which and why.
 *
 * Triggers:
 *   command   each saved automation is a ⌘K command under its own name
 *   shortcut  a <key> in every regular window, unless another key has it
 *   time, interval, date
 *             one timer while Lima is open (nothing runs in the background,
 *             and a time missed while Lima was closed is skipped)
 *   launch    once, a few seconds after the first window opens
 *   wake      when you come back to your Mac (LimaComeBack)
 *   site      a page on one of its sites: its bolt shows in the address
 *             field, and runs it; with `auto`, it also runs by itself once
 *             per tab when the site opens
 *
 * Nothing here brings Lima to the front: steps work in Lima's own window,
 * and a notice waits in the sidebar (and in Notification Center when Lima
 * is in the background). Automations don't run in private windows. */

import {
  BY_HAND, DAILY_NOTE_FOLDER, DAILY_NOTE_TEMPLATE, DAILY_NOTE_TITLE, SCHEDULED, STEP, automationSummary, conditionProblem, consequence, fillTemplate,
  nextDue, parseShortcut, problem, siteMatches, teachSteps, teachTitle, triggerSummary,
} from "resource://lima/ui/automations.sys.mjs";
import { oneLine } from "resource://lima/ui/commands.sys.mjs";
import { linkTarget } from "resource://lima/ui/markdown-link.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaNoteScripts: "resource://lima/LimaNoteScripts.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaComeBack: "resource://lima/LimaComeBack.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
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
// Site automations that already ran by themselves in a tab: tab → Set(ids).
const ranInTab = new WeakMap();
// Triggers that report only failures, so a frequent run stays quiet.
const QUIET_TRIGGERS = new Set(["interval", "site"]);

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
  async openURLs(win, step, { trigger }) {
    const urls = (step.urls ?? []).filter(url => /^https?:\/\//i.test(url));
    if (!urls.length) throw new Error("There's no web address to open.");
    const tabs = urls.map(url => win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), inBackground: true }));
    // Run by hand, the first page shows; on a schedule or a site, they open
    // behind the tab you're reading.
    if (BY_HAND.has(trigger) || trigger === "shortcut" || trigger === "shortcuts") win.gBrowser.selectedTab = tabs[0];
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

  async archiveFolder(win, step) {
    const name = String(step.folder ?? "").trim().toLowerCase();
    const folder = [...(win.gBrowser.tabGroups ?? [])].find(group => group.isZenFolder && String(group.label ?? "").trim().toLowerCase() === name);
    if (!folder) throw new Error(`There's no folder named “${step.folder}”.`);
    const label = folder.label;
    const done = await lazy.LimaTabCleanup.closeFolder(win, folder, { archive: true });
    return { result: label, detail: `Archived “${label}”${done.closed ? ` (${done.closed === 1 ? "1 tab" : `${done.closed} tabs`} in History)` : ""}` };
  },

  async saveTabs(win, step, { now }) {
    const tabs = [...win.gBrowser.visibleTabs].filter(tab => !tab.closing && !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab"))
      .map(tab => ({ url: lazy.tabURL(tab), title: String(tab.label ?? "").trim() }))
      .filter(tab => /^https?:\/\//.test(tab.url));
    if (!tabs.length) throw new Error("There are no web pages open to save.");
    const title = fillTemplate(step.title || "Tabs, {date}", { now }).trim().slice(0, 120);
    const escape = text => text.replace(/([\[\]\\])/g, "\\$1");
    const markdown = tabs.map(tab => `- [${escape(tab.title || tab.url)}](${linkTarget(tab.url)})`).join("\n");
    const note = await lazy.LimaNotesBookmarks.createNote({ title, kind: "classic", markdown });
    return { result: tabs.map(tab => tab.url).join("\n"), detail: `Saved ${tabs.length === 1 ? "1 tab" : `${tabs.length} tabs`} to “${note.title || title}”` };
  },

  async notify(win, step, { now, result, automation }) {
    const title = fillTemplate(step.title, { now, result }).trim().slice(0, 200);
    const detail = fillTemplate(step.template ?? "", { now, result }).trim().slice(0, 400);
    lazy.showSidebarNotice(win, { title, detail, duration: 12000 });
    // In the background, Notification Center too; neither takes focus.
    if (!Services.focus.activeWindow) {
      try {
        const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
        alert.init(`lima-automation-${automation?.id ?? "preview"}`, null, title, detail || automation?.title || "Lima");
        Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService).showAlert(alert);
      } catch {}
    }
    return { result: result || title, detail: `Showed “${oneLine(title, 60)}”` };
  },

  async wait(win, step) {
    const seconds = Math.max(1, Math.min(600, Number(step.seconds) || 1));
    await new Promise(resolve => lazy.setTimeout(resolve, seconds * 1000));
    return { detail: `Waited ${seconds === 1 ? "1 second" : seconds < 120 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`}` };
  },

  async openToday(win) {
    lazy.LimaTabs.openOrFocus(win, "about:lima?view=today");
    return { result: "", detail: "Opened Today" };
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

  /** Any ⌘K command that needs no typing, from the registry menus and ⌘K share. */
  async command(win, step) {
    const command = lazy.LimaCommands.get(step.command);
    if (!command) throw new Error("That command isn't available any more.");
    const ctx = { win, context: null, isPrivate: false, close() {}, openSearch() {} };
    if (command.available && !command.available(ctx)) throw new Error(`“${command.title}” can't run right now.`);
    let values = {};
    if (command.form) {
      const schema = typeof command.form === "function" ? await command.form(ctx) : command.form;
      values = { ...Object.fromEntries(Object.entries(schema?.properties ?? {}).filter(([, field]) => field.default !== undefined).map(([key, field]) => [key, field.default])),
        ...(command.defaults?.(ctx) ?? {}) };
      const missing = (schema?.required ?? []).find(key => values[key] === undefined || values[key] === "");
      if (missing) throw new Error(`“${command.title}” needs you to type something, so it can't run in an automation.`);
    }
    const output = await command.run(ctx, values);
    const text = typeof output?.text === "string" ? output.text : "";
    return { result: text, detail: output?.notice ?? (text ? oneLine(text, 120) : `Ran “${command.title}”`) };
  },

  /** Teach Lima's "Do on a Page": the page (its tab if it's open, else a
   * new one), then each click and typing in order, waiting for the page
   * between them. The first thing it can't find stops the step. */
  async pageActions(win, step) {
    const url = step.urls?.[0];
    if (!/^https?:\/\//i.test(url ?? "")) throw new Error("This step has no page to work on.");
    const page = address => { try { const u = new URL(address); return `${u.origin}${u.pathname}`; } catch { return address; } };
    let tab = [...win.gBrowser.tabs].find(item => !item.closing && page(lazy.tabURL(item) ?? "") === page(url));
    if (!tab) tab = win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
    win.gBrowser.selectedTab = tab;
    const browser = tab.linkedBrowser;
    const settled = async () => {
      for (let tries = 0; tries < 300 && (browser.webProgress?.isLoadingDocument || /^about:blank/.test(browser.currentURI?.spec ?? "")); tries++) {
        await new Promise(resolve => lazy.setTimeout(resolve, 100));
      }
    };
    await settled();
    const actions = step.actions ?? [];
    for (const [index, action] of actions.entries()) {
      let answer = null;
      try { answer = await browser.browsingContext.currentWindowGlobal.getActor("LimaTeach").sendQuery("teach:do", action); }
      catch (error) { answer = { ok: false, error: String(error?.message ?? error) }; }
      if (!answer?.ok) throw new Error(`${index + 1} of ${actions.length}: ${answer?.error ?? "the page didn't answer"}`);
      // A click or Return may load another page: wait for it.
      await new Promise(resolve => lazy.setTimeout(resolve, action.kind === "type" ? 120 : 500));
      await settled();
    }
    const host = (() => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } })();
    return { result: browser.currentURI?.spec ?? url, detail: `Did ${actions.length === 1 ? "1 thing" : `${actions.length} things`} on ${host}` };
  },

  /** A function from a note's own scripts, in Lima's sandbox, with only
   * the permissions you gave that note. Its return value is the result. */
  async noteScript(win, step, { trigger }) {
    const done = await lazy.LimaNoteScripts.runScheduled(step.note, step.function || "onSchedule", { trigger: trigger === "preview" ? "run" : "schedule" });
    const value = done.value === null || done.value === undefined ? "" : typeof done.value === "string" ? done.value : JSON.stringify(done.value);
    const parts = [done.changedTables ? `changed ${done.changedTables === 1 ? "a table" : `${done.changedTables} tables`}` : "", done.copied ? "copied" : ""].filter(Boolean);
    return { result: value, detail: `Ran ${step.function || "onSchedule"} in “${done.note}”${parts.length ? ` (${parts.join(", ")})` : ""}` };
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
async function run(win, automationOrId, { trigger = "command", from = 1 } = {}) {
  const automation = typeof automationOrId === "string"
    ? automations.find(item => item.id === automationOrId) ?? await lazy.LimaBridge.request("automation.get", { id: automationOrId })
    : automationOrId;
  if (!isRegular(win)) throw new Error("Automations run in your regular windows.");
  if (automation.cantRun) throw new Error(automation.cantRun);
  const issue = problem(automation);
  if (issue) throw new Error(issue);
  const key = automation.id ?? "preview";
  if (running.has(key)) throw new Error(`“${automation.title}” is already running.`);
  // Only on weekdays, only if a folder has tabs: a due run that doesn't fit
  // is skipped, and its history says why. Runs you start yourself always run.
  const skipped = BY_HAND.has(trigger) ? null : conditionProblem(automation, { folderTabs: name => folderTabCount(win, name) });
  if (skipped) {
    if (automation.id) {
      lazy.LimaBridge.request("automation.recordRun", { id: automation.id, run: { at: Date.now(), ok: true, stepsDone: 0, trigger, skipped } }).catch(() => {});
    }
    return { ok: true, skipped, steps: [], failedStep: null, error: null, result: "" };
  }
  running.add(key);
  const steps = [];
  let result = "";
  let failedStep = null, error = null;
  const now = new Date();
  try {
    for (const [index, step] of automation.steps.entries()) {
      // A retry starts at the step that stopped.
      if (index + 1 < from) continue;
      const title = STEP[step.type]?.title ?? step.type;
      try {
        const done = await RUN[step.type](win, step, { result, now, automation, trigger });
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
    lazy.LimaBridge.request("automation.recordRun", { id: automation.id, run: { at: Date.now(), ok, stepsDone: steps.filter(step => step.ok).length + from - 1,
      ...(ok ? {} : { failedStep, error }), trigger } }).catch(() => {});
  }
  return { ok, steps, failedStep, error, result };
}

/** "Step 2 (Open a Folder) stopped: There's no folder named “Work”." */
export function failureText(outcome) {
  const step = outcome.steps.find(item => !item.ok);
  return step ? `Step ${step.index} (${step.title}) stopped: ${step.detail}` : outcome.error ?? "It didn't finish.";
}

/** Runs from a shortcut, a schedule, a site or launch: the result is a
 * toast (only a failure, for a frequent schedule or a site). */
async function runAndReport(win, automation, trigger, from = 1) {
  const button = win.document.getElementById(BUTTON);
  button?.setAttribute("lima-acting", "true");
  try {
    const outcome = await run(win, automation, { trigger, from });
    const quiet = QUIET_TRIGGERS.has(trigger);
    if (outcome.skipped) return;
    if (outcome.ok) { if (!quiet) lazy.showSidebarNotice(win, { title: `“${automation.title}” finished`, detail: outcome.steps.length === 1 ? outcome.steps[0].detail : `${outcome.steps.length} steps` }); }
    else lazy.showSidebarNotice(win, { title: `“${automation.title}” stopped`, detail: failureText(outcome), tone: "bad",
      actions: [["Retry", () => runAndReport(win, automation, "retry", outcome.failedStep)], ["Edit", () => lazy.LimaTabs.openOrFocus(win, editorURL(automation.id))]] });
  } catch (error) {
    lazy.showSidebarNotice(win, { title: `“${automation.title}” didn't run`, detail: String(error?.message ?? error), tone: "bad" });
  } finally {
    button?.removeAttribute("lima-acting");
  }
}

/** Open tabs in the sidebar folder named `name` in `win`, or null when there's none. */
function folderTabCount(win, name) {
  const want = String(name ?? "").trim().toLowerCase();
  const folder = [...(win?.gBrowser?.tabGroups ?? [])].find(group => group.isZenFolder && String(group.label ?? "").trim().toLowerCase() === want);
  return folder ? (folder.tabs ?? []).filter(tab => !tab.hasAttribute("zen-empty-tab")).length : null;
}

/** Tabs Clear All or Cleanup would look at: not Essentials, pinned or in a
 * folder, and not the one you're on (Clear All keeps it). */
function temporaryTabCount(win) {
  return [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.selected && !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab")
    && !tab.hasAttribute("zen-glance-tab") && !tab.group?.isZenFolder).length;
}

/** What running `automation` in `win` would do now, step by step, before
 * anything runs: { steps: [{ index, title, text, changes, problem }], skipped }. */
export function preview(win, automation) {
  const facts = { folderTabs: name => folderTabCount(win, name), temporaryTabs: temporaryTabCount(win),
    commandTitle: id => lazy.LimaCommands.get(id)?.title ?? null };
  return { steps: (automation?.steps ?? []).map((step, index) => ({ index: index + 1, title: STEP[step.type]?.title ?? step.type, ...consequence(step, facts) })),
    skipped: conditionProblem(automation, { folderTabs: facts.folderTabs }) };
}

/** Commands an automation step can run: no typing needed, not automations or connected tools. */
export function automationCommands() {
  return lazy.LimaCommands.list({ isPrivate: false }).filter(command => !command.id.startsWith("automation:") && !command.mcp
    && (!command.form || command.quick)).map(command => ({ id: command.id, title: command.title, description: command.description ?? "", group: command.group }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

export const editorURL = id => `about:lima?view=automations${id ? `&automation=${encodeURIComponent(id)}` : ""}`;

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
  const timed = automations.filter(automation => runnable(automation) && SCHEDULED.has(automation.trigger?.kind));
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
      if (win) runAndReport(win, automation, automation.trigger.kind === "interval" ? "interval" : "time");
    }
    scheduleTimes();
  }, wait);
}

// MARK: Sites

const BUTTON = "lima-automation-button";
const MENU = "lima-automation-menu";

const siteAutomations = url => automations.filter(automation => runnable(automation) && siteMatches(automation.trigger, url));

/** The bolt in the address field: shown while the page has a site
 * automation. One runs on click; several open a short list. */
function paintButton(win) {
  const button = win.document.getElementById(BUTTON);
  if (!button) return;
  const matches = siteAutomations(win.gBrowser.selectedBrowser?.currentURI?.spec ?? "");
  button.hidden = !matches.length;
  const label = matches.length === 1 ? `Run “${matches[0].title}”` : `${matches.length} automations for this site`;
  button.setAttribute("tooltiptext", label);
  button.setAttribute("aria-label", label);
}

function openButtonMenu(win, matches) {
  const doc = win.document;
  const popup = doc.getElementById(MENU);
  popup.replaceChildren();
  for (const automation of matches) {
    const item = doc.createXULElement("menuitem");
    item.setAttribute("label", automation.title);
    item.setAttribute("description", automationSummary(automation));
    item.addEventListener("command", () => runAndReport(win, automation, "toolbar"));
    popup.append(item);
  }
  popup.append(doc.createXULElement("menuseparator"));
  const edit = doc.createXULElement("menuitem");
  edit.setAttribute("label", "Edit Automations…");
  edit.addEventListener("command", () => lazy.LimaTabs.openOrFocus(win, editorURL()));
  popup.append(edit);
  popup.openPopup(doc.getElementById(BUTTON), "bottomright topright", 0, 4, false, false);
}

function installButton(win) {
  const doc = win.document;
  if (doc.getElementById(BUTTON)) return;
  const host = doc.getElementById("page-action-buttons");
  if (!host) return;
  const button = doc.createXULElement("hbox");
  button.id = BUTTON;
  button.className = "urlbar-page-action";
  button.setAttribute("role", "button");
  button.setAttribute("tabindex", "0");
  button.hidden = true;
  const image = doc.createXULElement("image");
  image.className = "urlbar-icon";
  button.append(image);
  const activate = event => {
    const matches = siteAutomations(win.gBrowser.selectedBrowser?.currentURI?.spec ?? "");
    if (!matches.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (matches.length === 1 && !event.altKey) runAndReport(win, matches[0], "toolbar");
    else openButtonMenu(win, matches);
  };
  button.addEventListener("click", event => { if (event.button === 0) activate(event); });
  button.addEventListener("contextmenu", event => {
    const matches = siteAutomations(win.gBrowser.selectedBrowser?.currentURI?.spec ?? "");
    if (!matches.length) return;
    event.preventDefault();
    openButtonMenu(win, matches);
  });
  button.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") activate(event); });
  host.prepend(button);
  const popup = doc.createXULElement("menupopup");
  popup.id = MENU;
  (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(popup);

  // The bolt follows the selected page; `auto` automations run once per tab.
  const listener = {
    onLocationChange(browser, webProgress, _request, location, flags) {
      if (!webProgress?.isTopLevel || (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) {
        if (browser === win.gBrowser.selectedBrowser) paintButton(win);
        return;
      }
      if (browser === win.gBrowser.selectedBrowser) paintButton(win);
      const tab = win.gBrowser.getTabForBrowser(browser);
      if (!tab || running.size) return;
      for (const automation of siteAutomations(location?.spec ?? "")) {
        if (!automation.trigger.auto) continue;
        const done = ranInTab.get(tab) ?? new Set();
        if (done.has(automation.id)) continue;
        done.add(automation.id);
        ranInTab.set(tab, done);
        runAndReport(win, automation, "site");
      }
    },
  };
  win.gBrowser.addTabsProgressListener(listener);
  const select = () => paintButton(win);
  win.gBrowser.tabContainer.addEventListener("TabSelect", select);
  win.addEventListener("unload", () => {
    win.gBrowser.removeTabsProgressListener(listener);
    win.gBrowser.tabContainer.removeEventListener("TabSelect", select);
  }, { once: true });
  paintButton(win);
}

// MARK: Coming back

let comeBackListening = false;
function listenForComeBack() {
  if (comeBackListening) return;
  comeBackListening = true;
  lazy.LimaComeBack.listen(() => {
    const due = automations.filter(automation => runnable(automation) && automation.trigger?.kind === "wake");
    const win = frontWindow();
    if (win) for (const automation of due) runAndReport(win, automation, "wake");
  });
}

async function sync() {
  synced = (async () => {
    automations = await lazy.LimaBridge.request("automation.list").catch(() => automations);
    registerCommands();
    for (const win of windows) {
      if (win.closed) continue;
      installShortcuts(win);
      paintButton(win);
    }
    scheduleTimes();
  })();
  return synced;
}

// MARK: Public API

// MARK: Teach Lima
//
// You show Lima what to do once: ⌘K commands, pages you open, and clicks
// and typing on pages (LimaTeachChild; never passwords). Done turns them
// into steps (teachSteps) and opens the editor, where you change any step
// and choose when it runs. Only in a regular window, never private ones.

const TEACHING = "lima.teach";
let teaching = null;
let taughtDraft = null;

function setTeachingFlag(on) {
  try { Services.ppmm.sharedData.set(TEACHING, on); Services.ppmm.sharedData.flush(); } catch {}
}

function paintTeachBar() {
  const win = teaching?.win;
  const bar = win?.document.getElementById("lima-teach-bar");
  if (!bar) return;
  const steps = teachSteps(teaching.events);
  bar.querySelector(".lima-teach-count").textContent = steps.length
    ? `${steps.length === 1 ? "1 step" : `${steps.length} steps`} so far`
    : "Do it once: run commands, open pages, click and type";
  bar.querySelector(".lima-teach-done").disabled = !steps.length;
}

function startTeaching(win) {
  if (!isRegular(win)) throw new Error("Teach Lima works in a regular window, not a private one.");
  if (teaching) stopTeaching(false);
  const doc = win.document;
  const html = tag => doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
  const bar = html("div");
  bar.id = "lima-teach-bar";
  bar.setAttribute("role", "status");
  const dot = html("span");
  dot.className = "lima-teach-dot";
  const label = html("strong");
  label.textContent = "Teaching Lima";
  const count = html("span");
  count.className = "lima-teach-count";
  const done = html("button");
  done.className = "lima-teach-done";
  done.textContent = "Done";
  done.addEventListener("click", () => stopTeaching(true));
  const cancel = html("button");
  cancel.className = "lima-teach-cancel";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => stopTeaching(false));
  bar.append(dot, label, count, done, cancel);
  doc.documentElement.append(bar);
  const events = [];
  const lastClick = new WeakMap();
  // Pages you go to yourself; a page a recorded click led to isn't another step.
  const progress = {
    onLocationChange(browser, webProgress, request, location, flags) {
      if (!webProgress?.isTopLevel || flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) return;
      if (!/^https?:/.test(location?.spec ?? "")) return;
      if (Date.now() - (lastClick.get(browser) ?? 0) < 4000) return;
      events.push({ kind: "open", url: location.spec });
      paintTeachBar();
    },
  };
  win.gBrowser.addTabsProgressListener(progress);
  const ran = (subject, topic, id) => {
    if (subject !== win || !id || id === "teach-lima" || id.startsWith("automation:")) return;
    const command = lazy.LimaCommands.get(id);
    if (!command || (command.form && !command.quick)) return;
    events.push({ kind: "command", id, title: command.title });
    paintTeachBar();
  };
  Services.obs.addObserver(ran, "lima-command-ran");
  teaching = { win, events, lastClick, bar, progress, ran };
  setTeachingFlag(true);
  Services.obs.notifyObservers(win, "lima-teach-started");
  win.addEventListener("unload", () => { if (teaching?.win === win) stopTeaching(false); }, { once: true });
  paintTeachBar();
}

function stopTeaching(keep) {
  const current = teaching;
  if (!current) return null;
  teaching = null;
  setTeachingFlag(false);
  try { current.win.gBrowser.removeTabsProgressListener(current.progress); } catch {}
  Services.obs.removeObserver(current.ran, "lima-command-ran");
  current.bar.remove();
  if (!keep) return null;
  const steps = teachSteps(current.events);
  if (!steps.length) return null;
  taughtDraft = { title: teachTitle(steps), trigger: { kind: "command" }, steps };
  lazy.LimaTabs.openOrFocus(current.win, `${editorURL("new")}&taught=1`);
  return taughtDraft;
}

/** ⌘K: Teach Lima, and Done/Cancel while teaching. */
function teachCommands() {
  return [
    { id: "teach-lima", title: "Teach Lima", description: "Do something once and Lima writes it as an automation you can schedule",
      icon: "bolt", group: "Automations", aliases: ["record automation", "record", "macro", "show lima", "automate this"],
      available: ctx => !teaching && isRegular(ctx?.win), run: ctx => { startTeaching(ctx.win); return { notice: "Teaching Lima: do it once, then press Done" }; } },
    { id: "teach-lima-done", title: "Done Teaching Lima", description: "Turn what you did into an automation",
      icon: "check", group: "Automations", aliases: ["stop recording", "finish teaching"],
      available: () => !!teaching, run: () => { stopTeaching(true); return undefined; } },
  ];
}

export const LimaAutomations = {
  run,
  startTeaching,
  stopTeaching,
  teachCommands,
  get teaching() { return teaching ? { events: [...teaching.events], steps: teachSteps(teaching.events) } : null; },
  /** The editor asks once for what you just taught. */
  takeTaughtDraft() { const draft = taughtDraft; taughtDraft = null; return draft; },
  /** A click or typing a page saw (LimaTeachParent). */
  teachAction(browser, { url, action } = {}) {
    if (!teaching || browser.ownerDocument?.defaultView !== teaching.win) return;
    if (!action || !/^https?:/.test(url ?? "")) return;
    if (action.kind === "click") teaching.lastClick.set(browser, Date.now());
    if (action.kind === "key") teaching.lastClick.set(browser, Date.now());
    teaching.events.push({ kind: "page", url, action });
    paintTeachBar();
  },
  preview,
  automationCommands,
  failureText,
  editorURL,
  sync,
  /** The automations as last loaded. */
  list: () => automations,
  shortcutOwner,
  /** Site automations for `url`, for the address-field bolt. */
  forSite: url => siteAutomations(url),
  /** Scheduled automations by next run, with the trigger in words. */
  schedule(now = new Date()) {
    return automations.filter(automation => runnable(automation) && SCHEDULED.has(automation.trigger?.kind))
      .map(automation => ({ id: automation.id, title: automation.title, when: triggerSummary(automation.trigger), at: +nextDue(automation.trigger, now) || null }))
      .filter(item => item.at).sort((a, b) => a.at - b.at);
  },

  /** A regular window: shortcuts, and (once) the launch trigger. */
  install(win) {
    if (!isRegular(win) || windows.has(win)) return;
    windows.add(win);
    win.addEventListener("unload", () => windows.delete(win), { once: true });
    if (windows.size === 1 && !this.listening) {
      this.listening = true;
      for (const command of teachCommands()) {
        try { lazy.LimaCommands.register(command); } catch (error) { Services.console.logStringMessage(`[lima] teach command: ${error}`); }
      }
      lazy.LimaBridge.onEvent(message => { if (message.event === "automation.changed") sync(); });
    }
    try { installButton(win); } catch (error) { Services.console.logStringMessage(`[lima] automation button: ${error}`); }
    listenForComeBack();
    (synced ?? sync()).then(() => {
      installShortcuts(win);
      paintButton(win);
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
