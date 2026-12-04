/* Built-in ad blocking, on by default. The engine is uBlock Origin, shipped
 * unmodified inside Lima.app (Contents/Resources/lima-addons, pinned by
 * version and SHA-256 in browser/lima.lock.json) and installed into the
 * profile as an ordinary Mozilla-signed add-on.
 *
 * Lima's own controls drive it through uBO's documented admin settings
 * (managed storage, set here as the add-on's enterprise policy) and a
 * reload of the add-on, which re-reads them:
 *   - Settings → Privacy → Ad blocking: the switch, the lists and the
 *     allow list (lima.adblock.*);
 *   - the site panel: "Ads blocked: N" and a switch for the site.
 *
 * Filter lists update only with Lima: uBO's own updater is off, and every
 * network request the add-on makes for itself is cancelled here, so it
 * never fetches lists from third parties. New lists arrive inside the next
 * pinned uBO, on Lima's signed update channel. */

import { UBO_ID, DEFAULT_LISTS, blockedFromTitle, chosenLists, extensionRequestAllowed, isAllowed, managedPolicy,
  parseAllowList, withSite } from "resource://lima/ui/adblock.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  EnterprisePoliciesManager: "resource://gre/modules/EnterprisePoliciesParent.sys.mjs",
  ExtensionParent: "resource://gre/modules/ExtensionParent.sys.mjs",
  ExtensionPermissions: "resource://gre/modules/ExtensionPermissions.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const ENABLED_PREF = "lima.adblock.enabled";
export const LISTS_PREF = "lima.adblock.lists";
export const ALLOW_PREF = "lima.adblock.allow";
const WIDGET = "ublock0_raymondhill_net-browser-action";
const log = message => Services.console.logStringMessage(`[lima] ad blocking: ${message}`);

/** The add-on inside Lima.app. */
export function bundledXPI() {
  const file = Services.dirsvc.get("GreD", Ci.nsIFile);
  file.append("lima-addons");
  file.append("ublock-origin.xpi");
  return file;
}

function settings() {
  const lists = Services.prefs.prefHasUserValue(LISTS_PREF) ? chosenLists(Services.prefs.getStringPref(LISTS_PREF, "")) : [...DEFAULT_LISTS];
  return {
    enabled: Services.prefs.getBoolPref(ENABLED_PREF, true),
    lists,
    allow: parseAllowList(Services.prefs.getStringPref(ALLOW_PREF, "")),
  };
}

/** uBO reads its admin settings from the policy engine's "3rdparty" map
 * when it starts. Lima ships no 3rdparty policy of its own, so this is the
 * only entry; the module is a singleton, so setting it here is what
 * Services.policies.getExtensionPolicy returns. */
function applyPolicy(state = settings()) {
  const policy = managedPolicy(state);
  lazy.EnterprisePoliciesManager.prototype.setExtensionPolicies.call(null, { [UBO_ID]: policy });
  return policy;
}

/** Every request uBO makes for itself (lists, its asset index, anything on
 * the network) is cancelled; it falls back to the copies inside the add-on. */
let refused = 0;
const guard = {
  observe(subject) {
    const channel = subject.QueryInterface?.(Ci.nsIChannel);
    const loadInfo = channel?.loadInfo;
    const principal = loadInfo?.loadingPrincipal ?? loadInfo?.triggeringPrincipal;
    if (principal?.addonId !== UBO_ID) return;
    if (extensionRequestAllowed(channel.URI?.spec)) return;
    refused++;
    channel.cancel(Cr.NS_ERROR_ABORT);
    log(`refused uBlock Origin's own request to ${channel.URI?.prePath}`);
  },
};

/** uBO's button title for `tab`: "uBlock Origin (14)". */
function actionTitle(tab) {
  try {
    const extension = WebExtensionPolicy.getByID(UBO_ID)?.extension;
    const action = extension && lazy.ExtensionParent.apiManager.global.browserActionFor?.(extension);
    const title = action?.action?.getProperty?.(tab, "title");
    if (title) return title;
  } catch {}
  const node = tab?.ownerDocument?.getElementById(WIDGET);
  return node?.getAttribute("tooltiptext") ?? node?.getAttribute("label") ?? null;
}

/** uBO's button lives in the extensions panel, not beside the address:
 * Lima's site panel shows the count and the switch. Done once, so moving
 * it back yourself sticks. */
