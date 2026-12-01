/* Parent half of the about:lima bridge. Requests are limited to the
 * runtime namespaces the Lima UI needs; host lifecycle is never exposed. */

import { chatAudience, chatPageEvent, chatSummary } from "resource://lima/LimaPageEvents.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaWorkspaces.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaVisualActivity: "resource://lima/LimaVisualActivity.sys.mjs",
  approximateLocation: "resource://lima/LimaWorkspaces.sys.mjs",
});

const ALLOWED_PREFIXES = [
  "notes.", "research.", "briefing.", "automation.", "chat.", "schedule.", "search.", "context.", "capture.", "audio.", "media.", "tools.",
  "assistant.", "agents.", "integrations.", "mcp.grants.", "storage.", "background.", "capabilities.", "workspace.", "agent.", "agents.", "fs.", "dictation.", "task.", "image.", "vector.", "animation.", "project.", "pages.",
];
const ALLOWED_METHODS = new Set(["quickAsk", "auth.approve", "auth.evaluate", "system.openApp", "host.hello"]);
const PERSONAL_METHODS = new Set(["clipboard.settings", "clipboard.clear", "shortcuts.extract", "autonomy.settings", "personalMemory.get", "personalMemory.save", "companionMemory.get", "companionMemory.update", "companionMemory.run",
  "system.permissions", "system.openSettings", "system.previousApp", "support.report", "support.diagnostics", "data.export", "storage.restoreSnapshot",
  // Not messages.send, which can text anyone without asking; messages.test only texts you.
  "messages.settings", "messages.verify", "messages.test"]);
// The walkthrough may save the optional details it asks for, and set the
// Companion's memory on or off; nothing else personal.
const WELCOME_METHODS = new Set(["personalMemory.get", "personalMemory.save", "companionMemory.get", "companionMemory.update", "system.permissions"]);

