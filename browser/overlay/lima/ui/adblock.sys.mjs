/* Ad and tracker blocking is uBlock Origin's own (LimaAdBlock). The pieces
 * that need no browser, shared with the tests. */

export const UBO_ID = "uBlock0@raymondhill.net";

// uBO's own trusted directives (its default list), so its pages and the
// browser's never filter themselves.
const BUILT_IN_TRUST = ["about-scheme", "chrome-extension-scheme", "chrome-scheme", "moz-extension-scheme", "opera-scheme", "vivaldi-scheme", "wyciwyg-scheme"];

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

/** The one-time admin settings that hand uBO back its own (Lima 6.3 and
 * earlier turned these off and kept the lists and allow list itself): its
 * own list updates, dashboard, context menu and pre-connect setting again,
 * and the sites you'd allowed in Lima saved as uBO's own trusted sites. */
export function handoverPolicy({ allow = [] } = {}) {
  return {
    userSettings: [
      ["autoUpdate", "true"],
      ["contextMenuEnabled", "true"],
      ["prefetchingDisabled", "true"],
    ],
    toOverwrite: { trustedSiteDirectives: [...BUILT_IN_TRUST, ...allow] },
    disableDashboard: false,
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