function tuckButton() {
  if (Services.prefs.getBoolPref("lima.adblock.buttonTucked", false)) return;
  try {
    const placement = lazy.CustomizableUI.getPlacementOfWidget(WIDGET);
    if (placement && placement.area !== lazy.CustomizableUI.AREA_ADDONS) {
      lazy.CustomizableUI.addWidgetToArea(WIDGET, lazy.CustomizableUI.AREA_ADDONS);
    }
    if (placement) Services.prefs.setBoolPref("lima.adblock.buttonTucked", true);
  } catch (error) { log(`button: ${error}`); }
}

// Installs, switches and reloads run one after another, each reading the
// settings as they are when its turn comes.
let queue = Promise.resolve();
let pending = 0;
function queued(task) {
  pending++;
  const next = queue.then(task, task).finally(() => { pending--; });
  queue = next.catch(() => {});
  return next;
}

async function install() {
  const file = bundledXPI();
  if (!file.exists()) throw new Error("This build of Lima doesn't include the ad blocker.");
  const install = await lazy.AddonManager.getInstallForFile(file, null, { source: "lima" });
  if (!install || install.state === lazy.AddonManager.STATE_DOWNLOAD_FAILED) throw new Error("Lima's ad blocker couldn't be read.");
  const addon = await new Promise((resolve, reject) => {
    install.addListener({
      onInstallEnded: (_install, result) => resolve(result),
      onInstallFailed: () => reject(new Error(`The ad blocker didn't install (${install.error}).`)),
      onInstallCancelled: () => reject(new Error("The ad blocker's install was cancelled.")),
    });
    install.install();
  });
  if (addon?.id !== UBO_ID) {
    await addon?.uninstall?.();
    throw new Error("That wasn't uBlock Origin, so Lima removed it.");
  }
  return addon;
}

/** Private windows get ads blocked too. */
async function allowPrivate() {
  try {
    const perms = await lazy.ExtensionPermissions.get(UBO_ID);
    if (!perms.permissions.includes("internal:privateBrowsingAllowed")) {
      await lazy.ExtensionPermissions.add(UBO_ID, { permissions: ["internal:privateBrowsingAllowed"], origins: [] });
      return true;
    }
  } catch (error) { log(`private windows: ${error}`); }
  return false;
}

function bundledVersion() {
  try {
    const reader = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
    reader.open(bundledXPI());
    try {
      const stream = reader.getInputStream("manifest.json");
      const binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
      binary.setInputStream(stream);
      const bytes = binary.readByteArray(stream.available());
      stream.close();
      return JSON.parse(new TextDecoder().decode(new Uint8Array(bytes))).version ?? null;
    } finally { reader.close(); }
  } catch { return null; }
}

/** Makes the add-on match Lima's switch: installed (or updated to the copy
 * Lima ships) and on, or off. */
function sync() { return queued(syncNow); }

async function syncNow() {
  const state = settings();
  applyPolicy(state);
  let addon = await lazy.AddonManager.getAddonByID(UBO_ID);
  if (!state.enabled) {
    if (addon?.isActive) await addon.disable();
    return addon;
  }
  const shipped = bundledVersion();
  if (!addon || (shipped && Services.vc.compare(shipped, addon.version) > 0)) {
    addon = await install();
    log(`installed uBlock Origin ${addon.version}`);
  }
  const grantedPrivate = await allowPrivate();
  if (!addon.isActive) await addon.enable();
  else if (grantedPrivate) await addon.reload();
  tuckButton();
  return addon;
}

