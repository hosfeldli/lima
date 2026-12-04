/* Words and rules for the site panel and link previews (LimaSiteInfo,
 * LimaGlanceLinks). Pure, so `browser/tests` runs it in Node. */

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function list(parts) {
  if (parts.length < 2) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** "Lima hid 3 AI answers and 2 ads on this page", or null when nothing was hidden. */
export function cleanupSummary({ ai = 0, ads = 0, shorts = 0 } = {}) {
  const parts = [ai && plural(ai, "AI answer"), ads && plural(ads, "ad"), shorts && plural(shorts, "Short")].filter(Boolean);
  return parts.length ? `Lima hid ${list(parts)} on this page` : null;
}

/** The comma-separated host list with `host` added (off) or removed (on). */
export function withSite(listed, host, off) {
  const hosts = new Set(String(listed ?? "").split(",").map(name => name.trim()).filter(Boolean));
  if (off) hosts.add(host); else hosts.delete(host);
  return [...hosts].join(",");
}

/** Forget on close: the sites you chose, from the saved list (a JSON array of
 * sites such as "shop.example.co.uk"), cleaned up. */
export function forgetSites(saved) {
  let parsed = [];
  try { parsed = JSON.parse(saved || "[]"); } catch {}
  return [...new Set((Array.isArray(parsed) ? parsed : []).map(site => String(site).trim().toLowerCase())
    .filter(site => /^[a-z0-9.-]+$/.test(site) && site.includes(".")))].sort();
}

/** Whether `site` should be forgotten now: no tab still open is on it.
 * `openSites` are the sites of every tab left, unloaded ones included. */
export function lastTabClosed(site, openSites) {
  return !!site && !openSites.includes(site);
}

/** A page that is mostly a list of links to other pages: link aggregators,
 * directories, forums' front pages. `links`: links to other pages; `linkText`
 * and `text`: characters inside links and on the whole page. */
export function linkHeavy({ links, linkText, text }) {
  return links >= 25 && text > 0 && linkText / text >= 0.35;
}

/** Whether ⌥-click opens a link in Glance: only plain ⌥ with the main button,
 * on a link to a web page. */
export function previewClick({ button, altKey, metaKey, ctrlKey, shiftKey }, href) {
  return button === 0 && altKey && !metaKey && !ctrlKey && !shiftKey && /^https?:/i.test(href ?? "");
}
