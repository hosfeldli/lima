/* Gecko hides the tab's sharing indicator when all capture devices are paused.
 * The live stream and peer connection still need their tab to stay loaded. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  webrtcUI: "resource:///modules/webrtcUI.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
});

const GRACE_MS = 10 * 60_000;
const protectedUntil = new WeakMap();
const installed = new WeakSet();

export function callProtection(tab, now = Date.now()) {
  if (!tab) return null;
  const browser = tab.linkedBrowser;
  // Gecko carries the permanent key with the page when a tab moves windows.
  const key = browser?.permanentKey ?? tab;
  // Reading properties on a lazy browser can load it. Only inspect live pages.
  const active = tab.hasAttribute("sharing") || !!tab.linkedPanel && browser && (
    browser._sharingState?.webRTC?.sharing ||
    lazy.webrtcUI.browserHasStreams(browser) ||
    browser.browsingContext?.currentWindowGlobal?.hasActivePeerConnections()
  );
  if (active) {
    protectedUntil.set(key, Infinity);
    return "active";
  }

  let until = protectedUntil.get(key);
  if (until === Infinity) {
    until = now + GRACE_MS;
    protectedUntil.set(key, until);
  }
  if (until > now) return "recent";
  if (until !== undefined) protectedUntil.delete(key);
  return null;
}

export function installCallProtection(win) {
  const gBrowser = win.gBrowser;
  if (installed.has(gBrowser)) return;
  installed.add(gBrowser);
  try { installMacAccessWatch(); } catch (error) { Cu.reportError(error); }

  gBrowser.tabContainer.addEventListener("TabAttrModified", ({ target, detail }) => {
    if (detail.changed.includes("sharing")) callProtection(target);
  });

  // Low-memory and explicit unload both reach discardBrowser. Check again
  // after Gecko's asynchronous preparation, which can overlap a call start.
  // Override: Gecko would unload a tab mid-call; calls come first (brief, priority 1).
  const discard = gBrowser.discardBrowser;
  gBrowser.discardBrowser = function (tab, ...args) {
    return callProtection(tab) ? false : discard.call(this, tab, ...args);
  };

  const explicitUnload = gBrowser.explicitUnloadTabs;
  if (typeof explicitUnload === "function") {
    gBrowser.explicitUnloadTabs = async function (tabs) {
      // Filter before Gecko moves focus or prompts to leave selected tabs.
      const safe = tabs.filter(tab => !callProtection(tab));
      return safe.length ? explicitUnload.call(this, safe) : false;
    };
  }
}

/* MARK: macOS blocks it. A site you allowed in Lima still gets nothing when
 * macOS denies Lima the camera, microphone or screen recording; Gecko then
 * refuses the request without a word (WebRTCParent.denyRequestNoPermission).
 * Location is the same: when macOS has Location Services off for Lima,
 * Gecko marks the site's location prompt "syssetting" and waits behind a
 * dialog; allowing the site then shows this bar too.
 * Lima says so on that tab, opens the exact System Settings pane, notices
 * when you come back with access granted, and offers to try again: a reload
 * when no call is running, or turning the device on again in a running call,
 * which keeps the call. */

export const BLOCKED_BAR = "lima-macos-media-blocked";
const PANES = { camera: "Privacy_Camera", microphone: "Privacy_Microphone", screen: "Privacy_ScreenCapture", location: "Privacy_LocationServices" };
const NAMES = { camera: "camera", microphone: "microphone", screen: "screen recording", location: "location" };
const STATES = { 0: "notAsked", 1: "restricted", 2: "denied", 3: "allowed" };
let watching = false;

