/* Ad and tracker blocking is uBlock Origin's, as you'd set it up yourself.
 *
 * Lima puts uBlock Origin (shipped unmodified inside Lima.app, pinned in
 * browser/lima.lock.json) into a new profile once, with private windows
 * allowed, and then leaves it alone: its own toolbar button and popup (turn
 * it off for a site there), its own dashboard and filter lists, and its own
 * list updates. Remove or disable it in Add-ons and Lima respects that.
 *
 * Lima 6.3 and earlier drove uBO through its admin settings (lists, an
 * allow list, no updates of its own, no dashboard) and kept its button in
 * the extensions menu. The first start of this version hands it back once:
 * a one-time admin setting turns its own updates, dashboard and menu back
 * on and keeps the sites you'd allowed, and its button returns beside the
 * address. After that Lima sets nothing.
 *
 * LimaAdBlock still reads uBO's count for a tab (from its button), for
 * Report Issue's "This page". */

import { UBO_ID, blockedFromTitle, handoverPolicy, parseAllowList } from "resource://lima/ui/adblock.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  EnterprisePoliciesManager: "resource://gre/modules/EnterprisePoliciesParent.sys.mjs",
  ExtensionParent: "resource://gre/modules/ExtensionParent.sys.mjs",
  ExtensionPermissions: "resource://gre/modules/ExtensionPermissions.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** Set once uBO has been put in this profile; after that, never again. */
export const INSTALLED_PREF = "lima.adblock.installed";
/** Set once Lima's old admin settings have been handed back to uBO. */
export const HANDED_OVER_PREF = "lima.adblock.handedOver";
// What Lima 6.3 and earlier kept (read once, for the hand-over).
const OLD_ALLOW_PREF = "lima.adblock.allow";
const OLD_ENABLED_PREF = "lima.adblock.enabled";
const OLD_TUCKED_PREF = "lima.adblock.buttonTucked";
const WIDGET = "ublock0_raymondhill_net-browser-action";
const log = message => Services.console.logStringMessage(`[lima] ad blocking: ${message}`);

/** The add-on inside Lima.app. */
export function bundledXPI() {
  const file = Services.dirsvc.get("GreD", Ci.nsIFile);
  file.append("lima-addons");
  file.append("ublock-origin.xpi");
  return file;
}

/** A profile that ran Lima's managed ad blocking (6.3 and earlier). */
const wasManaged = () => [OLD_ALLOW_PREF, OLD_ENABLED_PREF, OLD_TUCKED_PREF, "lima.adblock.lists"].some(name => Services.prefs.prefHasUserValue(name))
;

/** uBO reads admin settings from the policy engine's "3rdparty" map as it
 * starts; Lima sets one only for the hand-over start. */
function setPolicy(policy) {
  lazy.EnterprisePoliciesManager.prototype.setExtensionPolicies.call(null, policy ? { [UBO_ID]: policy } : {});
}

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

/** uBO's button beside the address again, where uBlock Origin puts it
 * (Lima used to keep it in the extensions menu). Once. */
