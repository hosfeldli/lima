/* Built-in ad blocking: the pieces that need no browser, shared by
 * LimaAdBlock (chrome), Settings and the tests. The engine is uBlock Origin,
 * shipped unmodified; Lima drives it only through uBO's documented admin
 * settings (managed storage), so its own controls are the source of truth. */

export const UBO_ID = "uBlock0@raymondhill.net";

/** What you can choose in Settings → Privacy → Ad blocking. Every list is
 * one uBlock Origin ships inside the add-on, so nothing is fetched to use
 * it; new copies arrive with Lima's own signed updates. */
export const LIST_CHOICES = [
  { id: "ads", label: "Ads", detail: "EasyList and uBlock filters, with the rules that hide empty ad slots",
    assets: ["easylist", "ublock-filters", "ublock-quick-fixes"] },
  { id: "trackers", label: "Trackers", detail: "EasyPrivacy and uBlock's privacy filters", assets: ["easyprivacy", "ublock-privacy"] },
  { id: "malware", label: "Malware and scam sites", detail: "uBlock's badware list and the Online Malicious URL Blocklist",
    assets: ["ublock-badware", "urlhaus-1"] },
  { id: "servers", label: "Ad and tracking servers", detail: "Peter Lowe's list", assets: ["plowe-0"] },
];

export const DEFAULT_LISTS = LIST_CHOICES.map(list => list.id);

/** Always on: uBO's own fixes for pages its other lists would break. */
const ALWAYS = ["ublock-unbreak", "user-filters"];

/** uBO's own trusted directives, kept so its pages never filter themselves. */
const BUILT_IN_TRUST = ["chrome-extension-scheme", "moz-extension-scheme"];

/** A site from what someone typed or pasted: "https://www.Example.com/a"
 * → "www.example.com". Null for anything that isn't a host name. */
export function siteHost(text) {
  let value = String(text ?? "").trim().toLowerCase();
  if (!value) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(value)) {
    try { value = new URL(value).hostname; } catch { return null; }
  }
  value = value.replace(/^\*\./, "").replace(/[/?#:].*$/, "").replace(/\.$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value) || value.length > 253) return null;
  if (value.split(".").some(label => !label || label.length > 63 || label.startsWith("-") || label.endsWith("-"))) return null;
  return value;
}

/** The allow list from text, one site per line (or commas): unique, sorted. */
export function parseAllowList(text) {
  const hosts = String(text ?? "").split(/[\s,]+/).map(siteHost).filter(Boolean);
  return [...new Set(hosts)].sort();
}

/** Whether `host` is on the allow list (a listed site covers its subdomains). */
export function isAllowed(allow, host) {
  const name = siteHost(host);
  if (!name) return false;
  return allow.some(site => name === site || name.endsWith(`.${site}`));
}

/** The allow list with `host` added or removed. Removing also drops a
 * listed parent site, so the switch always does what it says. */
export function withSite(allow, host, allowed) {
  const name = siteHost(host);
  if (!name) return [...allow];
  const rest = allow.filter(site => allowed ? site !== name : !(name === site || name.endsWith(`.${site}`)));
  return allowed ? [...new Set([...rest, name])].sort() : rest;
}

/** The chosen list ids, in a known order, ignoring unknown ones. */
export function chosenLists(ids) {
  const wanted = new Set(Array.isArray(ids) ? ids : String(ids ?? "").split(",").map(id => id.trim()));
  return LIST_CHOICES.filter(list => wanted.has(list.id)).map(list => list.id);
}

/** uBO's asset keys for the chosen lists. */
export function filterAssets(ids) {
  const chosen = new Set(chosenLists(ids));
  return [...LIST_CHOICES.filter(list => chosen.has(list.id)).flatMap(list => list.assets), ...ALWAYS];
}

/** uBO's managed storage (its admin settings, read when it starts):
 * - no updates of its own: filter lists arrive inside the add-on with Lima's
 *   signed updates, and LimaAdBlock refuses any request uBO makes itself;
 * - Firefox's own pre-connecting stays on (uBO would turn it off);
 * - no dashboard, cloud storage or "Block element" menu item: Lima's
 *   Settings and site panel are the controls;
 * - the chosen lists and the allow list, overwritten at every start.
 * The user-filters line names the lists, so a change of lists also changes
 * uBO's user filters, which makes it rebuild its engine instead of reusing
 * the one it cached for the old lists. */
export function managedPolicy({ lists = DEFAULT_LISTS, allow = [] } = {}) {
  const assets = filterAssets(lists);
  return {
    userSettings: [
      ["autoUpdate", "false"],
      ["cloudStorageEnabled", "false"],
      ["contextMenuEnabled", "false"],
      ["showIconBadge", "true"],
      ["advancedUserEnabled", "false"],
      // uBO turns off Firefox's pre-connecting by default; Lima keeps it, so
      // the link under the pointer and Lima Search's result connect early.
      ["prefetchingDisabled", "false"],
    ],
    // uBO's stored list goes back to its built-ins, and Lima's allow list is
    // added in memory at every start (toAdd), so it's never saved twice.
    adminSettings: JSON.stringify({ netWhitelist: BUILT_IN_TRUST.join("\n") }),
    toAdd: { trustedSiteDirectives: [...allow] },
    toOverwrite: {
      filterLists: assets,
      filters: [`! Lima: ${chosenLists(lists).join(",") || "none"}`],
    },
    // uBO saves its built engine 53 s after lists change; Lima's lists only
    // change when you choose, so save it soon after and stay idle after that.
    advancedSettings: [["selfieDelayInSeconds", "8"]],
    disableDashboard: true,
  };
}

/** "Ads blocked: N" from uBO's button title for a tab, "uBlock Origin (14)"
 * or "(1k)"; null when it's off for the page or hasn't counted yet. */
export function blockedFromTitle(title) {
  const match = /\(([^()]*)\)\s*$/.exec(String(title ?? ""));
  if (!match) return null;
  const text = match[1].trim();
  if (text === "off") return { off: true, count: 0, text: "0" };
  if (!/^\d+(?:\.\d+)?[kKmM]?$/.test(text)) return null;
  const scale = /k$/i.test(text) ? 1000 : /m$/i.test(text) ? 1_000_000 : 1;
  return { off: false, count: Math.round(parseFloat(text) * scale), text };
}

/** Whether a request uBO makes for itself may go out. Only its own files
 * and data: inside the add-on; anything on the network is refused, so lists
 * never update from third parties behind Lima's back. */
export function extensionRequestAllowed(url) {
  return !/^(?:https?|wss?|ftp):/i.test(String(url ?? ""));
}