/** "camera", "camera and microphone", "camera, microphone and screen recording". */
export function deviceNames(kinds) {
  const names = kinds.map(kind => NAMES[kind]);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** What macOS currently allows Lima. Reading never asks macOS for access. */
export const MacAccess = {
  read(kinds = ["camera", "microphone"]) {
    const result = {};
    try {
      const service = Cc["@mozilla.org/ospermissionrequest;1"].getService(Ci.nsIOSPermissionRequest);
      if (kinds.includes("camera") || kinds.includes("microphone")) {
        const camera = {}, microphone = {};
        service.getMediaCapturePermissionState(camera, microphone);
        result.camera = STATES[camera.value] ?? "unknown";
        result.microphone = STATES[microphone.value] ?? "unknown";
      }
      if (kinds.includes("screen")) {
        const screen = {};
        service.getScreenCapturePermissionState(screen);
        result.screen = STATES[screen.value] ?? "unknown";
      }
    } catch {}
    return result;
  },
};

const isBlocked = state => state === "denied" || state === "restricted";

/** The devices a Gecko media request asked for. */
function requested(request) {
  const types = request?.requestTypes ?? [];
  return [["Camera", "camera"], ["Microphone", "microphone"], ["Screen", "screen"]]
    .filter(([type]) => types.includes(type)).map(([, kind]) => kind);
}

/** Opens one System Settings privacy pane, through the runtime when it's running. */
export async function openPrivacyPane(kind) {
  try {
    await lazy.LimaBridge.request("system.openSettings", { pane: kind });
  } catch {
    const page = Services.io.newURI(`x-apple.systempreferences:com.apple.preference.security?${PANES[kind]}`);
    Cc["@mozilla.org/uriloader/external-protocol-service;1"].getService(Ci.nsIExternalProtocolService)
      .loadURI(page, Services.scriptSecurityManager.getSystemPrincipal());
  }
}

/** Shows (or refreshes) the bar on `browser`'s tab for the `kinds` macOS blocks. */
export async function showMacBlocked(browser, kinds) {
  const win = browser?.ownerDocument?.defaultView;
  if (!win?.gBrowser || !kinds.length) return null;
  const box = win.gBrowser.getNotificationBox(browser);
  box.getNotificationWithValue(BLOCKED_BAR)?.close();
  const notification = await box.appendNotification(BLOCKED_BAR, {
    label: `macOS is blocking Lima's ${deviceNames(kinds)}.`,
    priority: box.PRIORITY_WARNING_HIGH,
  }, [{
    label: "Open System Settings",
    // The first device still blocked, so a second click goes to the next pane.
    callback: () => {
      const access = MacAccess.read(kinds);
      openPrivacyPane(kinds.find(kind => isBlocked(access[kind])) ?? kinds[0]);
      return true;
    },
  }]);
  notification.limaKinds = kinds;
  watchForAccess(win);
  return notification;
}

/** Back in Lima with access granted: offer to try again. */
export async function checkMacAccess(win) {
  for (const tab of win.gBrowser?.tabs ?? []) {
    if (!tab.linkedPanel) continue;
    const browser = tab.linkedBrowser;
    const box = win.gBrowser.getNotificationBox(browser);
    const bar = box.getNotificationWithValue(BLOCKED_BAR);
    if (!bar?.limaKinds || bar.limaGranted) continue;
    const kinds = bar.limaKinds;
    // Lima can't read macOS's location setting without asking macOS; Gecko
    // re-allows the site itself once you turn it on. Offer to try again.
    if (kinds.includes("location")) {
      if (bar.limaOffered) continue;
      bar.close();
      const again = await box.appendNotification(BLOCKED_BAR, {
        label: "If you allowed Lima in Location Services, try again.",
        priority: box.PRIORITY_INFO_HIGH,
      }, [{ label: "Try Again", callback: () => { browser.reload(); return false; } },
        { label: "Open System Settings", callback: () => { openPrivacyPane("location"); return true; } }]);
      again.limaKinds = kinds;
      again.limaOffered = true;
      continue;
    }
    const access = MacAccess.read(kinds);
    const still = kinds.filter(kind => isBlocked(access[kind]));
    if (still.length === kinds.length) continue;
    if (still.length) { await showMacBlocked(browser, still); continue; }
    bar.close();
    // A running call keeps going: the site asks again when you turn the device on.
    const live = callProtection(tab) === "active";
    const granted = await box.appendNotification(BLOCKED_BAR, {
      label: live ? `macOS now allows Lima's ${deviceNames(kinds)}. Turn it on again in the call.`
        : `macOS now allows Lima's ${deviceNames(kinds)}.`,
      priority: box.PRIORITY_INFO_HIGH,
    }, live ? [] : [{ label: "Try Again", callback: () => { browser.reload(); return false; } }]);
    granted.limaKinds = kinds;
    granted.limaGranted = true;
  }
}

function watchForAccess(win) {
  if (win.limaWatchingMacAccess) return;
  win.limaWatchingMacAccess = true;
  // You grant access in System Settings, then come back to Lima: no polling.
  win.addEventListener("activate", () => checkMacAccess(win).catch(error => Cu.reportError(error)));
}

/** Gecko's quiet refusal, made visible. Installed once for every window. */
export function installMacAccessWatch() {
  if (watching) return;
  watching = true;
  // macOS asks about location only when Lima asks it to (LimaLocation).
  try { ChromeUtils.importESModule("resource://lima/LimaLocation.sys.mjs").LimaLocation.start(); } catch (error) { Cu.reportError(error); }
  const { WebRTCParent } = ChromeUtils.importESModule("resource:///actors/WebRTCParent.sys.mjs");
  const deny = WebRTCParent.prototype.denyRequestNoPermission;
  // Override: Gecko refuses without a word when macOS blocks Lima; the brief asks Lima to say so (priority 1).
  WebRTCParent.prototype.denyRequestNoPermission = function (request, ...rest) {
    const result = deny.call(this, request, ...rest);
    try {
      const browser = this.browsingContext?.top?.embedderElement;
      const kinds = requested(request);
      const access = MacAccess.read(kinds);
      const shown = kinds.filter(kind => isBlocked(access[kind]));
      showMacBlocked(browser, shown.length ? shown : kinds).catch(error => Cu.reportError(error));
    } catch (error) {
      Cu.reportError(error);
    }
    return result;
  };
  // Location: Gecko's site prompt knows macOS has it off ("syssetting").
  // Override: Gecko only opens System Settings behind a tab dialog; Lima says why on the tab.
  try {
    const { PermissionUI } = ChromeUtils.importESModule("resource:///modules/PermissionUI.sys.mjs");
    const prompt = PermissionUI.GeolocationPermissionPrompt?.prototype;
    if (prompt && !prompt.limaMacBlocked) {
      const allow = prompt.allow;
      prompt.limaMacBlocked = true;
      prompt.allow = function (...args) {
        try {
          return allow.apply(this, args);
        } finally {
          try {
            if (this.systemPermissionMsg === "syssetting") {
              ChromeUtils.importESModule("resource://lima/LimaLocation.sys.mjs").LimaLocation
                .showBar(this.browser, "denied").catch(error => Cu.reportError(error));
            }
          } catch (error) { Cu.reportError(error); }
        }
      };
    }
  } catch (error) {
    Cu.reportError(error);
  }
}
