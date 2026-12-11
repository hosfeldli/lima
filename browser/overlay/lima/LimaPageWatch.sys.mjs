/* Watch part of a page: "Tell me when this changes".
 *
 * You choose a part with the picker (LimaPageParts), how often to check
 * (every 15 minutes to once a day) and when to tell you (any change, a
 * number going above or below a value, the text containing something).
 * Watches are kept in the runtime's encrypted store with each one's history
 * (PageWatches.swift), and listed in Settings → Browsing → Watches and ⌘K.
 *
 * A check loads the page in a hidden browser of its own: in the watched
 * page's container (so it's signed in as you are there), sandboxed (no
 * plug-ins, pop-ups, downloads, dialogs or form posts), muted, never added
 * to history, given 45 seconds and a memory cap, and closed straight after.
 * It finds the part again by its selector, or by the words next to it
 * (ui/page-parts.sys.mjs), compares, and tells you through a macOS
 * notification and a Lima toast, with what changed.
 *
 * Watches run only while Lima is open: Lima has no background daemon. A
 * check that was due while Lima was closed runs soon after it opens. None
 * runs in Low Power Mode or on battery below 20 %. */

import {
  WATCH_CONDITIONS, WATCH_INTERVALS, clampInterval, conditionLabel, diffSummary, dueWatches, evaluateWatch, intervalLabel,
  nextCheckAt, powerAllows,
} from "resource://lima/ui/page-parts.sys.mjs";
import { buildSchemaForm } from "resource://lima/ui/schema-form.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  HiddenFrame: "resource://gre/modules/HiddenFrame.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
  LimaPageParts: "resource://lima/LimaPageParts.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  actorOf: "resource://lima/LimaPageParts.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  pickable: "resource://lima/LimaPageParts.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
});

const SHEET = "resource://lima/page-parts.css";
const CHECK_MS = 45_000;
const MEMORY_CAP = 768 * 1024 * 1024;
/** No sooner than this after Lima starts, so opening Lima stays quick. */
const START_DELAY_MS = 60_000;
/** nsSandboxFlags: pop-ups, plug-ins, form posts, pointer and orientation
 * lock, presentation, dialogs, downloads and custom protocols. Scripts stay,
 * since many pages draw their content with them. */
const SANDBOX = 0x2 | 0x8 | 0x20 | 0x40 | 0x1000 | 0x2000 | 0x10000 | 0x20000 | 0x40000;
export const SETTINGS_URL = "about:lima?view=integrations&section=browsing";

function log(message) {
  Services.console.logStringMessage(`[lima] watch: ${message}`);
}

const frontWindow = () => lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
  .find(win => !win.closed && !win.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) ?? null;

const containerName = id => {
  if (!id) return "";
  try { return lazy.ContextualIdentityService.getUserContextLabel(id) || ""; } catch { return ""; }
};
const containerExists = id => !id || !!lazy.ContextualIdentityService.getPublicIdentityFromId(id);

const state = { started: false, timer: null, running: new Set(), frame: null, power: null, notices: [], checks: 0 };

/** What a watch is called: the words next to its part, or its page. */
export function watchName(watch) {
  return watch.part?.label || watch.title || (() => { try { return new URL(watch.url).host; } catch { return "A page"; } })();
}

const WATCH_FORM = {
  type: "object", required: ["interval", "condition", "value"],
  properties: {
    interval: { title: "Check", oneOf: WATCH_INTERVALS.map(([value, title]) => ({ const: value, title })), default: 60 },
    condition: { title: "Tell me when", oneOf: WATCH_CONDITIONS.map(([value, title]) => ({ const: value, title })), default: "any" },
    value: { title: "Number or text", type: "string", description: "For “goes above”, “goes below” and “contains”" },
  },
};

