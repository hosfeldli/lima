/* Lima chrome entry point, loaded once in the parent process from lima.cfg. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs" });
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  readLegacyGroupDisclosure: "resource://lima/LimaSidebarLayout.sys.mjs",
  flattenSidebar: "resource://lima/LimaSidebarLayout.sys.mjs",
  disableSpaceRouting: "resource://lima/LimaSidebarLayout.sys.mjs",
  LimaWelcome: "resource://lima/LimaWelcome.sys.mjs",
  LimaWindow: "resource://lima/LimaWindow.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaOneSearch: "resource://lima/LimaOneSearch.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  migrateWorkspaceFolders: "resource://lima/LimaWorkspaceMigration.sys.mjs",
  startBrowserRequests: "resource://lima/LimaBrowserRequests.sys.mjs",
  LimaGrammar: "resource://lima/LimaGrammar.sys.mjs",
  LimaUpdates: "resource://lima/LimaUpdates.sys.mjs",
  LimaRetiredFeatures: "resource://lima/LimaRetiredFeatures.sys.mjs",
  LimaAppLock: "resource://lima/LimaAppLock.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaHangWatch: "resource://lima/LimaHangWatch.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  LimaFirstPaint: "resource://lima/LimaFirstPaint.sys.mjs",
  LimaSafeStart: "resource://lima/LimaSafeStart.sys.mjs",
  LimaBoundary: "resource://lima/LimaBoundary.sys.mjs",
  LimaFlags: "resource://lima/LimaFlags.sys.mjs",
  LimaTraces: "resource://lima/LimaTraces.sys.mjs",
});

let initialized = false;

function log(message) {
  dump(`[lima] ${message}\n`);
}

// Each step runs in its own error boundary (LimaBoundary): a safe start
// (LimaSafeStart) skips all but the essential ones, and a step that failed
// launch after launch is switched off until Diagnostics turns it back on.
function step(name, fn) {
  let skip = null;
  try {
    if (!lazy.LimaSafeStart.runs(name)) skip = "safe start";
    else if (lazy.LimaBoundary.isOff(name)) skip = "switched off";
  } catch {}
  if (skip) { LimaStartup.skipped.push(`${name} (${skip})`); return; }
  try {
    fn();
  } catch (error) {
    // This early, dump() goes nowhere, so failures are kept for the smoke test.
    LimaStartup.failures.push(`${name}: ${error}`);
    LimaStartup.failedSteps.add(name);
    Cu.reportError(error);
    log(`${name} failed: ${error}\n${error.stack ?? ""}`);
    try { lazy.LimaBoundary.report(name, error); } catch {}
  }
}

/** False in a safe start, which leaves Lima's own parts out. */
const full = () => { try { return !lazy.LimaSafeStart.safe; } catch { return true; } };

