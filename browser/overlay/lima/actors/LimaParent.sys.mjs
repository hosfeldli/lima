import { UTILITY_SHORTCUTS } from "resource://lima-ui/sidebar-appearance.sys.mjs";
/* Parent half of the about:lima bridge. Requests are limited to the
 * runtime namespaces the Lima UI needs; host lifecycle is never exposed. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaNotebookSync: "resource://lima/LimaNotebookSync.sys.mjs",
  LimaNoteMentions: "resource://lima/LimaNoteMentions.sys.mjs",
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaNoteScripts: "resource://lima/LimaNoteScripts.sys.mjs",
  LimaPageRules: "resource://lima/LimaPageRules.sys.mjs",
});

const ALLOWED_PREFIXES = [
  "notes.", "research.", "automation.", "search.", "capture.", "audio.", "media.", "tools.",
  "storage.", "capabilities.", "pages.",
];
const ALLOWED_METHODS = new Set(["host.hello", "legacy.revealStudio"]);
const PERSONAL_METHODS = new Set(["mcp.external", "mcp.access.connections", "mcp.access.setEnabled", "mcp.access.disconnect",
  "mcp.access.activity", "mcp.access.undo", "mcp.access.disclaimer", "mcp.access.unverified",
  "mcp.access.presets", "mcp.access.arrange", "mcp.access.savePreset", "mcp.access.deletePreset", "mcp.access.applyKinds", "mcp.connection.signIn", "mcp.connection.finishSignIn", "mcp.connection.signOut",
  "mcp.connection.list", "mcp.connection.add", "mcp.connection.remove", "mcp.connection.inspect", "mcp.connection.tool",
  "mcp.connection.resource", "mcp.connection.cancel", "mcp.connection.pin", "mcp.connection.diagnose", "clipboard.settings", "clipboard.clear", "shortcuts.extract", "shortcuts.search", "shortcuts.quickNote", "shortcuts.grammar", "shortcuts.status", "grammar.status", "grammar.settings", "grammar.apply",
  "system.permissions", "system.openSettings", "system.previousApp", "support.report", "support.compose", "support.send", "support.diagnostics", "data.export", "data.exportConversations", "storage.restoreSnapshot",
  "storage.exportRecoveryKey", "storage.snapshotNow", "storage.verifySnapshot", "storage.snapshots", "sync.status", "sync.setKind", "sync.pair",
  "storage.restoreSafety", "storage.safetySnapshotNow",
]);

/** The Cookbook's recipes, from the Cookbook's own page only (not a private window). */
const COOKBOOK_METHODS = new Set(["cookbook.list", "cookbook.get", "cookbook.put", "cookbook.delete"]);

/** On-device learning, from Lima's pages: Settings reads and changes it;
 * the Notebook and Rewind teach it and ask it for suggestions. */
const LEARNING_SETTINGS = new Set(["learning.snapshot", "learning.forget", "learning.rollback", "learning.reset"]);
const LEARNING_METHODS = new Set([...LEARNING_SETTINGS, "learning.record", "learning.noteSuggestions", "learning.sessionRelevance"]);

function isWelcomePage(spec) {
  return spec === "about:lima?view=welcome";
}

function isImportPage(spec) {
  return isWelcomePage(spec) || spec === "about:lima?view=import";
}

/** Opens a macOS privacy pane through the runtime (no "open this link?"
 * prompt); falls back to the external-protocol handler if it is offline. */
async function openPrivacyPane(pane, anchor) {
  try {
    await lazy.LimaBridge.request("system.openSettings", { pane });
  } catch {
    const page = Services.io.newURI(`x-apple.systempreferences:com.apple.preference.security?${anchor}`);
    Cc["@mozilla.org/uriloader/external-protocol-service;1"].getService(Ci.nsIExternalProtocolService)
      .loadURI(page, Services.scriptSecurityManager.getSystemPrincipal());
  }
  return null;
}

function isSettingsPage(spec) {
  return !!spec?.startsWith("about:lima?") && new URL(spec).searchParams.get("view") === "integrations";
}

const actors = new Set();
let unsubscribe = null;

function ensureEventPump() {
  if (unsubscribe) return;
  unsubscribe = lazy.LimaBridge.onEvent(message => {
    // Legacy archive events and browser-internal routing stay in chrome.
    if (/^(chat|agent|agents|workspace|schedule|prompt|task)\./.test(message.event)) return;
    broadcastToLimaPages(message.event, message.data);
  });
  // Open Lima pages switch light/dark live.
  lazy.LimaAppearance.subscribe(theme => broadcastToLimaPages("ui.theme", theme));

}

/** Browser-side events for open about:lima pages (e.g. bookmark changes). */
export function broadcastToLimaPages(event, data = null) {
  for (const actor of actors) {
    try {
      actor.sendAsyncMessage("event", { event, data });
    } catch {
      actors.delete(actor);
    }
  }
}

/** A picture from this Mac for a page's notes.image.add: the page may
 * suggest a path, but you pick the file. */
async function pickImage(win, suggested) {
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  picker.init(win.browsingContext, "Choose a picture", Ci.nsIFilePicker.modeOpen);
  picker.appendFilters(Ci.nsIFilePicker.filterImages);
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(decodeURI(String(suggested ?? "").replace(/^file:\/\//, "")));
    if (file.parent?.exists()) picker.displayDirectory = file.parent;
    picker.defaultString = file.leafName;
  } catch {}
  return new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null)));
}

export class LimaParent extends JSWindowActorParent {
  /** The address this document was loaded with. The child says hello as
   * its document element is inserted, before any page script runs, so this
   * is never an address the page changed to with history.replaceState. */
  #loadedSpec = null;

