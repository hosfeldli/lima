/* The extension check (ui/extension-check.sys.mjs says what each add-on
 * can do). When you install an add-on that can change Lima's own pages or
 * read and change every website, a toast says so in plain words, with
 * Remove and Review. Settings → Privacy & Security → Extensions lists every
 * add-on the same way. Lima's bundled uBlock Origin is described, not
 * warned about. */

import { assess, installNotice, sortChecks } from "resource://lima/ui/extension-check.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
});

/** What an add-on asks for: from its running policy when it's on, else its granted permissions. */
export function permissionsOf(addon) {
  const policy = WebExtensionPolicy.getByID(addon.id);
  const granted = addon.userPermissions ?? { permissions: [], origins: [] };
  const permissions = new Set([...(granted.permissions ?? []), ...(policy?.permissions ?? [])]);
  // A running add-on's origins include its own moz-extension: pages; those aren't access to anything else.
  const own = policy ? `moz-extension://${policy.mozExtensionHostname}/` : null;
  const origins = new Set([...(granted.origins ?? []), ...(policy?.allowedOrigins?.patterns ?? []).map(pattern => pattern.pattern)]
    .filter(pattern => !own || !pattern.startsWith(own)));
  const contentScripts = new Set();
  for (const script of policy?.contentScripts ?? []) for (const pattern of script.matches?.patterns ?? []) contentScripts.add(pattern.pattern);
  return {
    id: addon.id, name: addon.name, permissions: [...permissions], origins: [...origins], contentScripts: [...contentScripts],
    privileged: !!addon.isPrivileged && !addon.isBuiltin && addon.id !== "uBlock0@raymondhill.net",
  };
}

export function check(addon) {
  return { ...assess(permissionsOf(addon)), enabled: !!addon.isActive, builtin: !!addon.isBuiltin, temporary: !!addon.temporarilyInstalled };
}

const listener = {
  onInstalled(addon) {
    if (addon.type !== "extension" || addon.isBuiltin || addon.isSystem) return;
    LimaExtensionCheck.warnAbout(addon).catch(error => Cu.reportError(error));
  },
};

export const LimaExtensionCheck = {
  started: false,
  /** Install toasts shown, for tests: [{ id, title }]. */
  shown: [],

  start() {
    if (this.started) return;
    this.started = true;
    lazy.AddonManager.addAddonListener(listener);
  },

  /** The toast for a newly installed add-on, if it needs one. */
  async warnAbout(addon) {
    const result = check(addon);
    const notice = installNotice(result);
    if (!notice) return null;
    this.shown.push({ id: addon.id, title: notice.title });
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    if (!win) return notice;
    const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
    showToast(win, {
      title: notice.title, detail: notice.detail, tone: notice.tone, duration: 15000,
      actions: [
        ["Remove", () => addon.uninstall().catch(error => Cu.reportError(error))],
        ["Review…", () => ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs").LimaTabs.openOrFocus(win, "about:lima?view=integrations&section=privacy")],
      ],
    });
    return notice;
  },

  /** Every add-on you installed (and uBlock Origin), warnings first. */
  async list() {
    const addons = await lazy.AddonManager.getAddonsByTypes(["extension"]);
    return sortChecks(addons.filter(addon => !addon.hidden && !addon.isSystem && (!addon.isBuiltin || addon.id === "uBlock0@raymondhill.net")).map(check));
  },

  /** Settings: remove or turn off one add-on. */
  async handle(payload = {}) {
    const action = String(payload.action ?? "list");
    if (action === "list") return this.list();
    const addon = await lazy.AddonManager.getAddonByID(String(payload.id ?? ""));
    if (!addon) throw new Error("That extension isn't installed any more.");
    if (action === "remove") { await addon.uninstall(); return this.list(); }
    if (action === "disable") { await addon.disable(); return this.list(); }
    if (action === "enable") { await addon.enable(); return this.list(); }
    throw new Error("Lima can't do that with an extension.");
  },
};