export const LimaAdBlock = {
  get refusedRequests() { return refused; },

  start() {
    if (this.started) return;
    this.started = true;
    // Before add-ons start, so uBO's first start already reads Lima's settings.
    Services.obs.addObserver(guard, "http-on-modify-request");
    applyPolicy();
  },

  /** Once the add-on manager is up (the first window): install or update
   * the add-on Lima ships, and turn it on or off to match the switch. */
  sync() {
    return sync().catch(error => { log(error.message ?? String(error)); throw error; });
  },

  settings,

  async status() {
    const state = settings();
    const addon = await lazy.AddonManager.getAddonByID(UBO_ID);
    return { ...state, installed: !!addon, active: !!addon?.isActive, version: addon?.version ?? bundledVersion(),
      available: bundledXPI().exists() };
  },

  /** Settings → Privacy: { enabled }, { lists: [ids] } or { allow: "text" }. */
  async update(change = {}) {
    if (typeof change.enabled === "boolean") Services.prefs.setBoolPref(ENABLED_PREF, change.enabled);
    if (Array.isArray(change.lists)) {
      const lists = chosenLists(change.lists);
      if (!lists.length) throw new Error("Keep at least one list on, or turn ad blocking off.");
      Services.prefs.setStringPref(LISTS_PREF, lists.join(","));
    }
    if (typeof change.allow === "string" || Array.isArray(change.allow)) {
      const allow = parseAllowList(Array.isArray(change.allow) ? change.allow.join("\n") : change.allow);
      if (allow.length) Services.prefs.setStringPref(ALLOW_PREF, allow.join("\n"));
      else Services.prefs.clearUserPref(ALLOW_PREF);
    }
    if (typeof change.enabled === "boolean") await sync();
    else await this.reload();
    return this.status();
  },

  /** Restarts the add-on so it reads Lima's settings again. */
  async reload() {
    const run = async () => {
      applyPolicy();
      const addon = await lazy.AddonManager.getAddonByID(UBO_ID);
      if (addon?.isActive) await addon.reload();
      return addon;
    };
    return queued(run);
  },

  /** For the site panel: whether ad blocking applies to `browser`'s site,
   * and how much it blocked on the page. */
  siteState(win, browser) {
    const state = settings();
    let host = null;
    try { host = browser?.currentURI?.host; } catch {}
    if (!state.enabled || !host || !/^https?$/.test(browser.currentURI.scheme)) return { applies: false };
    const tab = win.gBrowser.getTabForBrowser(browser);
    const counted = blockedFromTitle(actionTitle(tab));
    return { applies: true, host, allowed: isAllowed(state.allow, host), count: counted?.count ?? 0, countText: counted?.text ?? "0" };
  },

  /** The site panel's switch: blocking on or off for `host`, then the page reloads. */
  async setSite(host, blocking) {
    const allow = withSite(settings().allow, host, !blocking);
    if (allow.length) Services.prefs.setStringPref(ALLOW_PREF, allow.join("\n"));
    else Services.prefs.clearUserPref(ALLOW_PREF);
    await this.reload();
    return settings();
  },

  /** ⌘K: the site switch and the settings, beside the site panel's. */
  commands() {
    const site = ctx => {
      const browser = ctx?.win?.gBrowser?.selectedBrowser;
      return browser && this.siteState(ctx.win, browser);
    };
    const flip = blocking => async ctx => {
      const state = site(ctx);
      if (!state?.applies) return { notice: "Ad blocking works on web pages." };
      await this.setSite(state.host, blocking);
      ctx.win.gBrowser.selectedBrowser.reload();
      return { notice: blocking ? `Blocking ads on ${state.host} again` : `Ads aren't blocked on ${state.host} now` };
    };
    return [
      { id: "adblock-site-off", title: "Allow Ads on This Site", description: "Turn ad blocking off for this site if something doesn't work, and reload",
        icon: "eye", group: "Window", order: 8, contexts: ["page"], aliases: ["ad blocker", "disable ad block", "whitelist site", "ublock", "site broken"],
        available: ctx => { const state = site(ctx); return !!state?.applies && !state.allowed; }, run: flip(false) },
      { id: "adblock-site-on", title: "Block Ads on This Site", description: "Turn ad blocking back on for this site, and reload",
        icon: "eye-off", group: "Window", order: 8, contexts: ["page"], aliases: ["ad blocker", "enable ad block", "ublock"],
        available: ctx => { const state = site(ctx); return !!state?.applies && state.allowed; }, run: flip(true) },
      { id: "adblock-settings", title: "Ad Blocking Settings", description: "The switch, the lists, and sites where ads aren't blocked",
        icon: "sliders", group: "Settings", order: 30, aliases: ["ad blocker", "ublock origin", "easylist", "trackers", "block ads"],
        run: ctx => { ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs").LimaTabs.openOrFocus(ctx.win, "about:lima?view=integrations&section=privacy"); return undefined; } },
    ];
  },

  /** Waits until uBO is running (after install, enable or reload). */
  async ready(timeout = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (pending) await queue;
      const policy = WebExtensionPolicy.getByID(UBO_ID);
      if (policy?.active && policy.extension?.backgroundState !== "starting") return true;
      await new Promise(resolve => lazy.setTimeout(resolve, 100));
    }
    return false;
  },
};
