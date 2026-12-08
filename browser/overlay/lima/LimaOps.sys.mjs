/* The browser's half of the operations journal (native OperationsJournal).
 *
 * Lima keeps the last 30 minutes of what it did, in memory, for Report Issue
 * (Settings → About Lima) and for freeze and crash reports. This feeds it:
 * commands (with how they went and how long they took), Cleanup, Clear All
 * and Undo, tabs opened, closed and switched to, folder moves, downloads,
 * errors in Lima's own code, and the runtime coming and going.
 *
 * Pages appear only as their site ("switched to a tab on github.com"):
 * never an address, a title, what you typed or a note. Private windows
 * never feed it. Entries wait here and go to the runtime in one batch a few
 * seconds later (never per frame); nothing is written to disk. */

import { onSite, scrubDetail, limaSource, siteName } from "resource://lima/ui/report-issue.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaSiteHealth: "resource://lima/LimaSiteHealth.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

/** Entries wait this long, so a burst (a Cleanup of 40 tabs) is one call. */
const FLUSH_MS = 4000;
/** And never more than this many at once. */
const BATCH = 200;
/** Held at most this many while the runtime is away. */
const HOLD = 1000;
let pending = [];
let timer = null;
let started = false;
let closing = false;

const isPrivate = win => {
  try { return !!win && lazy.PrivateBrowsingUtils.isWindowPrivate(win); } catch { return false; }
};

function flush({ closing: quitting = false } = {}) {
  timer = null;
  if (!pending.length && !quitting) return;
  const entries = pending.splice(0, BATCH);
  lazy.LimaBridge.request("diagnostics.ops", { entries, ...(quitting ? { closing: true } : {}) }).catch(() => {
    // The runtime is away (starting, restarting): keep them for the next batch.
    if (!closing) pending = [...entries, ...pending].slice(-HOLD);
  });
  if (pending.length) schedule();
}

function schedule() {
  if (timer || closing) return;
  timer = lazy.setTimeout(() => flush(), FLUSH_MS);
}

const tabUrl = tab => {
  try { return lazy.tabURL(tab) ?? tab?.linkedBrowser?.currentURI?.spec ?? ""; } catch { return ""; }
};

// MARK: Errors in Lima's own code

const consoleListener = {
  observe(message) {
    if (!(message instanceof Ci.nsIScriptError)) return;
    // Errors only, from Lima's files only, never from a private window.
    if (message.flags & (Ci.nsIScriptError.warningFlag | Ci.nsIScriptError.infoFlag)) return;
    if (message.isFromPrivateWindow) return;
    const where = limaSource(message.sourceName, message.lineNumber);
    if (!where) return;
    LimaOps.note("error", `${message.errorMessage} (${where})`);
  },
  QueryInterface: ChromeUtils.generateQI(["nsIConsoleListener"]),
};

// MARK: Downloads (the public list only; private windows have their own)

const downloadView = {
  onDownloadAdded(download) {
    LimaOps.note("download", `started ${onSite("a download", download.source?.url)}`);
  },
  onDownloadChanged(download) {
    if (!download.stopped || download.limaOpsNoted) return;
    download.limaOpsNoted = true;
    const outcome = download.succeeded ? "ok" : download.canceled ? "canceled" : download.error ? "failed" : "stopped";
    LimaOps.note("download", `finished ${onSite("a download", download.source?.url)}`, { outcome });
  },
};