function showButton() {
  try {
    const placement = lazy.CustomizableUI.getPlacementOfWidget(WIDGET);
    if (placement && placement.area === lazy.CustomizableUI.AREA_ADDONS) {
      lazy.CustomizableUI.addWidgetToArea(WIDGET, lazy.CustomizableUI.AREA_NAVBAR);
    }
  } catch (error) { log(`button: ${error}`); }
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

let syncing = null;

/** Once the add-on manager is up: uBO into a new profile (once), and Lima's
 * old settings handed back to it (once). */
async function syncNow() {
  let addon = await lazy.AddonManager.getAddonByID(UBO_ID);
  if (!addon && !Services.prefs.getBoolPref(INSTALLED_PREF, false) && bundledXPI().exists()) {
    addon = await install();
    await allowPrivate();
    log(`installed uBlock Origin ${addon.version}`);
  }
  if (addon) Services.prefs.setBoolPref(INSTALLED_PREF, true);
  if (!Services.prefs.getBoolPref(HANDED_OVER_PREF, false)) {
    if (addon && wasManaged()) {
      // The sites you'd allowed stay allowed, now in uBO's own list.
      setPolicy(handoverPolicy({ allow: parseAllowList(Services.prefs.getStringPref(OLD_ALLOW_PREF, "")) }));
      if (addon.isActive) {
        // uBO starts from its cached copy of these settings and refreshes
        // that copy 5 s after it starts, so it restarts twice: once to
        // cache the hand-over, once to use it.
        await addon.reload();
        await LimaAdBlock.ready();
        await new Promise(resolve => lazy.setTimeout(resolve, 6000));
        await addon.reload();
        await LimaAdBlock.ready();
      }
      if (Services.prefs.getBoolPref(OLD_TUCKED_PREF, false)) showButton();
      log("handed uBlock Origin its own settings back");
      // The hand-over stays set for the rest of this session (uBO reads it a
      // moment after it starts); from the next launch Lima sets nothing.
    } else setPolicy(null);
    Services.prefs.setBoolPref(HANDED_OVER_PREF, true);
    for (const name of [OLD_ALLOW_PREF, OLD_ENABLED_PREF, OLD_TUCKED_PREF, "lima.adblock.lists"]) Services.prefs.clearUserPref(name);
  }
  return addon;
}

/** Set once Firefox's own tracker blocking has been left to uBlock Origin. */
export const TRACKERS_PREF = "lima.trackers.handedOver";
/** Firefox's list-based blockers. uBlock Origin's privacy lists block the
 * same trackers, and two blockers broke more sites than either alone. Total
 * Cookie Protection stays: it keeps each site's cookies apart rather than
 * blocking anything. */
export const FIREFOX_BLOCKERS = [
  "privacy.trackingprotection.cryptomining.enabled",
  "privacy.trackingprotection.fingerprinting.enabled",
  "privacy.trackingprotection.socialtracking.enabled",
  "privacy.trackingprotection.emailtracking.enabled",
  "privacy.trackingprotection.emailtracking.pbmode.enabled",
  "privacy.trackingprotection.pbmode.enabled",
  "privacy.trackingprotection.enabled",
];

/** Once per profile: Firefox's tracker blocking off, uBlock Origin's on.
 * Only from Standard (someone who chose Strict or their own keeps it); the
 * switches stay in Settings → Privacy → Tracking protection. */
function leaveTrackersToUBlock() {
  if (Services.prefs.getBoolPref(TRACKERS_PREF, false)) return;
  Services.prefs.setBoolPref(TRACKERS_PREF, true);
  if (Services.prefs.getStringPref("browser.contentblocking.category", "standard") !== "standard") return;
  Services.prefs.setStringPref("browser.contentblocking.category", "custom");
  for (const name of FIREFOX_BLOCKERS) Services.prefs.setBoolPref(name, false);
}

export const LimaAdBlock = {
  /** Before add-ons start: the hand-over's admin settings, so uBO's first
   * start in this version already reads them. */
  start() {
    if (this.started) return;
    this.started = true;
    try { leaveTrackersToUBlock(); } catch (error) { log(`trackers: ${error}`); }
    if (!Services.prefs.getBoolPref(HANDED_OVER_PREF, false) && wasManaged()) {
      setPolicy(handoverPolicy({ allow: parseAllowList(Services.prefs.getStringPref(OLD_ALLOW_PREF, "")) }));
    }
  },

  sync() {
    syncing ??= syncNow().catch(error => { log(error.message ?? String(error)); throw error; }).finally(() => { syncing = null; });
    return syncing;
  },

  async status() {
    const addon = await lazy.AddonManager.getAddonByID(UBO_ID);
    return { installed: !!addon, active: !!addon?.isActive, version: addon?.version ?? null,
      dashboard: addon?.isActive ? this.dashboardURL() : null };
  },

  /** uBO's own settings page. */
  dashboardURL() {
    const policy = WebExtensionPolicy.getByID(UBO_ID);
    return policy?.active ? policy.getURL("dashboard.html") : null;
  },

  /** Settings → Privacy: turn uBO on or off (as Add-ons would), or open its dashboard. */
  async update({ enabled } = {}) {
    const addon = await lazy.AddonManager.getAddonByID(UBO_ID);
    if (typeof enabled === "boolean" && addon) {
      if (enabled && !addon.isActive) await addon.enable();
      if (!enabled && addon.isActive) await addon.disable();
    }
    return this.status();
  },

  /** For Report Issue: whether uBO runs on `browser`'s page and how much it blocked there. */
  siteState(win, browser) {
    let host = null;
    try { host = browser?.currentURI?.host; } catch {}
    const active = !!WebExtensionPolicy.getByID(UBO_ID)?.active;
    if (!active || !host || !/^https?$/.test(browser.currentURI.scheme)) return { applies: false };
    const tab = win?.gBrowser?.getTabForBrowser(browser);
    const counted = blockedFromTitle(actionTitle(tab));
    return { applies: true, host, off: !!counted?.off, count: counted?.count ?? 0, countText: counted?.text ?? "0" };
  },

  /** uBO's own popup for the current tab, as if you'd clicked its button:
   * its switch for this site lives there (the site panel's uBlock Origin…). */
  async openPopup(win) {
    const extension = WebExtensionPolicy.getByID(UBO_ID)?.extension;
    if (!extension) throw new Error("uBlock Origin is off.");
    const action = lazy.ExtensionParent.apiManager.global.browserActionFor?.(extension);
    if (action?.triggerAction) return void action.triggerAction(win);
    win.document.getElementById(WIDGET)?.querySelector(".unified-extensions-item-action-button")?.click();
  },

  /** ⌘K: uBlock Origin's own dashboard. */
  commands() {
    return [
      { id: "adblock-settings", title: "uBlock Origin Settings", description: "Filter lists, sites it's off for, and everything else uBlock Origin does",
        icon: "sliders", group: "Settings", order: 30, aliases: ["ad blocker", "ublock origin", "easylist", "trackers", "block ads", "allow ads"],
        available: () => !!this.dashboardURL(),
        run: ctx => {
          const url = this.dashboardURL();
          if (url) ctx.win.gBrowser.selectedTab = ctx.win.gBrowser.addTrustedTab(url);
          return undefined;
        } },
    ];
  },

  /** Waits until uBO is running (after install, enable or reload). */
  async ready(timeout = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const policy = WebExtensionPolicy.getByID(UBO_ID);
      if (policy?.active && policy.extension?.backgroundState !== "starting") return true;
      await new Promise(resolve => lazy.setTimeout(resolve, 100));
    }
    return false;
  },
};
