/* Apple Passwords: the passwords and passkeys saved on this Mac (iCloud
 * Keychain) fill in Lima through Apple's own iCloud Passwords add-on. Lima
 * itself never reads or writes the Keychain: the add-on and Apple's helper do.
 * macOS registers its Passwords helper for Firefox-family browsers in
 * /Library/Application Support/Mozilla/NativeMessagingHosts, so the add-on
 * talks to it directly; nothing passes through Lima.
 *
 * macOS only lets that helper be started by browsers Apple lists, or by one
 * with Apple's web-browser passkey entitlement, and kills it otherwise. Lima
 * isn't listed, and only a build with Apple's provisioning profile has the
 * entitlement (docs/RELEASING.md). Other builds never install the add-on, and
 * pause one that's on until a build can use it.
 *
 * Lima installs the add-on once, on first launch where the helper exists
 * (`lima.applePasswords.offered`). If you turn it off, it stays off. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
});

const ID = "password-manager-firefox-extension@apple.com";
const XPI = "https://addons.mozilla.org/firefox/downloads/latest/icloud-passwords/latest.xpi";
const HELPER = "/Library/Application Support/Mozilla/NativeMessagingHosts/com.apple.passwordmanager.json";
const OFFERED = "lima.applePasswords.offered";
// Set while Lima, not you, has the add-on off.
const PAUSED = "lima.applePasswords.paused";
const log = message => Services.console.logStringMessage(`[lima] passwords: ${message}`);

let installing = null;

/** The release signing step adds the entitlement only with this profile. */
async function supported() {
  const profile = Services.dirsvc.get("GreD", Ci.nsIFile).parent;
  profile.append("embedded.provisionprofile");
  return IOUtils.exists(profile.path);
}

export const LimaPasswords = {
  async status() {
    const helper = await IOUtils.exists(HELPER);
    const allowed = await supported();
    const available = helper && allowed;
    const reason = !helper ? "helper" : !allowed ? "approval" : null;
    const addon = await lazy.AddonManager.getAddonByID(ID);
    return { available, reason, installed: !!addon, enabled: !!addon?.isActive };
  },

  async enable() {
    if (!(await IOUtils.exists(HELPER))) throw new Error("This Mac's Passwords helper wasn't found. Apple Passwords needs macOS 14 or later.");
    if (!(await supported())) throw new Error("Apple hasn't approved Lima to use Apple Passwords yet.");
    Services.prefs.clearUserPref(PAUSED);
    const existing = await lazy.AddonManager.getAddonByID(ID);
    if (existing) { if (!existing.isActive) await existing.enable(); return this.status(); }
    installing ??= (async () => {
      const install = await lazy.AddonManager.getInstallForURL(XPI, { telemetryInfo: { source: "about:lima" } });
      const addon = await new Promise((resolve, reject) => {
        install.addListener({
          onInstallEnded: (_install, result) => resolve(result),
          onDownloadFailed: () => reject(new Error("Lima couldn't download Apple's add-on. Check your connection and try again.")),
          onInstallFailed: () => reject(new Error("Apple's add-on didn't install. Try again in a moment.")),
          onInstallCancelled: () => reject(new Error("The install was cancelled.")),
        });
        install.install();
      });
      if (addon?.id !== ID) {
        await addon?.uninstall?.();
        throw new Error("That wasn't Apple's add-on, so Lima removed it.");
      }
    })().finally(() => { installing = null; });
    await installing;
    Services.prefs.setBoolPref(OFFERED, true);
    return this.status();
  },

  async disable() {
    Services.prefs.clearUserPref(PAUSED);
    Services.prefs.setBoolPref(OFFERED, true);
    const addon = await lazy.AddonManager.getAddonByID(ID);
    if (addon) await addon.uninstall();
    return this.status();
  },

  /** On by default: installed once where the helper exists, then left to you. */
  async installByDefault() {
    const addon = await lazy.AddonManager.getAddonByID(ID);
    if (!(await supported())) {
      if (addon && !addon.userDisabled) {
        Services.prefs.setBoolPref(PAUSED, true);
        await addon.disable();
        log("paused Apple's add-on: macOS doesn't let this build start its helper");
      }
      return;
    }
    if (Services.prefs.getBoolPref(PAUSED, false)) {
      Services.prefs.clearUserPref(PAUSED);
      if (addon?.userDisabled) await addon.enable();
    }
    if (Services.prefs.getBoolPref(OFFERED, false)) return;
    try {
      if (!(await IOUtils.exists(HELPER))) return;
      if (await lazy.AddonManager.getAddonByID(ID)) { Services.prefs.setBoolPref(OFFERED, true); return; }
      await this.enable();
      log("installed Apple's iCloud Passwords add-on");
    } catch (error) {
      // Offline or AMO unreachable: tried again on the next launch.
      log(`not installed yet: ${error.message}`);
    }
  },
};