  /** Which Lima page is asking: always the address it was loaded with. */
  #pageSpec() {
    return this.#loadedSpec ?? "";
  }

  actorCreated() {
    this.#loadedSpec = this.manager?.documentURI?.spec ?? null;
    actors.add(this);
    ensureEventPump();
  }

  didDestroy() {
    actors.delete(this);
  }

  /** Whether this actor's document is an about:lima page, judged here in the
   * parent. The child checks too, but it runs in the privileged-about
   * process other about: pages share, so its word alone isn't enough. */
  #fromLimaPage() {
    const uri = this.manager?.documentURI;
    return !!uri && uri.schemeIs("about") && uri.pathQueryRef.split(/[?#]/)[0] === "lima" &&
      this.browsingContext?.top === this.browsingContext;
  }

  async receiveMessage(message) {
    if (!this.#fromLimaPage()) {
      Services.console.logStringMessage(`[lima] refused ${message.name} from ${this.manager?.documentURI?.spec ?? "an unknown page"}`);
      return message.name === "request" ? { ok: false, code: "not_authorized", message: "Only Lima pages can use Lima." } : null;
    }
    switch (message.name) {
      case "hello":
        return null;
      case "request": {
        const { method } = message.data;
        let { params } = message.data;
        const personal = PERSONAL_METHODS.has(method);
        const win = this.browsingContext.topChromeWindow;
        const browser = this.browsingContext.top.embedderElement;
        const pageSpec = this.#pageSpec();
        // Files, apps and whole-screen captures never come from a page's word.
        const refusal = lazy.LimaPageRules.pageRefusal(method, params);
        if (refusal) return { ok: false, code: "not_authorized", message: refusal };
        // A folder apps may arrange comes only from the Mac's folder picker.
        if (method === "mcp.access.arrange" && params?.add !== undefined) {
          return { ok: false, code: "not_authorized", message: "Choose the folder with Add Folder…, in Lima's own picker." };
        }
        if (method === "notes.image.add" && !lazy.LimaPageRules.isWebAddress(params?.source)) {
          if (!win || win.closed) return { ok: false, code: "not_authorized", message: "Add the picture from its window." };
          const picked = await pickImage(win, params?.source);
          if (!picked) return { ok: false, code: "cancelled", message: "No picture was chosen." };
          params = { ...params, source: picked };
        }
        const personalAllowed = personal && win && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) &&
          isSettingsPage(pageSpec);
        // Browsing Rewind reads and clears what you browsed, from its own page only.
        const rewindAllowed = ["browsing.list", "browsing.delete"].includes(method) && win && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) &&
          /^about:lima\?view=rewind(&|$)/.test(pageSpec);
        const cookbookAllowed = COOKBOOK_METHODS.has(method) && win && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) &&
          /^about:lima\?view=cookbook(&|$)/.test(pageSpec);
        // Private windows neither save nor read what Lima's pages remember.
        if (method.startsWith("pages.") && (!win || lazy.PrivateBrowsingUtils.isWindowPrivate(win))) {
          return { ok: false, code: "not_authorized", message: "This feature uses saved data from regular windows." };
        }
        // On-device learning: never from a private window; what it learned
        // is changed (forget, undo, reset, on and off) only from Settings.
        if (method.startsWith("learning.")) {
          if (!win || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
            return { ok: false, code: "not_authorized", message: "Private windows don't teach Lima anything." };
          }
          if (LEARNING_SETTINGS.has(method) && !isSettingsPage(pageSpec)) {
            return { ok: false, code: "not_authorized", message: "Open Settings → Privacy & Security to change what Lima learned." };
          }
          if (!LEARNING_METHODS.has(method) || (method === "learning.record" && !["noteFiled", "noteTagged", "restored"].includes(params?.kind))) {
            return { ok: false, code: "not_authorized", message: `${method} is not available to Lima pages` };
          }
          // Reset forgets Today's count of tabs filed your way too.
          if (method === "learning.reset") Services.prefs.clearUserPref("lima.learning.filedByDay");
          try { return { ok: true, result: await lazy.LimaBridge.request(method, params) }; }
          catch (error) { return { ok: false, code: error.code ?? "error", message: error.message }; }
        }
        // A personal method is refused outside Settings even when its
        // namespace (storage.) is otherwise open to Lima pages.
        if (personal && !personalAllowed) {
          return { ok: false, code: "not_authorized", message: "Open Lima Settings to do this." };
        }
        if (!personalAllowed && !rewindAllowed && !cookbookAllowed && !ALLOWED_PREFIXES.some(p => method.startsWith(p)) && !ALLOWED_METHODS.has(method)) {
          return { ok: false, code: "not_authorized", message: `${method} is not available to Lima pages` };
        }
        try {
          const result = await lazy.LimaBridge.request(method, params);
          // Lima Search shows Scan Text's shortcut beside the command.
          if (method === "shortcuts.extract" && typeof result === "string") Services.prefs.setStringPref("lima.shortcuts.extract", result);
          return { ok: true, result };
        } catch (error) {
          return { ok: false, code: error.code ?? "error", message: error.message };
        }
      }
      case "openTab": {
        const win = this.browsingContext.topChromeWindow;
        const { url, background } = message.data;
        // Only Lima's own pages and web addresses: never file:, chrome:,
        // javascript: or other about: pages. Web pages load without Lima's
        // privileges, as if you'd followed a link.
        let parsed;
        try { parsed = new URL(String(url)); } catch { throw new Error("Not an address Lima can open."); }
        const own = /^about:lima(\?|$)/.test(parsed.href) || ["about:downloads", "about:license", "about:keyboard"].includes(parsed.href);
        const web = ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password;
        if (!own && !web) throw new Error("Lima pages can open only Lima pages and web addresses.");
        const { LimaTabs } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
        LimaTabs.openOrFocus(win, parsed.href, { background,
          triggeringPrincipal: own ? undefined : Services.scriptSecurityManager.createNullPrincipal({}) });
        return null;
      }
      case "replaceURL": {
        const browser = this.browsingContext.top.embedderElement;
        if (browser && /^about:lima(\?|#|$)/.test(String(message.data?.url ?? ""))) {
          browser.loadURI(Services.io.newURI(message.data.url), {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
            loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY,
          });
        }
        return null;
      }
      case "copy": {
        Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(message.data.text);
        return null;
      }
      case "browser":
        return this.#browserRequest(message.data.kind, message.data.payload);
    }
    return null;
  }

  /** Browser-profile operations the UI needs (bookmark folders for notes). */
  async #browserRequest(kind, payload) {
    const win = this.browsingContext.topChromeWindow;
    const browser = this.browsingContext.top.embedderElement;
    const pageSpec = this.#pageSpec();
    switch (kind) {
      // One toast: a Lima page's notice in this window's LimaToast, so its
      // Undo is in ⌘K's undo history too. Undo and the page's other actions
      // come back to this page as a `toast.action` event; the page does the
      // work. False when the window has nowhere to show it (the page shows
      // its own then).
      case "toast": {
        if (!win || win.closed) return false;
        const { showSidebarNotice } = ChromeUtils.importESModule("resource://lima/LimaSidebar.sys.mjs");
        const id = String(payload?.id ?? "").slice(0, 64);
        const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
        const title = text(payload?.title, 160);
        if (!title) return false;
        const labels = (Array.isArray(payload?.actions) ? payload.actions : []).map(label => text(label, 32)).filter(label => label && label !== "Undo").slice(0, 2);
        const actor = this;
        const press = label => () => {
          // The page has closed: its change can't be taken back from here.
          if (!actors.has(actor)) throw new Error("That page is closed.");
          actor.sendAsyncMessage("event", { event: "toast.action", data: { id, label } });
        };
        const actions = [...payload?.undo === true ? [["Undo", press("Undo")]] : [], ...labels.map(label => [label, press(label)])];
        return !!showSidebarNotice(win, { title, detail: text(payload?.detail, 200), tone: payload?.tone === "bad" ? "bad" : "ok", actions });
      }
      // A note script's lima.fetchJSON: the browser fetches, only from hosts
      // granted to that note, without cookies (LimaNoteScripts).
      case "noteScriptFetch":
        return lazy.LimaNoteScripts.fetchJSON(String(payload?.noteId ?? ""), String(payload?.url ?? ""));
      // A screenshot (PNG, base64) onto the clipboard as an image.
      case "copyImage": {
        const png = String(payload?.png ?? "");
        if (!png || png.length > 60_000_000) throw new Error("There's no image to copy.");
        const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
        const image = Cc["@mozilla.org/image/tools;1"].getService(Ci.imgITools).decodeImageFromArrayBuffer(bytes.buffer, "image/png");
        const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
        transferable.init(null);
        transferable.addDataFlavor("image/png");
        transferable.setTransferData("image/png", image);
        Services.clipboard.setData(transferable, null, Ci.nsIClipboard.kGlobalClipboard);
        return true;
      }
      // Where lima-host lives, for the MCP setup instructions in Settings.
      case "hostPath": {
        const { LimaMCPSetup } = ChromeUtils.importESModule("resource://lima/LimaMCPSetup.sys.mjs");
        return LimaMCPSetup.hostPath();
      }
      // Installing Lima in an AI app, from Settings → Integrations only:
      // what's installed, what would change, Install and Disconnect.
      case "mcpSetupDetect":
      case "mcpSetupPreview":
      case "mcpSetupInstall":
      case "mcpSetupRemove": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || !pageSpec.startsWith("about:lima?view=integrations")) {
          throw new Error("Open Settings → Integrations to set up apps.");
        }
        const { LimaMCPSetup } = ChromeUtils.importESModule("resource://lima/LimaMCPSetup.sys.mjs");
        if (kind === "mcpSetupDetect") return LimaMCPSetup.detect();
        if (kind === "mcpSetupPreview") return LimaMCPSetup.preview(String(payload?.id ?? ""));
        if (kind === "mcpSetupInstall") return LimaMCPSetup.install(String(payload?.id ?? ""), { expect: String(payload?.expect ?? "") });
        return LimaMCPSetup.remove(String(payload?.id ?? ""));
      }
      case "finishWelcome": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || pageSpec !== "about:lima?view=welcome") return null;
        const { LimaWelcome } = ChromeUtils.importESModule("resource://lima/LimaWelcome.sys.mjs");
        await LimaWelcome.finish(win, browser, { makeDefault: payload?.makeDefault === true, showToday: payload?.showToday === true });
        return null;
      }
      // Settings → About → Help: the Welcome Tour, as coach marks in this window.
      case "showTour": {
        if (!pageSpec.startsWith("about:lima?view=integrations")) throw new Error("Open Settings to take the tour.");
        const { LimaTour } = ChromeUtils.importESModule("resource://lima/LimaTour.sys.mjs");
        if (!LimaTour.start(win)) throw new Error("Open the sidebar to take the tour.");
        return true;
      }
      case "welcomeDefaultStatus":
      case "welcomeMakeDefault": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || pageSpec !== "about:lima?view=welcome" ||
            win.gBrowser.selectedBrowser !== browser) throw new Error("Open the Lima walkthrough to continue.");
        const { LimaWelcome } = ChromeUtils.importESModule("resource://lima/LimaWelcome.sys.mjs");
        if (kind === "welcomeMakeDefault") return LimaWelcome.makeDefaultBrowser();
        return LimaWelcome.isDefaultBrowser();
      }
      // Lima's bookmark import, from the walkthrough or its own page.
      case "importSources":
      case "importPreview":
      case "importBookmarks":
      case "importUndo":
      case "importFullDiskAccess": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || !isImportPage(pageSpec)) throw new Error("Open Import Bookmarks in Lima.");
        const { LimaBookmarkImport } = ChromeUtils.importESModule("resource://lima/LimaBookmarkImport.sys.mjs");
        if (kind === "importSources") return LimaBookmarkImport.sources();
        if (kind === "importPreview") return LimaBookmarkImport.preview(String(payload?.browser ?? ""), String(payload?.profile ?? ""));
        if (kind === "importUndo") return LimaBookmarkImport.undo();
        if (kind === "importFullDiskAccess") return LimaBookmarkImport.openFullDiskAccess();
        return LimaBookmarkImport.import(win, String(payload?.browser ?? ""), String(payload?.profile ?? ""));
      }
      // The What's New page reads this release's notes, and can close itself.
      case "whatsNew": {
        if (!pageSpec.startsWith("about:lima?view=whats-new")) throw new Error("Open What's New from Lima.");
        const status = await lazy.LimaBridge.request("update.status");
        return { version: status?.currentVersion ?? "", notes: status?.releaseNotes ?? "" };
      }
      case "closeWhatsNew": {
        if (!pageSpec.startsWith("about:lima?view=whats-new")) throw new Error("Not the What's New page.");
        const tab = win.gBrowser.getTabForBrowser(browser);
        if (tab) win.gBrowser.removeTab(tab);
        return null;
      }
      // Require a PIN to open Lima: from Settings → Privacy & Security only.
      case "appLock": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.gBrowser.selectedBrowser !== browser) {
          throw new Error("Change Lima's PIN in Settings → Privacy & Security.");
        }
        const { LimaAppLock } = ChromeUtils.importESModule("resource://lima/LimaAppLock.sys.mjs");
        const data = payload && typeof payload === "object" ? payload : {};
        return LimaAppLock.manage(win, String(data.action ?? "status"), data);
      }
      // Report Issue's optional screenshot: this window as you see it,
      // drawn by Gecko the way Capture Full Page is (no Screen Recording
      // permission), as a JPEG at most 1600 pixels wide. Only from Settings
      // in a normal window, and only when you tick the box.
      // Report Issue's "This page": the tab you reported from, if it was a
      // website (LimaOps.openReportIssue notes it), as lines you preview.
      // Round 8 reliability, from Settings only (LimaReliability): feature
      // flags, switched-off features, safe start, the slow-down trace and
      // restoring a snapshot taken before an update.
      case "reliability": {
        if (!isSettingsPage(pageSpec)) throw new Error("Open this in Lima Settings.");
        const data = payload && typeof payload === "object" ? payload : {};
        const { LimaReliability } = ChromeUtils.importESModule("resource://lima/LimaReliability.sys.mjs");
        return LimaReliability.action(win, String(data.action ?? "status"), data);
      }
      case "reportPage": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
        const { LimaSiteHealth } = ChromeUtils.importESModule("resource://lima/LimaSiteHealth.sys.mjs");
        const target = LimaSiteHealth.reportTarget();
        return target ? LimaSiteHealth.reportFor(target) : null;
      }
      // Report Issue's diagnostics bundle: the zip Inspect Page's Send to
      // Lima left waiting (ten minutes, memory only), previewed before Send.
      case "reportAttachment": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
        const { LimaPageInspector } = ChromeUtils.importESModule("resource://lima/LimaPageInspector.sys.mjs");
        if (payload?.drop) { LimaPageInspector.dropAttachment(); return null; }
        return LimaPageInspector.attachment();
      }
      case "reportScreenshot": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Take the screenshot from Report Issue in Lima Settings.");
        const global = win.browsingContext?.currentWindowGlobal;
        if (!global) throw new Error("This window can't be captured.");
        const width = win.innerWidth, height = win.innerHeight;
        const scale = Math.min(1600 / width, win.devicePixelRatio || 1, 2);
        const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, height), scale, "white");
        const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext("2d").drawImage(bitmap, 0, 0);
        bitmap.close?.();
        const url = canvas.toDataURL("image/jpeg", 0.72);
        return { type: "image/jpeg", data: url.slice(url.indexOf(",") + 1), width: canvas.width, height: canvas.height };
      }
      // Freeze reports in Settings → Help (HangWatchdog): list, delete, and
      // whether the main thread is sampled so a freeze shows its stack.
      case "hangReports": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open freeze reports in Lima Settings → Help.");
        const { SAMPLE_PREF } = ChromeUtils.importESModule("resource://lima/LimaHangWatch.sys.mjs");
        const action = String(payload?.action ?? "list");
        if (action === "sample") Services.prefs.setBoolPref(SAMPLE_PREF, !!payload?.on);
        const reports = action === "delete"
          ? await lazy.LimaBridge.request("diagnostics.deleteHangs", payload?.id ? { id: String(payload.id) } : {})
          : await lazy.LimaBridge.request("diagnostics.hangs");
        return { reports, sampling: Services.prefs.getBoolPref(SAMPLE_PREF, false) };
      }
      // Censor Mode's switch in Settings → Privacy & Security. Turning it off
      // asks to unlock there, like every other way.
      case "censor": {
        if (!isSettingsPage(pageSpec) || win.gBrowser.selectedBrowser !== browser) {
          throw new Error("Turn Censor Mode on or off in Settings → Privacy & Security.");
        }
        const { LimaCensor, CENSOR_PREFS } = ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs");
        if (typeof payload?.on === "boolean") await LimaCensor.set(payload.on, { win });
        return { on: LimaCensor.on, method: Services.prefs.getStringPref(CENSOR_PREFS.method, "") };
      }
      case "updateStatus":
      case "checkForUpdate":
      case "installUpdate": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) ||
            !pageSpec.startsWith("about:lima?view=integrations")) {
          throw new Error("Open Updates in Lima Settings.");
        }
        if (kind === "installUpdate") {
          const { LimaUpdates } = ChromeUtils.importESModule("resource://lima/LimaUpdates.sys.mjs");
          return LimaUpdates.restartToUpdate();
        }
        return kind === "updateStatus" ? lazy.LimaBridge.request("update.status") : lazy.LimaBridge.request("update.check", { manual: true });
      }
      case "filesPrivacySettings":
        return openPrivacyPane("files", "Privacy_FilesAndFolders");
      case "accessibilitySettings":
        return openPrivacyPane("accessibility", "Privacy_Accessibility");
      case "personalityChanged": {
        if (["full", "subtle", "off"].includes(payload?.value)) {
          Services.prefs.setStringPref("lima.personality", payload.value);
          broadcastToLimaPages("ui.personality", payload.value);
        }
        return null;
      }
      // Pip's naps (minutes idle before sleeping, 0 never) and celebrations.
      case "pipPrefsChanged": {
        if (payload?.key === "nap" && [0, 2, 5, 10, 30].includes(payload.value)) Services.prefs.setIntPref("lima.pip.napMinutes", payload.value);
        if (payload?.key === "celebrations" && ["off", "subtle", "expressive"].includes(payload.value)) Services.prefs.setStringPref("lima.celebrations", payload.value);
        broadcastToLimaPages("ui.pipPrefs", { nap: Services.prefs.getIntPref("lima.pip.napMinutes", 5), celebrations: Services.prefs.getStringPref("lima.celebrations", "subtle") });
        return null;
      }
      case "mascotThemeChanged": {
        if (["graphite", "pastel", "outline"].includes(payload?.value)) {
          Services.prefs.setStringPref("lima.mascotTheme", payload.value);
          broadcastToLimaPages("ui.mascotTheme", payload.value);
        }
        return null;
      }
      // An agent step's image or a chat's attachment, full size in Glance
      // over the current tab.
      case "openGlance": {
        const url = String(payload?.url ?? "");
        if (!/^about:lima\?view=(?:media&chat=[\w%-]+&media=[\w%.-]+|attachment&chat=[\w%-]+&path=[^&#\s]+|extract&capture=[\w%-]+)$/.test(url)) {
          throw new Error("Only Lima media opens in Glance.");
        }
        const principal = Services.scriptSecurityManager.getSystemPrincipal();
        if (win.gZenGlanceManager?.openGlance) {
          const rect = win.gBrowser.selectedBrowser.getBoundingClientRect();
          // Zen names the point clientX/clientY; a zero size skips its
          // element snapshot (there's no element to grow from), which with a
          // size left the opening animation waiting and the page invisible.
          win.gZenGlanceManager.openGlance({ url, triggeringPrincipal: principal,
            clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, width: 0, height: 0 });
        } else win.gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: false });
        return null;
      }
      // Sidebar appearance settings.
      // Settings → Integrations → Arranging: a folder on the Mac apps may
      // arrange, chosen in the Mac's own folder picker.
      case "mcpArrangeFolder": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.gBrowser.selectedBrowser !== browser) {
          throw new Error("Choose folders from Settings.");
        }
        const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        picker.init(win.browsingContext, "Choose a folder AI apps may arrange", Ci.nsIFilePicker.modeGetFolder);
        const folder = await new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file : null)));
        if (!folder) return null;
        return lazy.LimaBridge.request("mcp.access.arrange", { add: folder.path });
      }
      // Whether earlier versions left AI conversations, so Settings offers
      // their export only then.
      case "legacyConversations": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return 0;
        const status = await lazy.LimaBridge.request("legacy.status").catch(() => null);
        return Number(status?.conversations) || 0;
      }
      // Old AI conversations as Markdown, in a folder you choose.
      case "exportConversations": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.gBrowser.selectedBrowser !== browser) {
          throw new Error("Export conversations from Settings.");
        }
        const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        picker.init(win.browsingContext, "Choose where to save your AI conversations", Ci.nsIFilePicker.modeGetFolder);
        const folder = await new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file : null)));
        if (!folder) return null;
        const stamp = new Date().toISOString().slice(0, 10);
        let target = folder.clone();
        target.append(`Lima Conversations ${stamp}`);
        for (let n = 2; target.exists(); n++) { target = folder.clone(); target.append(`Lima Conversations ${stamp} ${n}`); }
        return lazy.LimaBridge.request("data.exportConversations", { path: target.path, reveal: true });
      }
      case "mcpPickProgram": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.gBrowser.selectedBrowser !== browser) {
          throw new Error("Choose a local MCP executable from Settings.");
        }
        const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        picker.init(win.browsingContext, "Choose an MCP server executable", Ci.nsIFilePicker.modeOpen);
        return new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null)));
      }
      case "appearanceTheme":
        if (!isSettingsPage(pageSpec)) throw new Error("Open Lima Settings.");
        return Services.prefs.getStringPref("lima.theme", "system");
      // Settings → About Lima → Diagnostics and support: Firefox's or Zen's
      // own settings, for support. Everywhere else they open Lima's
      // (LimaSettingsRoute).
      case "openOriginalSettings": {
        if (!isSettingsPage(pageSpec)) throw new Error("Open them from Lima Settings.");
        const which = payload?.which;
        if (which !== "firefox" && which !== "zen") throw new Error("Unknown settings page.");
        const { LimaSettingsRoute } = ChromeUtils.importESModule("resource://lima/LimaSettingsRoute.sys.mjs");
        LimaSettingsRoute.openOriginal(win, which);
        return null;
      }
      // Every Firefox and Zen setting, in Lima's Settings (browser-settings.sys.mjs).
      case "browserSetting":
      case "browserSettingAction": {
        if (!isSettingsPage(pageSpec)) throw new Error("Change browser settings in Lima Settings.");
        const { LimaBrowserSettings } = ChromeUtils.importESModule("resource://lima/LimaBrowserSettings.sys.mjs");
        return kind === "browserSetting" ? LimaBrowserSettings.handle(payload) : LimaBrowserSettings.action(win, payload);
      }
      case "sidebarPrefs": {
        if (!isSettingsPage(pageSpec)) throw new Error("Change sidebar settings from Settings.");
        const { SIDEBAR_PREFS, readSidebarPrefs, writeSidebarPref, sidebarWidth } = ChromeUtils.importESModule("resource://lima/LimaSidebarActions.sys.mjs");
        const { key, value } = payload ?? {};
        if (key === "restoreAppearance") {
          for (const name of ["showDomains", "showGuides", "closeButtons"]) {
            Services.prefs.clearUserPref(SIDEBAR_PREFS[name][0]);
          }
          sidebarWidth(win, 260);
        } else if (key === "width") sidebarWidth(win, value);
        else if (key) writeSidebarPref(String(key), value);
        return { ...readSidebarPrefs(), width: sidebarWidth(win) };
      }
      // Browsing preferences set from Settings: tab size and search-result cleanup.
      case "browsingPrefs": {
        const ints = { tabHeight: ["lima.tabs.height", 22, 40, 28], unloadAfter: ["lima.tabs.unloadAfterMinutes", 0, 1440, 0],
          searchWebSuggestions: ["lima.search.webSuggestions", 0, 8, 3], searchDimming: ["lima.search.dimming", 0, 30, 0],
          // Settings → Organization → Advanced → Live folders (LimaLiveTabs).
          liveInterval: ["lima.liveTabs.intervalMinutes", 5, 1440, 30], liveMaxItems: ["lima.liveTabs.maxItems", 0, 100, 0],
          liveUnloadAfter: ["lima.liveTabs.unloadAfterMinutes", 0, 1440, 0] };
        const bools = { hideSearchAI: ["lima.search.hideAI", true], hideSearchAds: ["lima.search.hideAds", true],
          hideShorts: ["lima.youtube.hideShorts", true],
          // Universal Search: where it looks and what it shows.
          searchTabs: ["lima.search.sources.tabs", true], searchHistory: ["lima.search.sources.history", true],
          searchNotes: ["lima.search.sources.notes", true], searchFiles: ["lima.search.sources.files", false],
          searchTools: ["lima.search.tools", true],
          searchRecent: ["lima.search.recent", true], searchSuggest: ["browser.search.suggest.enabled", true],
          rewindThumbnails: ["lima.rewind.thumbnails", true],
          // Appearance → Advanced and Browsing → Advanced.
          tintToolbar: ["lima.toolbar.tint", true], glanceLinks: ["lima.glance.linkLists", false],
          glancePopups: ["lima.glance.popups", true], cleanupSimilar: ["lima.cleanup.similar", true],
          glanceShiftClick: ["lima.glance.shiftClick", true], recentTabs: ["lima.tabs.recentSwitcher", true],
          saveEnergy: ["lima.power.saveOnBattery", true], folderStrips: ["lima.sidebar.folderStrips", false],
          handoff: ["lima.handoff.enabled", false],
          liveMarkNew: ["lima.liveTabs.markNew", true], liveDimRead: ["lima.liveTabs.dimRead", true],
          livePauseOnBattery: ["lima.liveTabs.pauseOnBattery", true],
          // Privacy: on-device learning (LimaLearning syncs the runtime).
          learnFromOrganizing: ["lima.learning.enabled", false],
          // General: Zen's own "continue where you left off" (off in Zen, so Lima opens on a new tab).
          continueWhereLeftOff: ["zen.workspaces.continue-where-left-off", false] };
        const { key, value } = payload ?? {};
        if (key === "searchDefaults") {
          for (const name of ["searchWebSuggestions", "searchDimming"]) Services.prefs.clearUserPref(ints[name][0]);
          for (const name of Object.keys(bools).filter(name => name.startsWith("search"))) Services.prefs.clearUserPref(bools[name][0]);
        }
        const ENGINES = ["google", "bing", "duckduckgo", "yahoo", "brave"];
        if (key === "rewindExclusions" && typeof value === "string") {
          Services.prefs.setStringPref("lima.rewind.thumbnailExclusions", value.split(/[\s,]+/).map(item => item.trim().toLowerCase()).filter(item => /^[a-z0-9.-]{1,100}$/.test(item)).slice(0, 100).join(","));
        }
        // Website shortcuts ("gh github.com"), one per line, kept tidy.
        if (key === "cleanEngines" && Array.isArray(value)) {
          Services.prefs.setStringPref("lima.search.cleanEngines", ENGINES.filter(name => value.includes(name)).join(","));
        }
        // Website shortcuts ("gh" → github.com), checked like ⌘K's form.
        if (key === "siteShortcuts" && value && typeof value === "object") {
          if (!isSettingsPage(pageSpec)) throw new Error("Change website shortcuts in Lima Settings.");
          const shortcuts = ChromeUtils.importESModule("resource://lima/ui/site-shortcuts.sys.mjs");
          const saved = Services.prefs.getStringPref(shortcuts.SHORTCUTS_PREF, "{}");
          const next = value.remove ? shortcuts.withoutShortcut(saved, value.remove) : shortcuts.withShortcut(saved, value.word, value.address);
          Services.prefs.setStringPref(shortcuts.SHORTCUTS_PREF, JSON.stringify(next));
        }
        if (ints[key] && Number.isInteger(value)) {
          const [pref, min, max] = ints[key];
          Services.prefs.setIntPref(pref, Math.max(min, Math.min(max, value)));
        } else if (bools[key] && typeof value === "boolean") Services.prefs.setBoolPref(bools[key][0], value);
        return Object.fromEntries([
          ...Object.entries(ints).map(([name, [pref, , , fallback]]) => [name, Services.prefs.getIntPref(pref, fallback)]),
          ...Object.entries(bools).map(([name, [pref, fallback]]) => [name, Services.prefs.getBoolPref(pref, fallback)]),
          ["cleanEngines", Services.prefs.getStringPref("lima.search.cleanEngines", ENGINES.join(",")).split(",").filter(Boolean)],
          ["rewindExclusions", Services.prefs.getStringPref("lima.rewind.thumbnailExclusions", "")],
          ["siteShortcuts", ChromeUtils.importESModule("resource://lima/ui/site-shortcuts.sys.mjs")
            .parseShortcuts(Services.prefs.getStringPref("lima.sites.shortcuts", "{}"))],
        ]);
      }
      // Settings → Privacy & Security: site permissions, defaults, site
      // data and blocked sites. Never from a private window.
      case "privacy": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Privacy & Security.");
        const { LimaPrivacy } = ChromeUtils.importESModule("resource://lima/LimaPrivacy.sys.mjs");
        return LimaPrivacy.handle(payload);
      }
      // A document viewer (about:lima?view=document&path=…) acts only on its
      // own file: the path in its address, never one the page names.
      case "document": {
        const spec = pageSpec;
        if (!spec.startsWith("about:lima?view=document&")) throw new Error("Open the file in Lima first.");
        const path = new URL(spec).searchParams.get("path") ?? "";
        if (!path.startsWith("/") || String(payload?.path ?? "") !== path) throw new Error("This page can only open its own file.");
        const { LimaDocuments } = ChromeUtils.importESModule("resource://lima/LimaDocuments.sys.mjs");
        return LimaDocuments.handle(win, browser, path, payload ?? {});
      }
      // A Reading List page saved for offline (about:lima?view=offline&url=…):
      // its own copy only, never from a private window.
      case "offline": {
        const spec = pageSpec;
        if (!spec.startsWith("about:lima?view=offline&") || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open it from your Reading List.");
        const url = new URL(spec).searchParams.get("url") ?? "";
        if (String(payload?.url ?? "") !== url) throw new Error("This page can only show its own copy.");
        const { LimaReading } = ChromeUtils.importESModule("resource://lima/LimaReading.sys.mjs");
        const copy = await LimaReading.offlineCopy(url);
        if (!copy) throw new Error("There's no saved copy of this page. It's kept when you choose Read Later.");
        if (payload?.action === "notebook") {
          const { htmlToMarkdown, saveCapture } = ChromeUtils.importESModule("resource://lima/LimaNotebook.sys.mjs");
          const doc = new win.DOMParser().parseFromString(copy.html, "text/html");
          for (const img of doc.querySelectorAll("img")) img.remove();
          const note = await saveCapture(win, browser, copy.title || url, `${htmlToMarkdown(doc.body).slice(0, 190000)}\n\n<${url}>`);
          return note ? { id: note.id } : null;
        }
        return copy;
      }
      // Settings → Privacy & Security → Extensions (LimaExtensionCheck).
      case "extensions": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Privacy & Security.");
        const { LimaExtensionCheck } = ChromeUtils.importESModule("resource://lima/LimaExtensionCheck.sys.mjs");
        return LimaExtensionCheck.handle(payload && typeof payload === "object" ? payload : {});
      }
      // Settings → Privacy & Security → Ad blocking (LimaAdBlock).
      case "adBlock": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Privacy & Security.");
        const { LimaAdBlock } = ChromeUtils.importESModule("resource://lima/LimaAdBlock.sys.mjs");
        const change = payload && typeof payload === "object" ? payload : {};
        if (change.open) {
          const url = LimaAdBlock.dashboardURL();
          if (url) win.gBrowser.selectedTab = win.gBrowser.addTrustedTab(url);
          return LimaAdBlock.status();
        }
        return typeof change.enabled === "boolean" ? LimaAdBlock.update({ enabled: change.enabled }) : LimaAdBlock.status();
      }
      // Settings → Data & Backup: what each kind of data holds, and deleting
      // one kind (the browser's own caches here; the runtime's in data.*).
      case "browserData": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Data & Backup.");
        const { LimaDataControls } = ChromeUtils.importESModule("resource://lima/LimaDataControls.sys.mjs");
        return LimaDataControls.handle(payload);
      }
      // Settings → Browsing → Containers and Settings → Data (LimaContainerRules).
      case "containers": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Browsing.");
        const { LimaContainerRules } = ChromeUtils.importESModule("resource://lima/LimaContainerRules.sys.mjs");
        return LimaContainerRules.handle(win, payload && typeof payload === "object" ? payload : {});
      }
      // Settings → Browsing → Watches (LimaPageWatch).
      case "watches": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Browsing.");
        const { LimaPageWatch } = ChromeUtils.importESModule("resource://lima/LimaPageWatch.sys.mjs");
        return LimaPageWatch.handle(win, payload && typeof payload === "object" ? payload : {});
      }
      // Settings → Browsing → Send Tabs to Your Macs (LimaTabHandoff).
      case "handoff": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Browsing.");
        const { LimaTabHandoff } = ChromeUtils.importESModule("resource://lima/LimaTabHandoff.sys.mjs");
        return LimaTabHandoff.handle(win, payload && typeof payload === "object" ? payload : {});
      }
      // Settings → Privacy & Security → Remember what you read (LimaRecall).
      case "recall": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Privacy & Security.");
        const { LimaRecall } = ChromeUtils.importESModule("resource://lima/LimaRecall.sys.mjs");
        return LimaRecall.handle(win, payload && typeof payload === "object" ? payload : {});
      }
      // Settings → Integrations → Automations → Downloads.
      case "downloadRules": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Lima Settings → Integrations.");
        const { LimaDownloadRules } = ChromeUtils.importESModule("resource://lima/LimaDownloadRules.sys.mjs");
        return LimaDownloadRules.handle(win, payload);
      }
      // The Blocked page: let the site through for a while, or go back.
      case "blockedAllow":
      case "blockedLeave":
      case "blockedEndFocus": {
        const spec = pageSpec;
        if (!spec.startsWith("about:lima?view=blocked")) throw new Error("Not the Blocked page.");
        if (kind === "blockedEndFocus") {
          ChromeUtils.importESModule("resource://lima/LimaFocus.sys.mjs").LimaFocus.end(win);
          let target;
          try { target = new URL(new URL(spec).searchParams.get("url") ?? ""); } catch { target = null; }
          if (target && /^https?:$/.test(target.protocol)) {
            browser.loadURI(Services.io.newURI(target.href), { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
              loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY });
          }
          return null;
        }
        const { LimaBlockedSites } = ChromeUtils.importESModule("resource://lima/LimaBlockedSites.sys.mjs");
        const params = new URL(spec).searchParams;
        if (kind === "blockedLeave") {
          const tab = win.gBrowser.getTabForBrowser(browser);
          if (browser.canGoBack) browser.goBack();
          else if (tab && win.gBrowser.tabs.length > 1) win.gBrowser.removeTab(tab);
          else browser.loadURI(Services.io.newURI("about:newtab"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
          return null;
        }
        const allowed = LimaBlockedSites.allow(params.get("site"), { minutes: Number(payload?.minutes) || 15, today: payload?.today === true });
        let target;
        try { target = new URL(params.get("url") ?? ""); } catch { target = null; }
        if (target && /^https?:$/.test(target.protocol)) {
          browser.loadURI(Services.io.newURI(target.href), { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
            loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY });
        }
        return allowed;
      }
      case "themeChanged": {
        if (["system", "light", "dark"].includes(payload?.value) && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
          Services.prefs.setStringPref("lima.theme", payload.value);
        }
        return lazy.LimaAppearance.theme();
      }
      // Apple Passwords (LimaPasswords): on by default; Settings and the
      // walkthrough turn it on or off.
      case "applePasswords": {
        if (payload?.action !== "status" && (!(isSettingsPage(pageSpec) || isWelcomePage(pageSpec)) || lazy.PrivateBrowsingUtils.isWindowPrivate(win))) {
          throw new Error("Turn Apple Passwords on or off in Lima Settings.");
        }
        const { LimaPasswords } = ChromeUtils.importESModule("resource://lima/LimaPasswords.sys.mjs");
        if (payload?.action === "enable") return LimaPasswords.enable();
        if (payload?.action === "disable") return LimaPasswords.disable();
        return LimaPasswords.status();
      }
      // Settings → Sync: take in the other Macs' changes and send this Mac's (LimaSync).
      case "syncNow": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Sync from Lima Settings.");
        return ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs").LimaSync.syncNow(win);
      }
      // Settings → Sync: Share sign-ins and Share saved passwords. Turning one on asks for Touch ID or the Mac's password (LimaSignInSync).
      case "syncShare": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Choose from Lima Settings → Sync.");
        return ChromeUtils.importESModule("resource://lima/LimaSignInSync.sys.mjs").LimaSignInSync.setShared(win, String(payload?.kind ?? ""), payload?.on === true);
      }
      // Settings → Sync: Turn Off Sync on this Mac (LimaSync.turnOff).
      case "syncTurnOff": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Turn sync off from Lima Settings.");
        return ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs").LimaSync.turnOff();
      }
      // Settings → Sync: the Sync window (LimaSyncMap), and what this Mac's containers are linked with.
      case "openSync": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Sync from Lima Settings or ⌘K.");
        await ChromeUtils.importESModule("resource://lima/LimaSyncMap.sys.mjs").LimaSyncMap.open(win);
        return true;
      }
      case "syncSummary": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Sync from Lima Settings.");
        return ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs").LimaSync.mapSummary(win);
      }
      // Settings → Sync → Containers and open tabs: each container's choice, sign-ins, tabs in use (LimaSync).
      case "syncContainers": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Choose from Lima Settings → Sync.");
        return ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs").LimaSync.containerSettings(win, payload && typeof payload === "object" ? payload : {});
      }
      // Settings → Data → Storage cleanup (LimaAutoCleanup).
      case "cleanupNow": {
        if (!isSettingsPage(pageSpec)) throw new Error("Clean up from Lima Settings.");
        const { LimaAutoCleanup } = ChromeUtils.importESModule("resource://lima/LimaAutoCleanup.sys.mjs");
        if (payload?.action === "status") return LimaAutoCleanup.status();
        if (payload?.action === "automatic") return LimaAutoCleanup.setAutomatic(payload.on);
        return LimaAutoCleanup.run("now");
      }
      case "diagnostics": {
        if (!isSettingsPage(pageSpec)) throw new Error("Open diagnostics in Lima Settings.");
        return ChromeUtils.importESModule("resource://lima/LimaDiagnostics.sys.mjs").LimaDiagnostics.collect(win);
      }
      case "mediaPermissionState":
      case "mediaPermissionSettings":
      case "resetMediaPermissions": {
        if (!isSettingsPage(pageSpec) || !win || win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win) ||
            win.gBrowser.selectedBrowser !== browser || new URL(pageSpec).searchParams.get("section") !== "help") {
          throw new Error("Open Help in Lima Settings to manage media permissions.");
        }
        if (kind === "mediaPermissionState") {
          return ChromeUtils.importESModule("resource://lima/LimaDiagnostics.sys.mjs").macPermissions();
        }
        if (kind === "resetMediaPermissions") {
          const confirmed = Services.prompt.confirm(win, "Reset Lima's macOS media permissions?",
            "This clears Lima's camera, microphone and screen recording decisions in macOS. End any active calls first. You may need to quit and reopen Lima before you can grant access again.");
          if (!confirmed || win.closed || win.gBrowser.selectedBrowser !== browser || !isSettingsPage(pageSpec) ||
              new URL(pageSpec).searchParams.get("section") !== "help") return null;
          return ChromeUtils.importESModule("resource://lima/LimaDiagnostics.sys.mjs").resetMediaPermissions();
        }
        const pane = payload?.pane;
        const anchor = new Map([["camera", "Privacy_Camera"], ["microphone", "Privacy_Microphone"],
          ["screen", "Privacy_ScreenCapture"]]).get(pane);
        if (!anchor) throw new Error("Unknown media permission.");
        return openPrivacyPane(pane, anchor);
      }
      // Mini Lima: links from other apps in a small window (Settings), and its quick search.
      case "miniLinksChanged": {
        if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) Services.prefs.setBoolPref("lima.mini.externalLinks", payload?.value === true);
        return null;
      }
      case "miniInfo": {
        const { PREFS, shortcutLabel } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
        return { lastClosed: Services.prefs.getStringPref(PREFS.lastClosed, "") || null, shortcut: shortcutLabel() };
      }
      // Mini Lima's settings (Settings → Browsing → Links from other apps).
      case "miniPrefs": {
        const { PREFS, RESERVED_SHORTCUTS, shortcutLabel } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
        const bools = ["external", "reuse", "rememberSize", "pinned", "restoreFocus", "hints"];
        // A browser shortcut (a <key> in this window) is never taken over.
        const taken = spec => {
          const parts = spec.split("+");
          const letter = parts.pop().replace(/^Key|^Digit/, "").replace("Space", " ");
          const wanted = parts.map(part => ({ ctrl: "control", meta: "accel" })[part] ?? part).sort().join(",");
          const modifiers = node => (node.getAttribute("modifiers") ?? "").split(",").map(part => part.trim())
            .map(part => part === "meta" ? "accel" : part).filter(Boolean).sort().join(",");
          return RESERVED_SHORTCUTS.has(spec) || [...win.document.querySelectorAll("key")].some(node =>
            node.getAttribute("disabled") !== "true" && (node.getAttribute("key") ?? "").toUpperCase() === letter.toUpperCase() &&
            modifiers(node) === wanted);
        };
        const { key, value } = payload ?? {};
        const writable = !lazy.PrivateBrowsingUtils.isWindowPrivate(win) && isSettingsPage(pageSpec);
        if (key && writable) {
          if (bools.includes(key) && typeof value === "boolean") Services.prefs.setBoolPref(PREFS[key], value);
          if (key === "outside" && ["dismiss", "keep"].includes(value)) Services.prefs.setStringPref(PREFS.outside, value);
          // A shortcut needs ⌘ or ⌃ and a letter, digit or space.
          if (key === "shortcut" && /^(?:(?:ctrl|alt|shift|meta)\+){1,4}(?:Key[A-Z]|Digit[0-9]|Space)$/.test(value) && /\b(meta|ctrl)\+/.test(value) && !taken(value)) {
            Services.prefs.setStringPref(PREFS.shortcut, value);
          }
          if (key === "siteRules" && Array.isArray(value)) {
            const hosts = value.map(host => String(host).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""))
              .filter(host => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host));
            Services.prefs.setStringPref(PREFS.siteRules, JSON.stringify([...new Set(hosts)].slice(0, 100)));
          }
          if (key === "appRule" && value?.bundleId && ["mini", "main", null].includes(value.open)) {
            let rules = {};
            try { rules = JSON.parse(Services.prefs.getStringPref(PREFS.appRules, "{}")); } catch {}
            if (value.open) rules[String(value.bundleId).slice(0, 200)] = { name: String(value.name ?? value.bundleId).slice(0, 80), open: value.open };
            else delete rules[value.bundleId];
            Services.prefs.setStringPref(PREFS.appRules, JSON.stringify(rules));
          }
          if (key === "restoreDefaults") for (const name of Object.values(PREFS)) if (name !== PREFS.lastClosed) Services.prefs.clearUserPref(name);
        }
        const json = (pref, fallback) => { try { return JSON.parse(Services.prefs.getStringPref(pref, "")); } catch { return fallback; } };
        return {
          external: Services.prefs.getBoolPref(PREFS.external, false), reuse: Services.prefs.getBoolPref(PREFS.reuse, true),
          rememberSize: Services.prefs.getBoolPref(PREFS.rememberSize, true), pinned: Services.prefs.getBoolPref(PREFS.pinned, false),
          restoreFocus: Services.prefs.getBoolPref(PREFS.restoreFocus, true), hints: Services.prefs.getBoolPref(PREFS.hints, true),
          outside: Services.prefs.getStringPref(PREFS.outside, "dismiss"),
          shortcut: Services.prefs.getStringPref(PREFS.shortcut, ""), shortcutLabel: shortcutLabel(),
          siteRules: json(PREFS.siteRules, []), appRules: json(PREFS.appRules, {}),
        };
      }
      // A source on a research board (or any web link) opened in Mini Lima,
      // as an ordinary web page with no Lima privileges.
      // The Tools page: clipboard history or a command, in Lima Search.
      case "toolsOpen": {
        if (!/^about:lima\?view=tools(&|$)/.test(pageSpec)) throw new Error("Use the Tools page.");
        const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
        if (payload?.tool === "clipboard") LimaSearchPanel.open(win, "", { target: "clipboard" });
        else LimaSearchPanel.open(win, `>${String(payload?.command ?? "").slice(0, 60)}`);
        return null;
      }
      // Recipe notes' step timers and whole-recipe runs, kept in the browser
      // so they survive switching tabs and reloading the note.
      case "recipeTimers": {
        const { LimaRecipeTimers } = ChromeUtils.importESModule("resource://lima/LimaRecipeTimers.sys.mjs");
        const op = String(payload?.op ?? "list");
        if (!["list", "start", "pause", "add", "reset", "run"].includes(op)) throw new Error("Unknown timer request.");
        // A private window's timers never leave this Mac.
        return LimaRecipeTimers[op]({ ...(payload ?? {}), local: lazy.PrivateBrowsingUtils.isWindowPrivate(win) });
      }
      // The Cookbook's page: delete with Undo, move recipe notes, what's cooking.
      case "cookbook": {
        if (!/^about:lima\?view=cookbook(&|$)/.test(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open the Cookbook.");
        const { LimaCookbook } = ChromeUtils.importESModule("resource://lima/LimaCookbook.sys.mjs");
        return LimaCookbook.handle(win, payload && typeof payload === "object" ? payload : {});
      }
      // Lima Search with some text already typed (from extracted text).
      case "searchText": {
        const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
        LimaSearchPanel.open(win, String(payload?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300));
        return null;
      }
      // Browsing Rewind and Smart Tab Cleanup act on this window's tabs, from
      // their own pages only.
      // The timeline: History with Rewind's records, the pictures and icons
      // for the cards on screen, and restoring pages or whole sessions.
      // Rewind's "Coming back" shelf: snoozed tabs and when each wakes, and
      // bringing one back now.
      case "rewindSnoozed":
      case "rewindWake": {
        if (!/^about:lima\?view=rewind(&|$)/.test(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Browsing Rewind to see snoozed tabs.");
        const { LimaSnooze } = ChromeUtils.importESModule("resource://lima/LimaSnooze.sys.mjs");
        const { wakeLabel } = ChromeUtils.importESModule("resource://lima-ui/snooze.sys.mjs");
        if (kind === "rewindWake") {
          const ids = (Array.isArray(payload?.ids) ? payload.ids : []).filter(id => typeof id === "string").slice(0, 200);
          return { woke: ids.length ? await LimaSnooze.wakeNow(ids) : 0 };
        }
        return (await LimaSnooze.list()).map(item => ({ id: item.id, url: item.url, title: item.title, until: item.until, label: wakeLabel(item.until) }));
      }
      case "rewindTimeline":
      case "rewindMedia":
      case "rewindSave":
      case "rewindForget":
      case "rewindRestore": {
        if (!/^about:lima\?view=rewind(&|$)/.test(pageSpec)) throw new Error("Open Browsing Rewind to see your timeline.");
        const { LimaBrowsingRewind } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
        const strings = (value, limit) => (Array.isArray(value) ? value : []).filter(item => typeof item === "string").slice(0, limit);
        if (kind === "rewindTimeline") return LimaBrowsingRewind.timeline(win, { limit: payload?.limit, query: typeof payload?.query === "string" ? payload.query.slice(0, 200) : "" });
        if (kind === "rewindMedia") return LimaBrowsingRewind.media(Array.isArray(payload?.items) ? payload.items : []);
        if (kind === "rewindSave") return LimaBrowsingRewind.saveSession(win, { name: typeof payload?.name === "string" ? payload.name : "",
          pages: Array.isArray(payload?.pages) ? payload.pages.slice(0, 500) : [] });
        if (kind === "rewindForget") return LimaBrowsingRewind.forgetSession(win, typeof payload?.group === "string" ? payload.group : "");
        return LimaBrowsingRewind.restoreTimeline(win, { ids: strings(payload?.ids, 500), batches: strings(payload?.batches, 20),
          urls: strings(payload?.urls, 100).filter(url => /^https?:\/\//.test(url)), folder: typeof payload?.folder === "string" ? payload.folder : "" });
      }
      // Settings → Privacy & Security → Advanced: how much room page pictures may use.
      case "rewindStorage": {
        if (!isSettingsPage(pageSpec) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Change this in Settings.");
        const { BUDGET_PREF, RETENTION_PREF, RETENTION_CHOICES, retentionDays } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
        if (RETENTION_CHOICES.includes(payload?.retentionDays)) Services.prefs.setIntPref(RETENTION_PREF, payload.retentionDays);
        if (Number.isInteger(payload?.budgetMB)) {
          const budgetMB = Math.max(0, Math.min(2048, payload.budgetMB));
          Services.prefs.setIntPref(BUDGET_PREF, budgetMB);
          Services.prefs.setBoolPref("lima.rewind.thumbnails", budgetMB > 0);
        }
        if (typeof payload?.exclusions === "string") {
          Services.prefs.setStringPref("lima.rewind.thumbnailExclusions", payload.exclusions.split(/[\s,]+/).map(item => item.trim().toLowerCase())
            .filter(item => /^[a-z0-9.-]{1,100}$/.test(item)).slice(0, 100).join(","));
        }
        const on = Services.prefs.getBoolPref("lima.rewind.thumbnails", true);
        const budgetMB = on ? Services.prefs.getIntPref(BUDGET_PREF, 200) : 0;
        const usage = await lazy.LimaBridge.request("browsing.thumbnails.configure", { budget: budgetMB * 1024 * 1024 }).catch(() => null);
        return { budgetMB, usedBytes: usage?.bytes ?? null, exclusions: Services.prefs.getStringPref("lima.rewind.thumbnailExclusions", ""),
          retentionDays: retentionDays() };
      }
      case "browsingRestore": {
        if (!/^about:lima\?view=rewind(&|$)/.test(pageSpec)) throw new Error("Restore pages from Browsing Rewind.");
        const { LimaBrowsingRewind, LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
        if (typeof payload?.clearedBatch === "string") return LimaTabCleanup.restoreCleared(win, payload.clearedBatch);
        return LimaBrowsingRewind.restore(win, (payload?.ids ?? []).filter(id => typeof id === "string").slice(0, 200));
      }
      case "cleanupAnalyze":
      case "cleanupApply":
      case "cleanupUndo":
      case "cleanupClearable":
      case "cleanupClear": {
        if (!/^about:lima\?view=cleanup(&|$)/.test(pageSpec)) throw new Error("Clean up tabs from the cleanup page.");
        const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
        const scope = typeof payload?.scope === "string" ? payload.scope : payload?.scope === null ? null : undefined;
        const strings = value => (Array.isArray(value) ? value : []).filter(item => typeof item === "string").slice(0, 1000);
        if (kind === "cleanupAnalyze") return LimaTabCleanup.analyze(win, scope, { layout: true });
        if (kind === "cleanupUndo") return LimaTabCleanup.undo(win, String(payload?.id ?? ""));
        if (scope === undefined) throw new Error("Choose what to clean up.");
        if (kind === "cleanupApply") {
          return LimaTabCleanup.applySuggestions(win, scope, strings(payload.keys), { reviewedAt: Number(payload.reviewedAt) || 0 });
        }
        // Review's Clear is Clear All: this window's temporary tabs, never
        // pinned tabs, Essentials or tabs in folders, and only the ones you saw.
        if (kind === "cleanupClearable") return LimaTabCleanup.clearPlan(win);
        // The kept tabs themselves stay in chrome; the page gets the counts.
        const { keptTabs, ...cleared } = await LimaTabCleanup.clear(win, { only: strings(payload.tabIds) });
        return cleared;
      }
      // Automations, from their editor (about:lima?view=automations): run once to preview
      // (each step really runs), the folders a step can open, and whether
      // a shortcut is taken.
      case "automationRun":
      case "automationPreview":
      case "automationCommands":
      case "automationFolders":
      case "automationShortcut":
      case "teachStart":
      case "teachDraft": {
        if (!/^about:lima\?view=automations(&|$)/.test(pageSpec)) throw new Error("Use Automations (Lima Search → Automations).");
        const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
        // Teach Lima: start in this window; the editor takes what you taught once.
        if (kind === "teachStart") { LimaAutomations.startTeaching(win); return true; }
        if (kind === "teachDraft") return LimaAutomations.takeTaughtDraft();
        if (kind === "automationFolders") {
          return [...new Set([...(win.gBrowser.tabGroups ?? [])].filter(group => group.isZenFolder && group.label).map(group => String(group.label)))].sort();
        }
        if (kind === "automationShortcut") return LimaAutomations.shortcutOwner(win, String(payload?.shortcut ?? ""), String(payload?.id ?? "")) ?? null;
        if (kind === "automationCommands") return LimaAutomations.automationCommands();
        const automation = payload?.automation;
        if (!automation || typeof automation !== "object" || !Array.isArray(automation.steps)) throw new Error("There's nothing to run yet.");
        if (kind === "automationPreview") return LimaAutomations.preview(win, automation);
        // Retry from History: the saved automation, from the step that stopped.
        if (payload?.retry && automation.id) {
          return LimaAutomations.run(win, automation.id, { trigger: "retry", from: Math.max(1, Number(payload.from) || 1) });
        }
        const editor = win.gBrowser.getTabForBrowser(browser);
        const outcome = await LimaAutomations.run(win, automation, { trigger: "preview" });
        // Back to the editor, to read what each step did and save.
        if (editor && !editor.closing) win.gBrowser.selectedTab = editor;
        return outcome;
      }
      case "openInMini": {
        let url;
        try { url = new URL(String(payload?.url ?? "")); } catch { throw new Error("Not a web address."); }
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Only web addresses open in Mini Lima.");
        const { LimaMini } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
        const principal = Services.scriptSecurityManager.createNullPrincipal({});
        await LimaMini.open(url.href, { triggeringPrincipal: principal });
        return null;
      }
      case "miniSearch": {
        if (!pageSpec.startsWith("about:lima?view=mini")) throw new Error("Search from Mini Lima.");
        const { LimaMini } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
        const text = String(payload?.text ?? "").slice(0, 2000);
        let target = LimaMini.destination(text);
        if (!target && text.trim()) {
          const { SearchService } = ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs");
          const engine = await SearchService.getDefault();
          target = engine.getSubmission(text.trim()).uri.spec;
        }
        if (!target) return null;
        browser.fixupAndLoadURIString(target, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        return null;
      }
      case "appearanceState":
        return {
          personality: Services.prefs.getStringPref("lima.personality", "full"),
          nap: Services.prefs.getIntPref("lima.pip.napMinutes", 5),
          celebrations: Services.prefs.getStringPref("lima.celebrations", "subtle"),
          mascotTheme: Services.prefs.getStringPref("lima.mascotTheme", "graphite"),
          theme: lazy.LimaAppearance.theme(),
        };
      case "googleEssentialStatus":
        return win.limaGoogleEssentialStatus ?? {};
      // Today, and its settings and the Google connection's in Settings →
      // Integrations (LimaToday). Mail previews and tabs reach only these two pages.
      case "todayData":
      case "todayOpenTab":
      case "todayPrefs":
      case "todayPlaces":
      case "todayLocate":
      case "todayLocationSettings":
      case "todayShow":
      case "todayLearning":
      case "googleAccount":
      case "googleClient":
      case "googleSignIn":
      case "googleSignOut":
      case "googleCLI":
      case "todayStatus": {
        const view = pageSpec.startsWith("about:lima?") ? new URL(pageSpec).searchParams.get("view") : null;
        if (!["today", "integrations"].includes(view) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open Today or Settings.");
        const { LimaToday } = ChromeUtils.importESModule("resource://lima/LimaToday.sys.mjs");
        return LimaToday.handle(kind, payload, { win, browser });
      }
      case "sidebarShortcuts": {
        try { return JSON.parse(Services.prefs.getStringPref("lima.sidebar.shortcuts", "{}")); } catch { return {}; }
      }
      case "saveSidebarShortcuts": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
        const ids = Object.keys(UTILITY_SHORTCUTS);
        const list = key => [...new Set((Array.isArray(payload?.[key]) ? payload[key] : []).filter(value => ids.includes(value)))];
        Services.prefs.setStringPref("lima.sidebar.shortcuts", JSON.stringify({ order: list("order"), hidden: list("hidden") }));
        return null;
      }
      case "noteHistory": {
        // The Notebook's CRDT history and sync between Macs (LimaNotebookSync).
        const sync = lazy.LimaNotebookSync;
        const action = payload?.action;
        if (action === "adopt") return sync.adopt(String(payload.id ?? ""));
        const window = this.browsingContext.topChromeWindow;
        if (!window || lazy.PrivateBrowsingUtils.isWindowPrivate(window)) throw new Error("Notebook sync isn't available in a private window.");
        if (action === "pull") return sync.pull();
        if (action === "status") return sync.status();
        // The sync code, turning sync on or off and its files: Settings only.
        if (!isSettingsPage(pageSpec)) throw new Error("Change Notebook sync in Lima Settings.");
        if (action === "enable") return sync.enable(typeof payload.code === "string" ? payload.code : "");
        if (action === "disable") return sync.disable({ forget: !!payload.forget });
        if (action === "code") return sync.code();
        if (action === "export") {
          const folder = await lazy.Downloads.getPreferredDownloadsDirectory();
          const day = new Date().toISOString().slice(0, 10);
          return sync.exportTo(PathUtils.join(folder, `Lima Notebook ${day}.limanotebook`));
        }
        if (action === "import") {
          const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
          picker.init(window.browsingContext, "Import a Notebook", Ci.nsIFilePicker.modeOpen);
          picker.appendFilter("Lima Notebook", "*.limanotebook");
          const path = await new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null)));
          return path ? sync.importFrom(path, String(payload.code ?? "")) : null;
        }
        throw new Error("Lima doesn't know that Notebook history action.");
      }
      // @-mentions of tabs and folders in notes (LimaNoteMentions): what to
      // offer, how each is now, and opening one when you click it.
      case "noteMentions": {
        const window = this.browsingContext.topChromeWindow;
        if (!window || lazy.PrivateBrowsingUtils.isWindowPrivate(window)) return payload?.action === "status" ? [] : { tabs: [], folders: [] };
        if (payload?.action === "status") return lazy.LimaNoteMentions.status(payload.items);
        if (payload?.action === "open") return lazy.LimaNoteMentions.open(payload);
        return lazy.LimaNoteMentions.targets();
      }
      case "noteFolders":
        return lazy.LimaNotesBookmarks.folderTree();
      case "noteLocation":
        return lazy.LimaNotesBookmarks.location(payload.noteId);
      case "createNote":
        return lazy.LimaNotesBookmarks.createNote(payload);
      case "moveNote":
        return lazy.LimaNotesBookmarks.relocate(payload.noteId, payload.folderGuid, payload.expectedGuid);
      case "createFolder":
        return lazy.LimaNotesBookmarks.createFolder(payload.title, payload.parentGuid);
      case "moveFolder":
        return lazy.LimaNotesBookmarks.moveFolder(String(payload?.guid ?? ""), payload?.parentGuid ? String(payload.parentGuid) : null);
      case "trashNote":
        return lazy.LimaNotesBookmarks.trashNote(payload.noteId);
      case "restoreNote":
        return lazy.LimaNotesBookmarks.restoreNote(payload.noteId);
      case "archiveNote":
        return lazy.LimaNotesBookmarks.archiveNote(payload.noteId);
      case "unarchiveNote":
        return lazy.LimaNotesBookmarks.unarchiveNote(payload.noteId);
      case "noteArchived":
        return lazy.LimaNotesBookmarks.isArchived(payload.noteId);
      // A note page's own tab: pin it, or export it as a PDF (LimaNotebook).
      case "notebook":
        return lazy.LimaNotebook.fromPage(this.browsingContext.topChromeWindow, this.browsingContext.top.embedderElement, payload ?? {});
      // Embeds: the live page opens in a Zen split beside the note, where no
      // site can refuse to be framed.
      // ⌘F and ⌥⌘F in a note: Lima's find pill over it (LimaFind).
      case "findPill": {
        const { LimaFind } = ChromeUtils.importESModule("resource://lima/LimaFind.sys.mjs");
        return LimaFind.open(this.browsingContext.topChromeWindow, { browser: this.browsingContext.top.embedderElement, replace: !!payload?.replace });
      }
      case "openBeside": {
        const win = this.browsingContext.topChromeWindow;
        const browser = this.browsingContext.top.embedderElement;
        let url;
        try { url = new URL(String(payload?.url ?? "")); } catch { throw new Error("Not a web address."); }
        const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
        if ((url.protocol !== "https:" && !local) || url.username || url.password) throw new Error("Only HTTPS pages and local previews open beside a note.");
        const note = browser && win.gBrowser.getTabForBrowser(browser);
        const page = win.gBrowser.addTab(url.href, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), inBackground: true });
        if (note?.group?.isZenFolder) { try { note.group.addTabs([page]); } catch {} }
        const split = note && win.gZenViewSplitter?.splitTabs([note, page], "vsep", 1);
        if (!split) win.gBrowser.selectedTab = page;
        return !!split;
      }
      case "search": {
        const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
        LimaSearchPanel.open(win, payload?.text ?? "");
        return null;
      }
      case "create": {
        const { LimaCreate } = ChromeUtils.importESModule("resource://lima/LimaSidebar.sys.mjs");
        const win = this.browsingContext.topChromeWindow;
        // Awaited so the page that asked shows any failure in place.
        if (payload?.what === "note") await LimaCreate.note(win);
        return null;
      }
      case "openTabs": {
        const win = this.browsingContext.topChromeWindow;
        return [...win.gBrowser.tabs].map((tab, index) => ({
          index, title: tab.label, url: tab.linkedBrowser.currentURI.spec, selected: tab.selected,
        }));
      }
    }
    return null;
  }
}
