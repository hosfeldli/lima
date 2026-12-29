/* The extension check: what an add-on can see and change, in plain words.
 * LimaExtensionCheck feeds it each add-on's permissions (on install and in
 * Settings → Privacy & Security → Extensions). It warns when an add-on can
 * change Lima's own pages (privileged permissions, or access to about:,
 * moz-extension: or chrome: pages) or can read and change every website.
 * Lima's bundled uBlock Origin is described without the warning.
 *
 * Pure, so it's tested in Node. */

import { UBO_ID } from "./adblock.sys.mjs";

/** Host patterns that reach every website. */
const ALL_SITES = new Set(["<all_urls>", "*://*/*", "http://*/*", "https://*/*", "*://*", "ws://*/*", "wss://*/*"]);

/** Patterns for pages that belong to Lima or other extensions. */
const LIMA_PAGES = /^(about:|moz-extension:|chrome:|resource:|view-source:)/i;

/** Permissions only privileged (Mozilla- or Lima-signed) add-ons may hold:
 * with any of them an add-on can reach the browser itself. */
const PRIVILEGED = new Set(["mozillaAddons", "experiment_apis", "telemetry", "normandyAddonStudy", "networkStatus", "urlbar", "activityLog",
  "captivePortal", "geckoProfiler", "nativeMessaging.privileged", "trialML", "userScripts.privileged"]);

/** What each permission lets an add-on do, in plain words. Order is how they're listed. */
const SEES = [
  ["tabs", "Sees the address and title of every tab"],
  ["webNavigation", "Sees every page you go to"],
  ["history", "Can read and delete your browsing history"],
  ["topSites", "Sees the sites you visit most"],
  ["sessions", "Sees the tabs you closed recently"],
  ["bookmarks", "Can read and change your Reading List and Notebook folders"],
  ["cookies", "Can read the cookies sites keep, which can keep you signed in"],
  ["webRequest", "Can watch the requests pages make"],
  ["webRequestBlocking", "Can block or change the requests pages make"],
  ["declarativeNetRequest", "Can block or redirect pages and requests"],
  ["declarativeNetRequestWithHostAccess", "Can block or redirect pages and requests"],
  ["proxy", "Can send all your browsing through a server it chooses"],
  ["dns", "Can look up website addresses"],
  ["nativeMessaging", "Can talk to other apps on your Mac"],
  ["management", "Can see and turn off your other extensions"],
  ["privacy", "Can change Lima's privacy settings"],
  ["browserSettings", "Can change some of Lima's settings"],
  ["browsingData", "Can delete your browsing data"],
  ["downloads", "Sees your downloads and can start new ones"],
  ["downloads.open", "Can open files you downloaded"],
  ["clipboardRead", "Can read what you copy"],
  ["clipboardWrite", "Can change what you copy"],
  ["geolocation", "Can ask for your location"],
  ["pkcs11", "Can add security modules that handle certificates"],
  ["contextualIdentities", "Can see and change your containers"],
  ["find", "Can search the text of pages"],
  ["devtools", "Adds to the developer tools, where it sees the page you inspect"],
];

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "example.com" from a host pattern, or null for ones that aren't one site. */
export function siteOfPattern(pattern) {
  const match = /^(?:\*|https?|wss?|ftp):\/\/(?:\*\.)?([^/*]+)\//i.exec(String(pattern ?? ""));
  return match ? match[1].toLowerCase() : null;
}

/**
 * The check for one add-on: { id, name, level, warn, headline, sees,
 * sites }. `level` is "lima" (can change Lima's pages), "all-sites",
 * "some-sites", "bundled" (uBlock Origin) or "quiet". `addon` is
 * { id, name, permissions, origins, contentScripts, privileged, builtIn }.
 */
export function assess(addon = {}) {
  const name = String(addon.name || addon.id || "This extension");
  const permissions = new Set((addon.permissions ?? []).map(String));
  const patterns = [...(addon.origins ?? []), ...(addon.contentScripts ?? [])].map(String);
  const allSites = patterns.some(pattern => ALL_SITES.has(pattern));
  const limaPages = patterns.filter(pattern => LIMA_PAGES.test(pattern));
  const privileged = !!addon.privileged || [...permissions].some(permission => PRIVILEGED.has(permission));
  const sites = allSites ? [] : [...new Set(patterns.map(siteOfPattern).filter(Boolean))].sort();
  const sees = [];
  if (privileged) sees.push("Has privileged access, so it can change Lima's own pages and settings");
  else if (limaPages.length) sees.push("Asks to reach Lima's own pages or other extensions' pages");
  if (allSites) sees.push("Can read and change everything on every website you visit, including what you type");
  else if (sites.length) sees.push(`Can read and change what you see and type on ${sites.length > 3 ? plural(sites.length, "site") : sites.join(", ")}`);
  const seen = new Set();
  for (const [permission, text] of SEES) {
    if (permissions.has(permission) && !seen.has(text)) { seen.add(text); sees.push(text); }
  }
  const base = { id: addon.id ?? "", name, sees, sites, allSites };
  if (addon.id === UBO_ID) {
    return { ...base, level: "bundled", warn: false, headline: "uBlock Origin blocks ads and trackers",
      sees: ["Checks every page and request on every site, on this Mac, to block ads and trackers. Lima includes it; it sends nothing about your browsing anywhere."] };
  }
  if (privileged || limaPages.length) {
    return { ...base, level: "lima", warn: true, headline: `${name} can change Lima's own pages` };
  }
  if (allSites) return { ...base, level: "all-sites", warn: true, headline: `${name} can read and change every website` };
  if (sites.length) return { ...base, level: "some-sites", warn: false, headline: `${name} works on ${sites.length > 3 ? plural(sites.length, "site") : sites.join(", ")}` };
  return { ...base, level: "quiet", warn: false, headline: sees.length ? `${name} can't read websites` : `${name} can't read websites or your data` };
}

/** The toast after an install: null when there's nothing to warn about. */
export function installNotice(check) {
  if (!check?.warn) return null;
  return {
    title: check.headline,
    detail: `${check.sees.slice(0, 2).join(". ")}. Keep it only if you trust who made it.`,
    tone: check.level === "lima" ? "bad" : "caution",
  };
}

/** Settings' list: warnings first, then by name. */
export function sortChecks(checks) {
  const rank = { lima: 0, "all-sites": 1, bundled: 3, "some-sites": 2, quiet: 4 };
  return [...checks].sort((a, b) => (rank[a.level] ?? 5) - (rank[b.level] ?? 5) || a.name.localeCompare(b.name));
}