export const LimaStartup = {
  failures: [],
  // How long Lima's own startup took (ms): init, and attaching the first
  // window. Most of it is loading Lima's modules (startup_cache.py).
  timings: {},
  failedSteps: new Set(),
  skipped: [],

  init() {
    if (initialized) return;
    initialized = true;
    const initStarted = Date.now();
    // Before anything else: count this launch, and start safely after two
    // that failed (LimaSafeStart). Flags and traces next, so every later
    // step can ask them.
    try { lazy.LimaSafeStart.begin(); } catch (error) { LimaStartup.failures.push(`safe start: ${error}`); }
    // A snapshot you chose to restore (Settings → Data): its session files
    // go back before Zen reads them.
    step("snapshot restore", () => ChromeUtils.importESModule("resource://lima/LimaReliability.sys.mjs").LimaReliability.applyPendingRestore());
    step("feature flags", () => lazy.LimaFlags.start());
    step("slow traces", () => lazy.LimaTraces.start());
    // Lima never takes focus from another app on its own (LimaFocusGuard).
    step("focus guard", () => ChromeUtils.importESModule("resource://lima/LimaFocusGuard.sys.mjs").LimaFocusGuard.start());
    step("command line", () => ChromeUtils.importESModule("resource://lima/LimaCommandLine.sys.mjs").LimaCommandLine.register());
    step("blocked sites", () => ChromeUtils.importESModule("resource://lima/LimaBlockedSites.sys.mjs").LimaBlockedSites.start());
    // Ad blocking (uBlock Origin, built in): its settings and network guard
    // before add-ons start; the install itself waits for the first window.
    step("ad blocking", () => ChromeUtils.importESModule("resource://lima/LimaAdBlock.sys.mjs").LimaAdBlock.start());
    step("site health", () => ChromeUtils.importESModule("resource://lima/LimaSiteHealth.sys.mjs").LimaSiteHealth.start());
    // Certificate memory and the extension check (LimaSiteSecurity).
    step("site security", () => ChromeUtils.importESModule("resource://lima/LimaSiteSecurity.sys.mjs").LimaSiteSecurity.start());
    // Gecko builds its accessibility tree only once a client asks, so the
    // first ⌘G (or VoiceOver read) in a note or Lima page could find nothing.
    // Keeping the service on exposes Lima's pages and notes from the start.
    step("accessibility", () => {
      if (Services.prefs.getBoolPref("lima.accessibility.alwaysOn", true)) {
        LimaStartup.accessibility = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
      }
    });
    log("bootstrap loaded");

    step("ui substitution", () => {
      // Page assets are content-accessible for about:lima; chrome modules under
      // resource://lima are not. Websites' processes drop the flag
      // (LimaContentProcess.js), so no site can load or probe them.
      // Wherever resource://lima lives (omni.ja in a repacked build).
      const handler = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
      const ui = Services.io.newURI(handler.resolveURI(Services.io.newURI("resource://lima/ui/")));
      handler.setSubstitutionWithFlags("lima-ui", ui, Ci.nsISubstitutingProtocolHandler.ALLOW_CONTENT_ACCESS);
    });
    // Its modules import from lima-ui, so this comes after the substitution.
    step("sidebar routing", () => lazy.disableSpaceRouting());
    // Send To… in the page and tab menus and ⌘K (LimaSendTo).
    step("send to", () => ChromeUtils.importESModule("resource://lima/LimaSendTo.sys.mjs").registerSendTo());
    // The Notebook's CRDT history and sync between Macs (LimaNotebookSync).
    step("notebook history", () => ChromeUtils.importESModule("resource://lima/LimaNotebookSync.sys.mjs").LimaNotebookSync.start());
    // Handoff of the page you're on, once you turn it on (LimaHandoff).
    step("handoff", () => ChromeUtils.importESModule("resource://lima/LimaHandoff.sys.mjs").LimaHandoff.start());
    // Download rules move finished downloads only once you've made one.
    step("download rules", () => ChromeUtils.importESModule("resource://lima/LimaDownloadRules.sys.mjs").LimaDownloadRules.start().catch(Cu.reportError));
    // Speed and network (round 8, LimaSpeed): parallel downloads, recovery after
    // a network change, the foreground tab first, crashed tabs, back-forward cache.
    step("speed", () => ChromeUtils.importESModule("resource://lima/LimaSpeed.sys.mjs").LimaSpeed.start());
    // Firefox's error, crash and new-tab pages in Lima's look (docs/architecture/lima-pages.md).
    step("firefox pages", () => ChromeUtils.importESModule("resource://lima/LimaFirefoxPages.sys.mjs").LimaFirefoxPages.start());
    step("sidebar migration", () => lazy.readLegacyGroupDisclosure());
    step("about:lima", () => {
      ChromeUtils.importESModule("resource://lima/LimaAbout.sys.mjs").registerAboutLima();
      Services.ppmm.loadProcessScript("resource://lima/LimaContentProcess.js", true);
    });
    step("window actor", () => {
      ChromeUtils.registerWindowActor("LimaPage", {
        // Requests start in the browser; pages send nothing on their own.
        parent: { esModuleURI: "resource://lima/actors/LimaPageParent.sys.mjs" },
        child: { esModuleURI: "resource://lima/actors/LimaPageChild.sys.mjs", events: { copy: {}, pageshow: {}, pagehide: {} } },
        matches: ["http://*/*", "https://*/*"],
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      // Markdown files on the web, formatted, with their source one click away.
      ChromeUtils.registerWindowActor("LimaMarkdown", {
        child: { esModuleURI: "resource://lima/actors/LimaMarkdownChild.sys.mjs", events: { DOMContentLoaded: {} } },
        matches: ["http://*/*", "https://*/*"],
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      // Teach Lima: clicks and typing while you teach, and replaying them
      // when an automation's "Do on a Page" step runs (LimaAutomations).
      ChromeUtils.registerWindowActor("LimaTeach", {
        parent: { esModuleURI: "resource://lima/actors/LimaTeachParent.sys.mjs" },
        child: { esModuleURI: "resource://lima/actors/LimaTeachChild.sys.mjs",
          events: { click: { capture: true }, change: { capture: true }, keydown: { capture: true } } },
        matches: ["http://*/*", "https://*/*"],
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      // ⇧⌘V: plain text into the focused field of any frame, Lima's pages
      // included. It hears keys after the page's own listeners.
      ChromeUtils.registerWindowActor("LimaPastePlain", {
        parent: { esModuleURI: "resource://lima/actors/LimaPastePlainParent.sys.mjs" },
        child: { esModuleURI: "resource://lima/actors/LimaPastePlainChild.sys.mjs", events: { keydown: { mozSystemGroup: true } } },
        allFrames: true,
        messageManagerGroups: ["browsers"],
        // A page gets the clipboard only right after you press ⇧⌘V in it
        // (LimaPastePlain.pressed), never on its own.
        safeForUntrustedWebProcess: true,
      });
      // Search results without AI answers or ads, YouTube without Shorts (Settings → Browsing).
      ChromeUtils.registerWindowActor("LimaSearchClean", {
        parent: { esModuleURI: "resource://lima/actors/LimaSearchCleanParent.sys.mjs" },
        child: {
          esModuleURI: "resource://lima/actors/LimaSearchCleanChild.sys.mjs",
          events: { DOMDocElementInserted: { capture: true }, DOMContentLoaded: {} },
        },
        matches: ["*://*.google.com/search*", "*://*.google.co.uk/search*", "*://*.google.ca/search*", "*://*.google.com.au/search*",
          "*://*.google.de/search*", "*://*.google.fr/search*", "*://*.bing.com/search*", "*://duckduckgo.com/*",
          "*://*.search.yahoo.com/search*", "*://search.brave.com/search*", "*://*.youtube.com/*", "*://youtube.com/*"],
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      // The sidebar's music notes keep time with a tab's sound; idle unless
      // the sidebar asks (LimaSidebar, ui/music-pulse.sys.mjs).
      ChromeUtils.registerWindowActor("LimaAudioPulse", {
        parent: { esModuleURI: "resource://lima/actors/LimaAudioPulseParent.sys.mjs" },
        // Made with each window, so a streaming player's audio is followed from its first chunk.
        child: { esModuleURI: "resource://lima/actors/LimaAudioPulseChild.sys.mjs", events: { DOMWindowCreated: {} } },
        matches: ["http://*/*", "https://*/*", "file:///*"],
        allFrames: true,
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      // Censor Mode: every frame of every page, Lima's own included (LimaCensor).
      ChromeUtils.registerWindowActor("LimaCensor", {
        parent: { esModuleURI: "resource://lima/actors/LimaCensorParent.sys.mjs" },
        child: {
          esModuleURI: "resource://lima/actors/LimaCensorChild.sys.mjs",
          events: { DOMDocElementInserted: { capture: true }, DOMContentLoaded: {}, pageshow: {} },
        },
        allFrames: true,
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      // Find (⌘F): Lima's find pill asks each frame (LimaFind).
      ChromeUtils.importESModule("resource://lima/LimaFind.sys.mjs").LimaFind.register();
      ChromeUtils.registerWindowActor("Lima", {
        parent: { esModuleURI: "resource://lima/actors/LimaParent.sys.mjs" },
        child: {
          esModuleURI: "resource://lima/actors/LimaChild.sys.mjs",
          events: { DOMDocElementInserted: { capture: true }, DOMContentLoaded: {}, LimaInit: { wantUntrusted: true } },
        },
        // about:lima loads only in the privileged-about process (never with
        // websites). Match patterns don't reliably cover about: URLs with
        // queries, so LimaChild also checks the document URL itself.
        remoteTypes: ["privilegedabout"],
      });
    });
    step("branding", () => {
      const aomStartup = Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(Ci.amIAddonManagerStartup);
      // The manifest location must be a file or jar: address (Lima lives in omni.ja).
      aomStartup.registerChrome(Services.io.newURI(Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler).resolveURI(Services.io.newURI("resource://lima/"))), [
        ["override", "chrome://branding/locale/brand.properties", "resource://lima/branding/brand.properties"],
      ]);
    });
    // Before any window shows, so a locked Lima never shows what's behind the lock.
    step("app lock", () => lazy.LimaAppLock.start());
    // Censor Mode is saved: tell pages before the restored session loads.
    step("censor", () => lazy.LimaCensor.on);
    // Firefox's encrypted storage without the Keychain (LimaKeyStore), before anything uses it.
    step("key store", () => ChromeUtils.importESModule("resource://lima/LimaKeyStore.sys.mjs").registerKeyStore());
    // The vault starts locked: its network guard before the session restores (LimaVault).
    step("vault", () => ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs").LimaVault.start());
    // Answers the runtime's pings, so a stuck main thread leaves a report (Settings → Help).
    step("hang watch", () => lazy.LimaHangWatch.start());
    // The last 30 minutes of what Lima did, in memory, for Report Issue.
    step("operations journal", () => lazy.LimaOps.start());
    step("styles", () => {
      const sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
      // lima.css first; each sidebar feature keeps its rules in its own sheet.
      for (const name of ["lima", "sidebar-layouts", "sidebar-organize", "sidebar-appearance", "sidebar-cleanup", "mini", "polish", "app-menu", "site-panel", "search-teach"]) {
        const uri = Services.io.newURI(`resource://lima/${name}.css`);
        if (!sss.sheetRegistered(uri, sss.AUTHOR_SHEET)) sss.loadAndRegisterSheet(uri, sss.AUTHOR_SHEET);
      }
    });

    // Instant first paint: the sidebar's rows from the last quit, before Zen
    // restores the session (LimaFirstPaint), and kept again at quit.
    step("first rows", () => {
      lazy.LimaFirstPaint.start();
      Services.obs.addObserver(win => {
        lazy.LimaFirstPaint.paint(win).catch(error => log(`first rows: ${error}`));
      }, "browser-window-before-show");
    });

    // Document viewers: file: addresses Gecko would download (a .docx, .md,
    // .zip…) open in Lima's viewer. Before the window shows, so a file opened
    // from Finder at launch is caught too.
    Services.obs.addObserver(win => {
      step("document viewers", () => ChromeUtils.importESModule("resource://lima/LimaDocuments.sys.mjs").install(win));
    }, "browser-window-before-show");

    Services.obs.addObserver(win => {
      // A focus session still running (or one that ended while Lima was closed).
      step("focus session", () => ChromeUtils.importESModule("resource://lima/LimaFocus.sys.mjs").LimaFocus.resume());
      try {
        if (!full()) {
          // A safe start: Zen's plain window, Report Issue in the Help menu, and the bar.
          step("operations journal window", () => lazy.LimaOps.install(win));
          step("report issue menu", () => lazy.LimaOps.helpMenu(win));
          lazy.LimaSafeStart.showBar(win).catch(error => log(`safe start bar: ${error}`));
          return;
        }
        const attachStarted = Date.now();
        lazy.LimaWindow.attach(win);
        LimaStartup.timings.firstAttachMs ??= Math.round(Date.now() - attachStarted);
        step("operations journal window", () => lazy.LimaOps.install(win));
        step("report issue menu", () => lazy.LimaOps.helpMenu(win));
        // Firefox's Smart Window (its AI window) is locked off in lima.cfg, but
        // File still offered New Smart Window, which did nothing, and New
        // Classic Window, the same as New Window. Lima has no generative AI.
        step("no Smart Window menu", () => {
          const hide = () => {
            for (const id of ["menu_newAIWindow", "menu_newClassicWindow"]) win.document.getElementById(id)?.setAttribute("hidden", "true");
          };
          hide();
          win.document.getElementById("menu_FilePopup")?.addEventListener("popupshowing", hide);
        });
        if (win.limaMini) return; // Mini Lima has no sidebar to set up
        if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
          lazy.flattenSidebar(win)
            .catch(error => log(`Sidebar setup failed: ${error}`))
            .then(() => lazy.LimaWelcome.install(win))
            .then(() => lazy.migrateWorkspaceFolders(win))
            .catch(error => log(`Welcome setup failed: ${error}`));
        }
        lazy.LimaNotebook.retire(win).catch(error => log(`Notebook sidebar migration failed: ${error}`));
      } catch (error) {
        log(`window attach failed: ${error}\n${error.stack}`);
      }
    }, "browser-delayed-startup-finished");

    Services.obs.addObserver(async function onFirstWindow(win) {
      Services.obs.removeObserver(onFirstWindow, "browser-delayed-startup-finished");
      if (!full()) {
        // A safe start still talks to the runtime: the lock, Censor Mode,
        // updates (the fix may be one) and putting back the previous version.
        try {
          await lazy.LimaBridge.request("host.hello");
          await lazy.LimaAppLock.sync().catch(error => log(`app lock: ${error.message ?? error}`));
          await lazy.LimaCensor.reconcile().catch(error => log(`censor: ${error.message ?? error}`));
          lazy.LimaUpdates.start().catch(error => log(`updates unavailable: ${error}`));
          await lazy.LimaSafeStart.checkRollback();
        } catch (error) {
          log(`runtime unavailable: ${error.message ?? error}`);
        }
        return;
      }
      // Steps that failed this launch; one failing launch after launch is switched off.
      try { lazy.LimaBoundary.noteLaunch([...LimaStartup.failedSteps]); } catch (error) { log(`boundaries: ${error}`); }
      step("lima search", () => lazy.LimaOneSearch.start());
      // Self-repair of the session file, cleanup while idle, sync between Macs (round 8, S8).
      step("session repair", () => ChromeUtils.importESModule("resource://lima/LimaSessionRepair.sys.mjs").LimaSessionRepair.start(win));
      step("automatic cleanup", () => ChromeUtils.importESModule("resource://lima/LimaAutoCleanup.sys.mjs").LimaAutoCleanup.start());
      step("sync", () => ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs").LimaSync.start(win));
      // Cookbook timers on your other devices (only heard; nothing is sent until you start one).
      step("recipe timers", () => ChromeUtils.importESModule("resource://lima/LimaRecipeTimers.sys.mjs").LimaRecipeTimers.startSync());
      // Ad blocking is on by default: the add-on Lima ships, installed from
      // inside Lima.app (no download), or kept off if you turned it off.
      // Once the window has painted and the main thread is idle: on a new
      // profile uBlock Origin builds its lists, which takes a second or two.
      ChromeUtils.idleDispatch(() => {
        ChromeUtils.importESModule("resource://lima/LimaAdBlock.sys.mjs").LimaAdBlock.sync().catch(() => {});
      }, { timeout: 3000 });
      // Apple Passwords, on by default (once; if you turn it off it stays
      // off). Not in headless test runs, which shouldn't download add-ons.
      if (!Services.env.get("MOZ_HEADLESS")) {
        lazy.setTimeout(() => {
          ChromeUtils.importESModule("resource://lima/LimaPasswords.sys.mjs").LimaPasswords.installByDefault()
            .catch(error => log(`Apple Passwords: ${error}`));
        }, 8000);
      }
      // Lima's preferred search engine: Google, set once on a new install.
      // An existing profile (or anyone who picked another engine) is never changed.
      (async () => {
        if (Services.prefs.getBoolPref("lima.search.preferredApplied", false)) return;
        Services.prefs.setBoolPref("lima.search.preferredApplied", true);
        if (Services.prefs.getBoolPref("lima.welcome.finished", false) || Services.prefs.getBoolPref("lima.welcome.created", false)) return;
        const { SearchService } = ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs");
        await SearchService.init();
        const google = SearchService.getEngineByName("Google");
        if (google && (await SearchService.getDefault())?.name !== "Google") {
          await SearchService.setDefault(google, SearchService.CHANGE_REASON.UNKNOWN ?? SearchService.CHANGE_REASON.USER);
        }
      })().catch(error => log(`preferred search engine: ${error}`));
      try {
        const hello = await lazy.LimaBridge.request("host.hello");
        log(`runtime ${hello.hostVersion} pid ${hello.pid}`);
        await lazy.LimaAppLock.sync().catch(error => log(`app lock: ${error.message ?? error}`));
        // The runtime, not the pref, says whether Censor Mode is on.
        await lazy.LimaCensor.reconcile().catch(error => log(`censor: ${error.message ?? error}`));
        lazy.LimaOneSearch.checkShortcut().catch(error => log(`search shortcut: ${error.message ?? error}`));
        await lazy.LimaNotesBookmarks.start();
        lazy.startBrowserRequests();
        lazy.LimaGrammar.start().catch(error => log(`grammar: ${error.message ?? error}`));
        lazy.LimaUpdates.start().catch(error => log(`updates unavailable: ${error}`));
        // An update that keeps failing to start or freezing goes back (E2).
        lazy.LimaSafeStart.checkRollback().catch(error => log(`rollback check: ${error}`));
        lazy.LimaRetiredFeatures.start(win).catch(error => log(`retired feature notices: ${error}`));
      } catch (error) {
        log(`runtime unavailable: ${error.message ?? error}`);
      }
    }, "browser-delayed-startup-finished");
    LimaStartup.timings.initMs = Math.round(Date.now() - initStarted);
  },
};
