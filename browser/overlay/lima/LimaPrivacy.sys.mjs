/* Settings → Privacy & Security: every site's permissions in one list
 * (Gecko's own permission store, the same one the site panel and ⌘K
 * change), the defaults new sites start with, the sites keeping data on
 * this Mac with Forget, and the block list. Only the Settings page in a
 * regular window reaches this (LimaParent). Private windows' permissions
 * are never listed: they end with the window. MCP access is not here; apps
 * have their own list in Settings → Integrations. */

import { SITE_DEFAULT, SITE_DEFAULTS, capabilityChoices, groupPermissions, OVERVIEW_TYPES } from "resource://lima/ui/site-permissions.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBlockedSites: "resource://lima/LimaBlockedSites.sys.mjs",
  SiteDataManager: "resource:///modules/SiteDataManager.sys.mjs",
});

const originOf = principal => { try { return principal.originNoSuffix ?? principal.origin; } catch { return ""; } };

/** Every stored permission for a web site, from regular windows. */
function storedPermissions() {
  const out = [];
  for (const permission of Services.perms.all) {
    const principal = permission.principal;
    if (!OVERVIEW_TYPES[permission.type]) continue;
    out.push({ origin: originOf(principal), type: permission.type, capability: permission.capability,
      expires: permission.expireType === Ci.nsIPermissionManager.EXPIRE_TIME ? permission.expireTime : 0,
      private: (principal.originAttributes?.privateBrowsingId ?? 0) > 0 || (principal.originAttributes?.userContextId ?? 0) > 0 });
  }
  return out;
}

function principalFor(origin) {
  const url = new URL(origin);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only websites have permissions.");
  return Services.scriptSecurityManager.createContentPrincipalFromOrigin(url.origin);
}

function readDefault(item) {
  if (item.type === "string") return Services.prefs.getStringPref(item.pref, item.fallback);
  return Services.prefs.getIntPref(item.pref, item.fallback);
}

export const LimaPrivacy = {
  /** [{ origin, host, permissions: [{ type, label, capability, state, expires, choices }] }] */
  permissions() {
    return groupPermissions(storedPermissions()).map(site => ({ ...site,
      permissions: site.permissions.map(item => ({ ...item, choices: capabilityChoices(item.type) })) }));
  },

  /** Changes one site's permission; `capability` null removes it (the site asks again). */
  setPermission(origin, type, capability) {
    if (!OVERVIEW_TYPES[type]) throw new Error("Lima doesn't manage that permission here.");
    const principal = principalFor(origin);
    if (capability === null || capability === undefined) {
      Services.perms.removeFromPrincipal(principal, type);
      // Private windows keep their own copy until they close.
      return this.permissions();
    }
    if (!capabilityChoices(type).some(([value]) => value === capability)) throw new Error("That isn't a choice for this permission.");
    Services.perms.addFromPrincipal(principal, type, capability, Ci.nsIPermissionManager.EXPIRE_NEVER);
    return this.permissions();
  },

  /** Removes every permission a site has. */
  resetSite(origin) {
    const principal = principalFor(origin);
    for (const permission of Services.perms.getAllForPrincipal(principal)) {
      if (OVERVIEW_TYPES[permission.type]) Services.perms.removeFromPrincipal(principal, permission.type);
    }
    return this.permissions();
  },

  defaults() {
    return SITE_DEFAULTS.map(item => ({ key: item.key, label: item.label, hint: item.hint, choices: item.choices, value: readDefault(item) }));
  },

  setDefault(key, value) {
    const item = SITE_DEFAULT[key];
    if (!item || !item.choices.some(([choice]) => choice === value)) throw new Error("That isn't a choice for this setting.");
    // Standard is Firefox's default; clearing it lets Firefox apply its own
    // values (ContentBlockingPrefs watches the category).
    if (item.type === "string") Services.prefs.setStringPref(item.pref, value);
    else if (value === item.fallback) Services.prefs.clearUserPref(item.pref);
    else Services.prefs.setIntPref(item.pref, value);
    return this.defaults();
  },

  /** Sites storing cookies or data on this Mac, largest first:
   * [{ host, usage (bytes), cookies, lastAccessed (ms) }]. */
  async sitesWithData() {
    await lazy.SiteDataManager.updateSites();
    const sites = await lazy.SiteDataManager.getSites();
    return sites.filter(site => site.baseDomain)
      .map(site => ({ host: site.baseDomain, usage: site.usage ?? 0, cookies: site.cookies?.length ?? 0, lastAccessed: +site.lastAccessed || 0 }))
      .sort((a, b) => b.usage - a.usage || b.cookies - a.cookies || a.host.localeCompare(b.host))
      .slice(0, 500);
  },

  /** Clears one site's cookies, storage and caches (its subdomains too).
   * History and permissions stay. */
  async forgetSite(host) {
    const name = String(host ?? "").trim().toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(name) || !name.includes(".")) throw new Error("That isn't a website.");
    await lazy.SiteDataManager.remove(name);
    return { host: name };
  },

  blocked() { return lazy.LimaBlockedSites.userRules(); },
  setBlocked(text) { return lazy.LimaBlockedSites.setUserRules(String(text ?? "")); },

  /** From Settings: one action with its payload. */
  async handle(payload) {
    const data = payload && typeof payload === "object" ? payload : {};
    switch (data.action) {
      case "permissions": return this.permissions();
      case "setPermission": return this.setPermission(String(data.origin ?? ""), String(data.type ?? ""), data.capability ?? null);
      case "resetSite": return this.resetSite(String(data.origin ?? ""));
      case "defaults": return this.defaults();
      case "setDefault": return this.setDefault(String(data.key ?? ""), data.value);
      case "sitesWithData": return this.sitesWithData();
      case "forgetSite": return this.forgetSite(data.host);
      case "blocked": return this.blocked();
      case "setBlocked": return this.setBlocked(data.text);
    }
    throw new Error("Lima doesn't know that privacy action.");
  },
};
