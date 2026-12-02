/* Gecko hides the tab's sharing indicator when all capture devices are paused.
 * The live stream and peer connection still need their tab to stay loaded. */
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  webrtcUI: "resource:///modules/webrtcUI.sys.mjs",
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