/** The form's choices as a watch's interval and condition, or an error. */
export function watchChoices(values) {
  const kind = WATCH_CONDITIONS.some(([value]) => value === values?.condition) ? values.condition : "any";
  const text = String(values?.value ?? "").trim();
  if ((kind === "above" || kind === "below") && !Number.isFinite(Number(text.replace(/,/g, "")))) return { error: "Write the number to compare with." };
  if ((kind === "above" || kind === "below") && !text) return { error: "Write the number to compare with." };
  if (kind === "contains" && !text) return { error: "Write the text to look for." };
  return { interval: clampInterval(values?.interval ?? 60), condition: kind === "any" ? { kind } : { kind, value: kind === "contains" ? text : text.replace(/,/g, "") } };
}

export const LimaPageWatch = {
  /** Once, at the first window: the schedule. */
  start() {
    if (state.started) return;
    state.started = true;
    lazy.LimaBridge.onEvent(({ event }) => {
      if (event === "host.connected" || event === "watches.changed") this.schedule();
    });
    this.schedule(START_DELAY_MS);
  },

  async list() {
    try { return await lazy.LimaBridge.request("watches.list"); } catch { return []; }
  },

  /** The next check, when the soonest watch is due (never sooner than `minimum`). */
  async schedule(minimum = 5_000) {
    if (state.timer) lazy.clearTimeout(state.timer);
    state.timer = null;
    const watches = (await this.list()).filter(watch => !watch.paused);
    if (!watches.length) return;
    const now = Date.now();
    const soonest = Math.min(...watches.map(watch => nextCheckAt(watch, now)));
    const wait = Math.max(minimum, Math.min(6 * 3600_000, soonest - now));
    // When due, the checks wait for an idle Mac on power (LimaBackground).
    state.timer = lazy.setTimeout(() => {
      state.timer = null;
      lazy.LimaBackground.register("page-watches", async signal => { if (!signal.aborted) await this.runDue(); });
      lazy.LimaBackground.request("page-watches");
    }, wait);
  },

  /** Checks every watch that's due, one at a time. */
  async runDue({ now = Date.now() } = {}) {
    const due = dueWatches(await this.list(), now);
    const results = [];
    for (const watch of due) results.push(await this.check(watch));
    await this.schedule(30_000);
    return results;
  },

  async power() {
    if (state.power) return state.power;
    try { return await lazy.LimaBridge.request("watches.power"); } catch { return null; }
  },

  /** Tests stand in for the Mac's power state. */
  setTestPower(power) { state.power = power; },

  /** One check: the page in a hidden browser, the part's text, compared. */
  async check(watch, { force = false } = {}) {
    if (state.running.has(watch.id)) return { id: watch.id, skipped: "running" };
    state.running.add(watch.id);
    const record = check => lazy.LimaBridge.request("watches.record", { id: watch.id, check: { at: Date.now(), notified: false, changed: false, summary: "", found: false, ...check } });
    try {
      if (!force && !powerAllows(await this.power())) {
        await record({ skipped: "battery" });
        return { id: watch.id, skipped: "battery" };
      }
      if (!containerExists(watch.userContextId)) {
        await record({ skipped: "container" });
        return { id: watch.id, skipped: "container" };
      }
      state.checks++;
      const read = await this.load(watch);
      if (read.skipped) { await record({ skipped: read.skipped }); return { id: watch.id, skipped: read.skipped }; }
      const before = watch.lastValue ?? null;
      const after = read.found ? read.text : null;
      const verdict = evaluateWatch(watch, before, after);
      const summary = verdict.changed ? diffSummary(before, after) : "";
      await record({ value: after, found: !!read.found, changed: verdict.changed, notified: verdict.notify, summary,
        skipped: read.found ? undefined : "missing" });
      if (verdict.notify) this.notify(watch, before, after, summary);
      return { id: watch.id, ...verdict, value: after, summary, sandboxed: read.sandboxed, userContextId: read.userContextId,
        ...(read.found ? {} : { skipped: "missing" }) };
    } catch (error) {
      log(`check ${watch.id}: ${error}`);
      try { await record({ skipped: "error" }); } catch {}
      return { id: watch.id, skipped: "error", error: String(error?.message ?? error) };
    } finally {
      state.running.delete(watch.id);
    }
  },

  /** Loads `watch.url` in a hidden, sandboxed browser and reads the part. */
  async load(watch) {
    state.frame ??= new lazy.HiddenFrame();
    const host = await state.frame.get();
    const doc = host.document;
    const browser = doc.createXULElement("browser");
    for (const [name, value] of Object.entries({
      type: "content", remote: "true", maychangeremoteness: "true", messagemanagergroup: "lima-watch",
      nodefaultsrc: "true", disableglobalhistory: "true", disablehistory: "true", usercontextid: String(watch.userContextId || 0),
    })) browser.setAttribute(name, value);
    Object.assign(browser.style, { width: "1280px", height: "900px" });
    doc.documentElement.append(browser);
    let sandboxed = false;
    try {
      try { browser.browsingContext.sandboxFlags = SANDBOX; sandboxed = true; } catch (error) { log(`sandbox: ${error}`); }
      try { browser.mute?.(); } catch {}
      const uri = Services.io.newURI(watch.url);
      browser.loadURI(uri, { triggeringPrincipal: Services.scriptSecurityManager.createContentPrincipal(uri, { userContextId: watch.userContextId || 0 }) });
      const deadline = Date.now() + CHECK_MS;
      const wait = ms => new Promise(resolve => lazy.setTimeout(resolve, ms));
      // The page's own document, then a moment for scripts to draw it.
      while (Date.now() < deadline) {
        const global = browser.browsingContext?.currentWindowGlobal;
        if (global && !global.isInitialDocument && /^https?:/.test(global.documentURI?.spec ?? "") && !browser.webProgress?.isLoadingDocument) break;
        await wait(200);
      }
      if (await this.overMemory(browser)) return { skipped: "memory" };
      const actor = lazy.actorOf(browser);
      if (!actor) return { found: false, sandboxed };
      const answer = await Promise.race([
        actor.sendQuery("part:read", { part: watch.part, wait: Math.max(1000, Math.min(10_000, deadline - Date.now())) }),
        wait(Math.max(1000, deadline - Date.now())).then(() => ({ found: false, text: null })),
      ]);
      if (await this.overMemory(browser)) return { skipped: "memory" };
      return { ...answer, sandboxed, userContextId: browser.browsingContext?.originAttributes?.userContextId ?? null };
    } finally {
      browser.remove();
    }
  },

  /** Whether the hidden page's process grew past the cap. */
  async overMemory(browser) {
    const pid = browser.browsingContext?.currentWindowGlobal?.osPid;
    if (!pid) return false;
    try {
      const info = await ChromeUtils.requestProcInfo();
      const child = info.children.find(item => item.pid === pid);
      return !!child && child.memory > MEMORY_CAP;
    } catch { return false; }
  },

  /** Tells you: a toast in the front window, and a macOS notification. */
  notify(watch, before, after, summary) {
    const name = watchName(watch);
    const title = `${name} changed`;
    const detail = summary || String(after ?? "").slice(0, 120);
    state.notices.push({ id: watch.id, title, detail, at: Date.now() });
    const win = frontWindow();
    const open = () => { const target = frontWindow(); if (target) lazy.LimaTabs.openOrFocus(target, watch.url); };
    if (win) {
      lazy.showSidebarNotice(win, { title, detail, duration: 15_000,
        actions: [["Open", open], ["History", () => lazy.LimaTabs.openOrFocus(frontWindow() ?? win, SETTINGS_URL)]] });
    }
    try {
      const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
      alert.init(`lima-watch-${watch.id}`, null, title, detail, true);
      Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService).showAlert(alert, {
        observe(_subject, topic) { if (topic === "alertclickcallback") open(); },
      });
    } catch (error) { log(`notification: ${error}`); }
  },

  /** What was said, for tests. */
  notices() { return [...state.notices]; },
  stats() { return { checks: state.checks, scheduled: !!state.timer }; },
  /** Hidden browsers still open (none between checks). */
  async leftovers() {
    if (!state.frame) return 0;
    return (await state.frame.get()).document.querySelectorAll("browser").length;
  },

  /** Saves a new watch on `browser`'s page for `part`. The text it has now
   * is the first value, so the next check can tell. */
  async create(win, browser, part, choices) {
    const url = browser.currentURI?.spec ?? "";
    if (!/^https?:/.test(url) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Watches are for web pages, outside private windows.");
    const userContextId = browser.browsingContext?.originAttributes?.userContextId ?? 0;
    const now = Date.now();
    const watch = {
      id: Services.uuid.generateUUID().toString().slice(1, -1), url, title: String(browser.contentTitle || "").slice(0, 300),
      part: { selector: part.selector, label: part.label ?? "", tag: part.tag }, interval: choices.interval, condition: choices.condition,
      userContextId, container: containerName(userContextId), createdAt: now, lastCheckedAt: now, lastValue: part.text ?? null,
      paused: false, history: [],
    };
    const saved = await lazy.LimaBridge.request("watches.put", { watch });
    await lazy.LimaBridge.request("watches.record", { id: saved.id, check: { at: now, value: part.text ?? null, found: true, changed: false, notified: false, summary: "Started watching" } });
    lazy.showSidebarNotice(win, { title: `Watching ${watchName(saved)}`, detail: `${intervalLabel(saved.interval)} · ${conditionLabel(saved.condition).toLowerCase()} · while Lima is open`,
      actions: [["Undo", () => lazy.LimaBridge.request("watches.delete", { id: saved.id })], ["Watches", () => lazy.LimaTabs.openOrFocus(win, SETTINGS_URL)]] });
    this.schedule();
    return saved;
  },

  /** Right-click → Watch This Part…: the picker, then how often and when. */
  async watchFromPage(win, browser = win.gBrowser.selectedBrowser, preset = null) {
    if (!lazy.pickable(win, browser)) throw new Error("Watches are for web pages, outside private windows.");
    const part = await lazy.LimaPageParts.pick(browser, { hint: "Choose the part to watch" });
    if (!part) return null;
    const choices = preset ?? await this.askChoices(win, part);
    if (!choices) return null;
    return this.create(win, browser, part, choices);
  },

  /** The small sheet over the page: Check, Tell me when, Number or text. */
  askChoices(win, part) {
    const doc = win.document;
    try { win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AUTHOR_SHEET); } catch {}
    doc.getElementById("lima-watch-sheet")?.remove();
    const HTML = "http://www.w3.org/1999/xhtml";
    const make = (tag, props = {}, ...children) => {
      const node = doc.createElementNS(HTML, tag);
      for (const [key, value] of Object.entries(props)) {
        if (key === "text") node.textContent = value;
        else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value);
      }
      node.append(...children);
      return node;
    };
    return new Promise(resolve => {
      const form = buildSchemaForm(doc, WATCH_FORM, { idPrefix: "lima-watch" });
      const error = make("p", { class: "lima-watch-error", role: "alert" });
      const finish = value => { sheet.remove(); resolve(value); };
      const submit = () => {
        const choices = watchChoices(form.read());
        if (choices.error) { error.textContent = choices.error; return; }
        finish(choices);
      };
      const sheet = make("div", { id: "lima-watch-sheet", role: "dialog", "aria-label": "Watch this part" },
        make("h2", { text: "Tell me when this changes" }),
        make("p", { class: "lima-watch-part", text: part.label ? `${part.label}: ${String(part.text ?? "").slice(0, 80)}` : String(part.text ?? "").slice(0, 100) }),
        form.node, error,
        make("p", { class: "lima-watch-note", text: "Checks run only while Lima is open." }),
        make("div", { class: "lima-watch-actions" },
          make("button", { type: "button", onclick: () => finish(null) }, "Cancel"),
          make("button", { type: "button", class: "lima-watch-primary", onclick: submit }, "Watch")));
      sheet.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.preventDefault(); finish(null); }
        else if (event.key === "Enter" && event.target.localName !== "textarea") { event.preventDefault(); submit(); }
      });
      doc.documentElement.append(sheet);
      win.limaWatchSheet = { sheet, form, submit, cancel: () => finish(null) };
      form.focus?.();
    });
  },

  /** ⌘K: watch, check now, and the list. */
  commands() {
    const page = ctx => lazy.pickable(ctx?.win, ctx?.win?.gBrowser?.selectedBrowser);
    return [
      { id: "watch-part", title: "Watch Part of This Page", description: "Choose a part; Lima tells you when it changes (while Lima is open)",
        icon: "bell", group: "Tools", contexts: ["page"], aliases: ["watch", "tell me when this changes", "monitor", "price alert", "track changes", "notify on change"],
        available: page, form: WATCH_FORM,
        run: async (ctx, values) => {
          const choices = watchChoices(values);
          if (choices.error) throw new Error(choices.error);
          ctx.close?.();
          await this.watchFromPage(ctx.win, ctx.win.gBrowser.selectedBrowser, choices);
        } },
      { id: "watch-check", title: "Check Watches Now", description: "Check every watched part of a page now", icon: "bell", group: "Tools",
        aliases: ["watches", "check watches", "refresh watches"], available: () => true,
        run: async () => {
          const watches = (await this.list()).filter(watch => !watch.paused);
          if (!watches.length) return { notice: "No watches yet. Right-click a page → Send To → Watch This Part…" };
          let changed = 0;
          for (const watch of watches) if ((await this.check(watch, { force: true })).notify) changed++;
          return { notice: `Checked ${watches.length === 1 ? "1 watch" : `${watches.length} watches`}${changed ? ` · ${changed} changed` : " · no changes"}` };
        } },
      { id: "watch-list", title: "Show Watches", description: "Settings → Browsing → Watches: each watch, its history, pause and remove",
        icon: "bell", group: "Settings", aliases: ["watches", "watched pages", "watch list"], available: () => true,
        run: ctx => { lazy.LimaTabs.openOrFocus(ctx.win, SETTINGS_URL); } },
    ];
  },

  /** Settings → Browsing → Watches (the "watches" browser request). */
  async handle(win, { action = "list", id = "", interval = null } = {}) {
    const find = async () => (await this.list()).find(watch => watch.id === id);
    if (action === "delete") await lazy.LimaBridge.request("watches.delete", { id });
    else if (action === "pause" || action === "resume" || action === "interval") {
      const watch = await find();
      if (!watch) throw new Error("That watch is gone.");
      if (action === "interval") watch.interval = clampInterval(interval);
      else watch.paused = action === "pause";
      await lazy.LimaBridge.request("watches.put", { watch });
    } else if (action === "check") {
      const watch = await find();
      if (!watch) throw new Error("That watch is gone.");
      await this.check(watch, { force: true });
    }
    this.schedule();
    const watches = await this.list();
    return {
      note: "Lima checks while it's open (it has no background service). A check that was due while Lima was closed runs soon after it opens, and none runs in Low Power Mode or on battery below 20 %.",
      intervals: WATCH_INTERVALS,
      watches: watches.map(watch => ({ ...watch, name: watchName(watch), conditionLabel: conditionLabel(watch.condition),
        intervalLabel: intervalLabel(watch.interval), nextAt: watch.paused ? null : nextCheckAt(watch),
        history: (watch.history ?? []).slice(-30).reverse() })),
    };
  },
};