export const LimaOps = {
  FLUSH_MS,

  /** Once: errors, downloads, the runtime, and a clean quit. */
  start() {
    if (started) return;
    started = true;
    try { Services.console.registerListener(consoleListener); } catch (error) { console.error("[lima] ops: console", error); }
    lazy.Downloads.getList(lazy.Downloads.PUBLIC).then(list => list.addView(downloadView)).catch(() => {});
    lazy.LimaBridge.onEvent(message => {
      if (message.event === "host.disconnected") this.note("window", "the runtime stopped; Lima reconnects on the next request");
    });
    // Saying so lets the runtime tell a quit from a crash.
    Services.obs.addObserver(() => {
      if (timer) { timer = null; }
      flush({ closing: true });
      closing = true;
      try { Services.console.unregisterListener(consoleListener); } catch {}
    }, "quit-application-granted");
  },

  /** Something Lima did. `detail` is reduced to site names before it's
   * kept; `win` (when given) drops it for a private window. */
  note(kind, detail, { win = null, outcome = null, ms = null, isPrivate: privateEntry = false } = {}) {
    if (closing || privateEntry || isPrivate(win)) return;
    const entry = { at: Date.now(), kind: String(kind).slice(0, 24), detail: scrubDetail(detail) };
    if (outcome) entry.outcome = String(outcome).slice(0, 24);
    if (Number.isFinite(ms)) entry.ms = Math.max(0, Math.round(ms));
    pending.push(entry);
    if (pending.length > HOLD) pending.splice(0, pending.length - HOLD);
    if (pending.length >= BATCH) flush(); else schedule();
  },

  /** Runs `work` and notes how it went and how long it took. */
  async time(kind, name, work, { win = null } = {}) {
    const at = Date.now();
    try {
      const result = await work();
      this.note(kind, name, { win, outcome: "ok", ms: Date.now() - at });
      return result;
    } catch (error) {
      this.note(kind, `${name}: ${error?.message ?? error}`, { win, outcome: "failed", ms: Date.now() - at });
      throw error;
    }
  },

  /** Every normal window: its tabs, by site. Private windows are skipped. */
  install(win) {
    if (!win?.gBrowser || win.limaOps || isPrivate(win)) return;
    win.limaOps = true;
    const container = win.gBrowser.tabContainer;
    const skip = tab => tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab");
    container.addEventListener("TabOpen", event => {
      if (!skip(event.target)) this.note("tab", "opened a tab", { win });
    });
    container.addEventListener("TabClose", event => {
      if (!skip(event.target) && !win.closing) this.note("tab", `closed ${onSite("a tab", tabUrl(event.target))}`, { win });
    });
    container.addEventListener("TabSelect", event => {
      if (!skip(event.target)) this.note("tab", `switched to ${onSite("a tab", tabUrl(event.target))}`, { win });
    });
    win.addEventListener("unload", () => this.note("window", "a window closed"), { once: true });
    this.note("window", "a window opened", { win });
  },

  /** "2 tabs (github.com, nytimes.com)": a count and sites, nothing else. */
  describeTabs(tabs) {
    const list = [...(tabs ?? [])];
    const sites = [...new Set(list.map(tab => siteName(tabUrl(tab))).filter(Boolean))].slice(0, 5);
    const count = `${list.length} ${list.length === 1 ? "row" : "rows"}`;
    return sites.length ? `${count} (${sites.join(", ")})` : count;
  },

  REPORT_URL: "about:lima?view=integrations&section=about&report=1",

  /** Settings → About Lima with Report Issue open, in a normal window
   * (a private window never sends a report). */
  openReportIssue(win) {
    const target = isPrivate(win) ? lazy.BrowserWindowTracker.getTopWindow({ private: false }) : win;
    if (!target) return;
    // The page you were on, for the report's "This page" (never a private window's).
    try { lazy.LimaSiteHealth.noteReportTarget(isPrivate(win) ? null : win.gBrowser?.selectedBrowser); } catch {}
    target.focus();
    // The sheet opens over Settings, not under Lima Search.
    try { lazy.LimaSearchPanel.panelFor(target)?.close({ restoreFocus: false }); } catch {}
    // Settings already on this page: open the sheet without reloading.
    const tab = [...target.gBrowser.tabs].find(item => !item.closing && tabUrl(item).startsWith("about:lima?view=integrations&section=about"));
    if (tab) {
      target.gBrowser.selectedTab = tab;
      tab.linkedBrowser.loadURI(Services.io.newURI(this.REPORT_URL), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      return;
    }
    lazy.LimaTabs.openOrFocus(target, this.REPORT_URL);
  },

  /** Help → Report Issue… in the menu bar. */
  helpMenu(win) {
    const doc = win?.document;
    const popup = doc?.getElementById("menu_HelpPopup");
    if (!popup || doc.getElementById("lima-report-issue")) return;
    const item = doc.createXULElement("menuitem");
    item.id = "lima-report-issue";
    item.setAttribute("label", "Report Issue…");
    item.addEventListener("command", () => this.openReportIssue(win));
    const after = doc.getElementById("feedbackPage") ?? doc.getElementById("helpFeedbackPage") ?? doc.getElementById("menu_HelpPopup_reportPhishingtoolmenu");
    if (after?.parentNode === popup) after.after(item); else popup.prepend(item);
  },

  /** Lima's own tests: what's waiting, and sending it now. */
  pendingForTests() { return pending.map(entry => ({ ...entry })); },
  flushForTests() { if (timer) { timer = null; } flush(); },
};