function isWelcomePage(browser) {
  return browser?.currentURI?.spec === "about:lima?view=welcome";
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

function isSettingsPage(browser) {
  const spec = browser?.currentURI?.spec;
  return spec?.startsWith("about:lima?") && new URL(spec).searchParams.get("view") === "integrations";
}

const actors = new Set();
let unsubscribe = null;

function ensureEventPump() {
  if (unsubscribe) return;
  unsubscribe = lazy.LimaBridge.onEvent(message => {
    const chatEvent = message.event === "chat.updated" || message.event === "chat.delta";
    let summary;
    for (const actor of actors) {
      try {
        const delivery = chatEvent
          ? chatPageEvent(message, actor.chatAudience(), message.event === "chat.updated"
            ? (summary ??= { event: "chat.updated", data: chatSummary(message.data ?? {}) }) : null)
          : message;
        if (delivery) actor.sendAsyncMessage("event", delivery);
      } catch {
        actors.delete(actor);
      }
    }
  });
  // Open Lima pages switch light/dark live.
  lazy.LimaAppearance.subscribe(theme => broadcastToLimaPages("ui.theme", theme));
  lazy.LimaVisualActivity.subscribe(data => {
    for (const actor of actors) {
      const win = actor.browsingContext?.topChromeWindow;
      if (actor.watchesVisualActivity && win && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
        try { actor.sendAsyncMessage("event", { event: "ui.visualActivity", data }); }
        catch { actors.delete(actor); }
      }
    }
  });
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

export class LimaParent extends JSWindowActorParent {
  #mountedChat;
  #pageURI;
  #chatAudience;
  watchesVisualActivity = false;

  chatAudience() {
    const uri = this.manager?.documentURI?.spec ?? this.browsingContext?.currentWindowGlobal?.documentURI?.spec ?? "";
    if (!this.#chatAudience || this.#pageURI !== uri) {
      this.#pageURI = uri;
      this.#chatAudience = chatAudience(uri, this.#mountedChat);
    }
    return this.#chatAudience;
  }

  actorCreated() {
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
      case "request": {
        const { method, params } = message.data;
        const personal = PERSONAL_METHODS.has(method);
        const win = this.browsingContext.topChromeWindow;
        const browser = this.browsingContext.top.embedderElement;
        const personalAllowed = personal && win && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) &&
          (isSettingsPage(browser) || (isWelcomePage(browser) && WELCOME_METHODS.has(method)));
        // The agent activity journal: read and restored from the Activity page only.
        const journalAllowed = (method.startsWith("journal.") && win && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) &&
          /^about:lima\?view=activity(&|$)/.test(browser?.currentURI?.spec ?? "")) ||
          // Browsing Rewind reads and clears what you browsed, from its own page only.
          (method.startsWith("browsing.") && method !== "browsing.record" && win && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) &&
          /^about:lima\?view=rewind(&|$)/.test(browser?.currentURI?.spec ?? ""));
        if (["agents.list", "agents.detail", "agents.activity", "agents.processes", "agents.stopParent", "agents.stopChild", "agents.refresh"].includes(method) &&
            (!win || lazy.PrivateBrowsingUtils.isWindowPrivate(win))) {
          return { ok: false, code: "not_authorized", message: "Agent tracking is unavailable in private windows." };
        }
        // Private windows neither save nor read what Lima's pages remember.
        if (method.startsWith("pages.") && (!win || lazy.PrivateBrowsingUtils.isWindowPrivate(win))) {
          return { ok: false, code: "not_authorized", message: "Private windows don’t use saved page settings." };
        }
        if (!personalAllowed && !journalAllowed && !ALLOWED_PREFIXES.some(p => method.startsWith(p)) && !ALLOWED_METHODS.has(method)) {
          return { ok: false, code: "not_authorized", message: `${method} is not available to Lima pages` };
        }
        try {
          const requestParams = method === "assistant.plan" && win && lazy.PrivateBrowsingUtils.isWindowPrivate(win)
            ? { ...params, omitPersonalMemory: true } : params;
          const result = await lazy.LimaBridge.request(method, requestParams);
          return { ok: true, result };
        } catch (error) {
          return { ok: false, code: error.code ?? "error", message: error.message };
        }
      }
      case "openTab": {
        const win = this.browsingContext.topChromeWindow;
        const { url, background } = message.data;
        const { LimaWorkspaces, imageWorkspaceForURL } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
        const workspace = imageWorkspaceForURL(url);
        if (workspace) {
          await LimaWorkspaces.openImageStudio(win, workspace, { url, background });
          return null;
        }
        // Only Lima's own pages and web addresses: never file:, chrome:,
        // javascript: or other about: pages. Web pages load without Lima's
        // privileges, as if you'd followed a link.
        let parsed;
        try { parsed = new URL(String(url)); } catch { throw new Error("Not an address Lima can open."); }
        const own = /^about:lima(\?|$)/.test(parsed.href) || parsed.href === "about:downloads";
        const web = ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password;
        if (!own && !web) throw new Error("Lima pages can open only Lima pages and web addresses.");
        const { LimaTabs } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
        LimaTabs.openOrFocus(win, parsed.href, { background,
          triggeringPrincipal: own ? undefined : Services.scriptSecurityManager.createNullPrincipal({}) });
        return null;
      }
      case "replaceURL": {
        const browser = this.browsingContext.top.embedderElement;
        if (browser && message.data.url.startsWith("about:lima")) {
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
    switch (kind) {
      // Where lima-host lives, for the MCP setup instructions in Settings.
      case "hostPath": {
        const exe = Services.dirsvc.get("XREExeF", Ci.nsIFile);
        const host = exe.parent.clone();
        host.append("lima-host");
        return host.exists() ? host.path : "/Applications/Lima.app/Contents/MacOS/lima-host";
      }
      case "locationPreference":
      case "locationCheck":
      case "locationSettings": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || !isSettingsPage(browser) || browser !== win.gBrowser.selectedBrowser) {
          throw new Error("Open Personal Memory in Lima Settings.");
        }
        if (kind === "locationPreference") {
          if (typeof payload?.enabled === "boolean") Services.prefs.setBoolPref("lima.location.enabled", payload.enabled);
          return Services.prefs.getBoolPref("lima.location.enabled", false);
        }
        if (kind === "locationCheck") return lazy.approximateLocation(win);
        return openPrivacyPane("location", "Privacy_LocationServices");
      }
      case "watchChat":
        this.#mountedChat = typeof payload?.id === "string" ? payload.id : undefined;
        this.#chatAudience = undefined;
        return null;
      case "visualActivity":
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
        this.watchesVisualActivity = true;
        return lazy.LimaVisualActivity.snapshot;
      case "finishWelcome": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || browser?.currentURI?.spec !== "about:lima?view=welcome") return null;
        const { LimaWelcome } = ChromeUtils.importESModule("resource://lima/LimaWelcome.sys.mjs");
        await LimaWelcome.finish(win, browser);
        return null;
      }
      case "welcomeImport":
      case "welcomeDefaultStatus":
      case "welcomeMakeDefault": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || browser?.currentURI?.spec !== "about:lima?view=welcome" ||
            win.gBrowser.selectedBrowser !== browser) throw new Error("Open the Lima walkthrough to continue.");
        const { LimaWelcome } = ChromeUtils.importESModule("resource://lima/LimaWelcome.sys.mjs");
        if (kind === "welcomeImport") return LimaWelcome.importBrowserData(win, browser);
        if (kind === "welcomeMakeDefault") return LimaWelcome.makeDefaultBrowser();
        return LimaWelcome.isDefaultBrowser();
      }
      // The What's New page reads this release's notes, and can close itself.
      case "whatsNew": {
        if (!browser?.currentURI?.spec.startsWith("about:lima?view=whats-new")) throw new Error("Open What’s New from Lima.");
        const status = await lazy.LimaBridge.request("update.status");
        return { version: status?.currentVersion ?? "", notes: status?.releaseNotes ?? "" };
      }
      case "closeWhatsNew": {
        if (!browser?.currentURI?.spec.startsWith("about:lima?view=whats-new")) throw new Error("Not the What’s New page.");
        const tab = win.gBrowser.getTabForBrowser(browser);
        if (tab) win.gBrowser.removeTab(tab);
        return null;
      }
      case "updateStatus":
      case "checkForUpdate":
      case "installUpdate": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) ||
            !browser?.currentURI?.spec.startsWith("about:lima?view=integrations")) {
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
      // Sidebar layouts, focus, organizing, appearance and Spaces (LimaSidebarActions).
      case "sidebarPrefs": {
        if (!isSettingsPage(browser)) throw new Error("Change sidebar settings from Settings.");
        const { SIDEBAR_PREFS, readSidebarPrefs, writeSidebarPref, sidebarWidth } = ChromeUtils.importESModule("resource://lima/LimaSidebarActions.sys.mjs");
        const { key, value } = payload ?? {};
        if (key === "restoreAppearance") {
          for (const name of ["density", "showDomains", "showGuides", "closeButtons", "shadeWorkspaces"]) {
            Services.prefs.clearUserPref(SIDEBAR_PREFS[name][0]);
          }
          sidebarWidth(win, 260);
        } else if (key === "width") sidebarWidth(win, value);
        else if (key) writeSidebarPref(String(key), value);
        return { ...readSidebarPrefs(), width: sidebarWidth(win) };
      }
      // Browsing preferences set from Settings: tab size and search-result cleanup.
      case "browsingPrefs": {
        const ints = { tabHeight: ["lima.tabs.height", 22, 40, 28], unloadAfter: ["lima.tabs.unloadAfterMinutes", 0, 1440, 30],
          searchWebSuggestions: ["lima.search.webSuggestions", 0, 8, 3], searchDimming: ["lima.search.dimming", 0, 30, 0] };
        const bools = { hideSearchAI: ["lima.search.hideAI", true], hideSearchAds: ["lima.search.hideAds", true],
          searchAsAddressBar: ["lima.search.replaceAddressBar", true], hideShorts: ["lima.youtube.hideShorts", true],
          // Universal Search: where it looks and what it shows.
          searchTabs: ["lima.search.sources.tabs", true], searchHistory: ["lima.search.sources.history", true],
          searchNotes: ["lima.search.sources.notes", true], searchFiles: ["lima.search.sources.files", false],
          searchWorkspaces: ["lima.search.sources.workspaces", true], searchTools: ["lima.search.tools", true],
          searchRecent: ["lima.search.recent", true], searchSuggest: ["browser.search.suggest.enabled", true],
          rewindThumbnails: ["lima.rewind.thumbnails", true] };
        const { key, value } = payload ?? {};
        if (key === "searchDefaults") {
          for (const name of ["searchWebSuggestions", "searchDimming"]) Services.prefs.clearUserPref(ints[name][0]);
          for (const name of Object.keys(bools).filter(name => name.startsWith("search") && name !== "searchAsAddressBar")) Services.prefs.clearUserPref(bools[name][0]);
        }
        const ENGINES = ["google", "bing", "duckduckgo", "yahoo", "brave"];
        if (key === "rewindExclusions" && typeof value === "string") {
          Services.prefs.setStringPref("lima.rewind.thumbnailExclusions", value.split(/[\s,]+/).map(item => item.trim().toLowerCase()).filter(item => /^[a-z0-9.-]{1,100}$/.test(item)).slice(0, 100).join(","));
        }
        if (key === "cleanEngines" && Array.isArray(value)) {
          Services.prefs.setStringPref("lima.search.cleanEngines", ENGINES.filter(name => value.includes(name)).join(","));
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
        ]);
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
        if (payload?.action !== "status" && (!(isSettingsPage(browser) || isWelcomePage(browser)) || lazy.PrivateBrowsingUtils.isWindowPrivate(win))) {
          throw new Error("Turn Apple Passwords on or off in Lima Settings.");
        }
        const { LimaPasswords } = ChromeUtils.importESModule("resource://lima/LimaPasswords.sys.mjs");
        if (payload?.action === "enable") return LimaPasswords.enable();
        if (payload?.action === "disable") return LimaPasswords.disable();
        return LimaPasswords.status();
      }
      // Moving existing workspaces out of Browse: the review before anything
      // moves, what has moved, and putting some back.
      case "layoutPlan":
      case "layoutMove":
      case "layoutLater":
      case "layoutReview":
      case "layoutRestore": {
        const reviewing = /^about:lima\?view=layout(&|$)/.test(browser?.currentURI?.spec ?? "");
        if (!(isSettingsPage(browser) || reviewing) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Review this in Lima Settings.");
        const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
        const ids = (Array.isArray(payload?.ids) ? payload.ids : []).filter(id => typeof id === "string").slice(0, 200);
        if (kind === "layoutPlan") return LimaSpaces.plan(win);
        if (kind === "layoutReview") return LimaSpaces.review(win);
        if (kind === "layoutRestore") return LimaSpaces.restore(win, ids);
        // Only the review itself, which shows what would move, can move anything.
        if (!reviewing) throw new Error("Open the review first.");
        return kind === "layoutMove" ? LimaSpaces.move(win, ids) : LimaSpaces.later();
      }
      case "diagnostics": {
        if (!isSettingsPage(browser)) throw new Error("Open diagnostics in Lima Settings.");
        return ChromeUtils.importESModule("resource://lima/LimaDiagnostics.sys.mjs").LimaDiagnostics.collect(win);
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
      // Mini Lima's settings (Settings → General → Mini Lima).
      case "miniPrefs": {
        const { PREFS, shortcutLabel } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
        const bools = ["external", "reuse", "rememberSize", "pinned", "restoreFocus", "hints"];
        const { key, value } = payload ?? {};
        const writable = !lazy.PrivateBrowsingUtils.isWindowPrivate(win) && isSettingsPage(browser);
        if (key && writable) {
          if (bools.includes(key) && typeof value === "boolean") Services.prefs.setBoolPref(PREFS[key], value);
          if (key === "outside" && ["dismiss", "keep"].includes(value)) Services.prefs.setStringPref(PREFS.outside, value);
          // A shortcut needs ⌘ or ⌃ and a letter, digit or space.
          if (key === "shortcut" && /^(?:(?:ctrl|alt|shift|meta)\+){1,4}(?:Key[A-Z]|Digit[0-9]|Space)$/.test(value) && /\b(meta|ctrl)\+/.test(value)) {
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
          external: Services.prefs.getBoolPref(PREFS.external, true), reuse: Services.prefs.getBoolPref(PREFS.reuse, true),
          rememberSize: Services.prefs.getBoolPref(PREFS.rememberSize, true), pinned: Services.prefs.getBoolPref(PREFS.pinned, false),
          restoreFocus: Services.prefs.getBoolPref(PREFS.restoreFocus, true), hints: Services.prefs.getBoolPref(PREFS.hints, true),
          outside: Services.prefs.getStringPref(PREFS.outside, "dismiss"),
          shortcut: Services.prefs.getStringPref(PREFS.shortcut, "alt+meta+KeyN"), shortcutLabel: shortcutLabel(),
          siteRules: json(PREFS.siteRules, []), appRules: json(PREFS.appRules, {}),
        };
      }
      // A source on a research board (or any web link) opened in Mini Lima,
      // as an ordinary web page with no Lima privileges.
      // The Tools page: clipboard history or a command, in Lima Search.
      case "toolsOpen": {
        if (!/^about:lima\?view=tools(&|$)/.test(browser?.currentURI?.spec ?? "")) throw new Error("Use the Tools page.");
        const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
        if (payload?.tool === "clipboard") LimaSearchPanel.open(win, "", { target: "clipboard" });
        else LimaSearchPanel.open(win, `>${String(payload?.command ?? "").slice(0, 60)}`);
        return null;
      }
      // Lima Search with some text already typed (from extracted text).
      case "searchText": {
        const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
        LimaSearchPanel.open(win, String(payload?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300));
        return null;
      }
      // Browsing Rewind and Smart Tab Cleanup act on this window's tabs, from
      // their own pages only.
      case "browsingRestore": {
        if (!/^about:lima\?view=rewind(&|$)/.test(browser?.currentURI?.spec ?? "")) throw new Error("Restore pages from Browsing Rewind.");
        const { LimaBrowsingRewind } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
        return LimaBrowsingRewind.restore(win, (payload?.ids ?? []).filter(id => typeof id === "string").slice(0, 200));
      }
      case "cleanupAnalyze":
      case "cleanupApply":
      case "cleanupUndo":
      case "cleanupClearable":
      case "cleanupClear": {
        if (!/^about:lima\?view=cleanup(&|$)/.test(browser?.currentURI?.spec ?? "")) throw new Error("Clean up tabs from the cleanup page.");
        const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
        const scope = typeof payload?.scope === "string" ? payload.scope : payload?.scope === null ? null : undefined;
        const strings = value => (Array.isArray(value) ? value : []).filter(item => typeof item === "string").slice(0, 1000);
        if (kind === "cleanupAnalyze") return LimaTabCleanup.analyze(win, scope);
        if (kind === "cleanupUndo") return LimaTabCleanup.undo(win, String(payload?.id ?? ""));
        if (scope === undefined) throw new Error("Choose what to clean up.");
        if (kind === "cleanupApply") return LimaTabCleanup.applySuggestions(win, scope, strings(payload.keys));
        const folder = scope && win.document.getElementById(scope);
        if (scope && !folder?.isZenFolder) throw new Error("That folder is gone.");
        const pinned = payload.pinned === true;
        if (kind === "cleanupClearable") return LimaTabCleanup.clearable(win, folder, { pinned });
        return LimaTabCleanup.clearFolder(win, folder, { pinned, only: strings(payload.tabIds) });
      }
      // Teach Lima, from its page: record in the tab you were on, or run.
      case "teachStart":
      case "teachRun": {
        if (!/^about:lima\?view=automations(&|$)/.test(browser?.currentURI?.spec ?? "")) throw new Error("Use the automations page.");
        const { LimaTeach } = ChromeUtils.importESModule("resource://lima/LimaTeach.sys.mjs");
        if (kind === "teachStart") {
          // The web tab you came from, not this page.
          const previous = [...win.gBrowser.tabs].filter(tab => tab !== win.gBrowser.selectedTab && /^https?:/.test(tab.linkedBrowser?.currentURI?.spec ?? ""))
            .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
          if (!previous) throw new Error("Open the website you want to teach first.");
          win.gBrowser.selectedTab = previous;
          LimaTeach.start(win);
          return null;
        }
        LimaTeach.run(win, String(payload?.id ?? ""), { supervised: payload?.supervised === true, parameters: payload?.parameters ?? {} })
          .catch(error => Services.console.logStringMessage(`[lima] automation: ${error}`));
        return null;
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
        if (!browser?.currentURI?.spec.startsWith("about:lima?view=mini")) throw new Error("Search from Mini Lima.");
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
      case "browserActionOverlayChanged": {
        if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
          Services.prefs.setBoolPref("lima.browser.actionOverlay", payload?.value === true);
        }
        return null;
      }
      case "agentPreferences": {
        const providers = ["claude", "codex", "opencode"];
        return {
          provider: Services.prefs.getStringPref("lima.agent.provider", "claude"),
          models: Object.fromEntries(providers.map(provider => [provider, Services.prefs.getStringPref("lima.agent.model." + provider, "default")])),
          personality: Services.prefs.getStringPref("lima.personality", "full"),
          nap: Services.prefs.getIntPref("lima.pip.napMinutes", 5),
          celebrations: Services.prefs.getStringPref("lima.celebrations", "subtle"),
          miniLinks: Services.prefs.getBoolPref("lima.mini.externalLinks", true),
          mascotTheme: Services.prefs.getStringPref("lima.mascotTheme", "graphite"),
          theme: lazy.LimaAppearance.theme(),
          themeSetting: Services.prefs.getStringPref("lima.theme", "system"),
          browserActionOverlay: Services.prefs.getBoolPref("lima.browser.actionOverlay", true),
        };
      }
      case "rememberAgent": {
        const { provider, model } = payload;
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
        if (!["claude", "codex", "opencode"].includes(provider) || typeof model !== "string" || model.length > 160) return null;
        Services.prefs.setStringPref("lima.agent.provider", provider);
        Services.prefs.setStringPref("lima.agent.model." + provider, model);
        await lazy.LimaBridge.request("integrations.grammar.provider", { provider, model }).catch(() => {});
        return null;
      }
      case "googleEssentialStatus":
        return win.limaGoogleEssentialStatus ?? {};
      case "sidebarShortcuts": {
        try { return JSON.parse(Services.prefs.getStringPref("lima.sidebar.shortcuts", "{}")); } catch { return {}; }
      }
      case "saveSidebarShortcuts": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
        const ids = ["tools", "inbox", "calendar", "spotify", "schedules", "downloads", "mic", "grammar"];
        const list = key => [...new Set((Array.isArray(payload?.[key]) ? payload[key] : []).filter(value => ids.includes(value)))];
        Services.prefs.setStringPref("lima.sidebar.shortcuts", JSON.stringify({ order: list("order"), hidden: list("hidden") }));
        return null;
      }
      case "assistantTabs":
      case "assistantReadTab": {
        const tabs = [];
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return kind === "assistantTabs" ? [] : null;
        for (const window of lazy.BrowserWindowTracker.orderedWindows) {
          if (lazy.PrivateBrowsingUtils.isWindowPrivate(window)) continue;
          for (const tab of window.gZenWorkspaces?.allStoredTabs ?? window.gBrowser.tabs) {
            const url = tab.hasAttribute("pending") ? lazy.tabURL(tab) : tab.linkedBrowser.currentURI?.spec;
            if (!/^https?:/.test(url ?? "")) continue;
            const id = lazy.BrowserWindowTracker.getIdForBrowser?.(tab.linkedBrowser) ?? tab.linkedBrowser.browserId;
            tabs.push({ id, title: tab.label, url, live: !!tab.linkedPanel && !tab.hasAttribute("pending"), tab });
          }
        }
        if (kind === "assistantTabs") return tabs.map(({ tab, ...reference }) => reference);
        const reference = tabs.find(tab => tab.id === payload?.id && tab.url === payload?.url);
        if (!reference) throw new Error("This tab is unavailable.");
        const tab = reference.tab;
        const owner = tab.ownerGlobal;
        if (!reference.live) {
          if (!tab.linkedPanel) owner.gBrowser.insertBrowser(tab);
          tab.linkedBrowser.loadURI(Services.io.newURI(reference.url), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
          for (let attempt = 0; attempt < 100; attempt++) {
            if (!tab.isConnected || (tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === reference.url &&
                !tab.linkedBrowser.webProgress?.isLoadingDocument)) break;
            await new Promise(resolve => owner.setTimeout(resolve, 100));
          }
        }
        const global = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
        if (global?.documentURI?.spec !== reference.url) throw new Error("This tab navigated. Refresh the tab list.");
        const page = await global.getActor("PageExtractor").getText();
        if (global !== tab.linkedBrowser.browsingContext?.currentWindowGlobal) throw new Error("This tab navigated.");
        return String(page?.text ?? "").slice(0, 6000);
      }
      case "openAssistant":
        win.dispatchEvent(new win.CustomEvent("LimaAssistantOpen"));
        return null;
      case "assistantFolders":
      case "assistantLocalTask":
      case "assistantRevealGroup": {
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || !/^about:lima(?:\?view=assistant(?:&|$)|$)/.test(browser?.currentURI?.spec ?? "")) {
          throw new Error("Open the Companion in a regular Lima window.");
        }
        const tasks = ChromeUtils.importESModule("resource://lima/LimaCompanionTasks.sys.mjs");
        if (kind === "assistantFolders") return tasks.companionFolders(win);
        if (kind === "assistantRevealGroup") return tasks.revealCompanionGroup(win, payload?.id) ?? null;
        return tasks.runCompanionTask(win, payload);
      }
      case "closeAssistant":
        if (browser?.parentNode?.id === "lima-assistant-panel") win.dispatchEvent(new win.CustomEvent("LimaAssistantClose"));
        return null;
      case "assistantAttention":
        if (browser?.parentNode?.id === "lima-assistant-panel" || browser?.currentURI?.spec === "about:lima") {
          win.dispatchEvent(new win.CustomEvent("LimaAssistantAttention", { detail: payload?.pending === true }));
        }
        return null;
      case "closeTerminalTab": {
        const tab = browser && win.gBrowser.getTabForBrowser(browser);
        if (tab && browser.currentURI.spec.startsWith("about:lima?terminal=")) win.gBrowser.removeTab(tab, { animate: true });
        return null;
      }
      case "workspaceLayout": {
        // The sidebar's folders around each workspace, for the Companion.
        if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return [];
        const { LimaWorkspaces } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
        return LimaWorkspaces.layout(win);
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
      case "workspaceOf": {
        // The workspace a terminal or chat tab belongs to (for its header).
        const { LimaWorkspaces } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
        const tab = this.browsingContext.top.embedderElement && this.browsingContext.topChromeWindow.gBrowser.getTabForBrowser(this.browsingContext.top.embedderElement);
        return tab ? LimaWorkspaces.workspaceForTab(tab) : null;
      }
      case "openWorkspacePage": {
        const { LimaWorkspaces } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
        const folder = LimaWorkspaces.folderFor(payload.id, "folder", win);
        const tab = folder?.allItemsRecursive.find(item => item.localName === "tab" && lazy.tabURL(item) === payload.url);
        if (tab) win.gBrowser.selectedTab = tab;
        return !!tab;
      }
      // Embeds: the live page opens in a Zen split beside the note, where no
      // site can refuse to be framed.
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
      case "openChat": {
        const { LimaWorkspaces } = ChromeUtils.importESModule("resource://lima/LimaWorkspaces.sys.mjs");
        LimaWorkspaces.openChat(this.browsingContext.topChromeWindow, payload.id);
        return null;
      }
      case "search": {
        const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
        LimaSearchPanel.open(this.browsingContext.topChromeWindow, payload?.text ?? "");
        return null;
      }
      case "create": {
        const { LimaCreate } = ChromeUtils.importESModule("resource://lima/LimaSidebar.sys.mjs");
        const win = this.browsingContext.topChromeWindow;
        // Awaited so the page that asked shows any failure in place.
        if (payload?.what === "workspace") return await LimaCreate.workspace(win, { pickFolder: payload?.pickFolder === true });
        else if (payload?.what === "note") await LimaCreate.note(win);
        return null;
      }
      case "dictate": {
        const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
        const status = await LimaBridge.request("dictation.status");
        if (status.phase === "recording") return LimaBridge.request("dictation.stop");
        return LimaBridge.request("dictation.start", { target: payload?.noteId ?? null });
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
