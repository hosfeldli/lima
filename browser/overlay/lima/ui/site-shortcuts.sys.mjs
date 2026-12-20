/* Website shortcuts: a short word you type in the address field or Lima
 * Search that opens a site ("gh" → github.com). The whole entry is the word,
 * or the word, a slash and the rest ("gh/hosfeldli/lima" →
 * github.com/hosfeldli/lima): the rest is a path on most sites, and a search
 * on search-style ones (a %s or "?q=" address, or a site such as Google,
 * YouTube or Wikipedia saved at its home page). You set them in Settings →
 * Browsing or with
 * "Add Website Shortcut…" in ⌘K. Pure (no Gecko APIs), so `browser/tests`
 * runs it in Node; the pref holds the JSON object this module writes. */

export const SHORTCUTS_PREF = "lima.sites.shortcuts";
export const MAX_SHORTCUTS = 100;

/** A shortcut word: letters, digits, - and _, up to 24, or null. */
export function normalizeShortcut(text) {
  const word = String(text ?? "").trim().toLowerCase();
  return /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,23}$/u.test(word) ? word : null;
}

/** The web address a shortcut opens (https added to a bare one), or null. */
export function normalizeAddress(text) {
  let value = String(text ?? "").trim();
  if (!value || /\s/.test(value) || value.length > 2000) return null;
  if (/^(localhost|127\.0\.0\.1)(?=[:/]|$)/i.test(value)) value = `http://${value}`;
  else if (!/^[a-z][\w+.-]*:/i.test(value)) value = `https://${value}`;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) return null;
  // "github" alone isn't an address; a dot or localhost is.
  if (!url.hostname.includes(".") && url.hostname !== "localhost" && !/^\[/.test(url.hostname)) return null;
  return url.href;
}

/** The saved shortcuts as { word: address }, dropping anything invalid. */
export function parseShortcuts(json) {
  let raw;
  try { raw = typeof json === "string" ? JSON.parse(json || "{}") : json; } catch { return {}; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const word = normalizeShortcut(key);
    const url = normalizeAddress(value);
    if (word && url && !(word in out)) out[word] = url;
    if (Object.keys(out).length >= MAX_SHORTCUTS) break;
  }
  return out;
}

/** Adds or replaces one shortcut. Throws a sentence you can show. */
export function withShortcut(shortcuts, word, address) {
  const key = normalizeShortcut(word);
  if (!key) throw new Error("Use one short word: letters, numbers, - or _.");
  const url = normalizeAddress(address);
  if (!url) throw new Error("Enter a web address, like github.com.");
  const next = { ...parseShortcuts(shortcuts) };
  delete next[key];
  if (Object.keys(next).length >= MAX_SHORTCUTS) throw new Error(`You can keep up to ${MAX_SHORTCUTS} shortcuts.`);
  next[key] = url;
  return next;
}

export function withoutShortcut(shortcuts, word) {
  const next = { ...parseShortcuts(shortcuts) };
  delete next[normalizeShortcut(word) ?? ""];
  return next;
}

/** Sites saved at their home page whose "word/rest" is a search, and the
 * address the rest fills in (%s, encoded as a query). */
const SEARCH_SITES = [
  [/(^|\.)google\.[a-z.]+$/, "/search?q=%s"],
  [/(^|\.)duckduckgo\.com$/, "/?q=%s"],
  [/(^|\.)bing\.com$/, "/search?q=%s"],
  [/^search\.brave\.com$/, "/search?q=%s"],
  [/(^|\.)kagi\.com$/, "/search?q=%s"],
  [/(^|\.)ecosia\.org$/, "/search?q=%s"],
  [/(^|\.)youtube\.com$/, "/results?search_query=%s"],
  [/(^|\.)wikipedia\.org$/, "/w/index.php?search=%s"],
  [/(^|\.)amazon\.[a-z.]+$/, "/s?k=%s"],
  [/(^|\.)ebay\.[a-z.]+$/, "/sch/i.html?_nkw=%s"],
  [/^maps\.apple\.com$/, "/?q=%s"],
  [/(^|\.)stackoverflow\.com$/, "/search?q=%s"],
  [/^developer\.mozilla\.org$/, "/search?q=%s"],
];

/** Sites saved at their home page whose "word/rest" is a path under a
 * fixed folder ("npm/react" → npmjs.com/package/react). */
const PATH_SITES = [
  [/(^|\.)npmjs\.com$/, "/package/"],
  [/^pypi\.org$/, "/project/"],
  [/^crates\.io$/, "/crates/"],
  [/^pkg\.go\.dev$/, "/"],
];

const queryText = text => encodeURIComponent(text).replace(/%20/g, "+");

/** Splits "gh/hosfeldli/lima" into the word and what follows the slash, or
 * null when the entry isn't in that form. */
export function splitShortcut(query) {
  const match = String(query ?? "").trim().match(/^([\p{L}\p{N}][\p{L}\p{N}_-]{0,23})\/([\s\S]*)$/u);
  if (!match) return null;
  const word = normalizeShortcut(match[1]);
  return word ? { word, rest: match[2].trim() } : null;
}

/** Fills in a shortcut's address with what followed the slash:
 * { url, kind } where kind is "site" (nothing followed), "search" or "path". */
export function fillShortcut(address, rest) {
  const text = String(rest ?? "").trim();
  if (!text) {
    // A search address with nothing to search opens the site itself.
    if (address.includes("%s")) {
      try { return { url: `${new URL(address.replace(/%s/g, "")).origin}/`, kind: "site" }; } catch { return null; }
    }
    return { url: address, kind: "site" };
  }
  if (address.includes("%s")) return { url: address.replace(/%s/g, queryText(text)), kind: "search" };
  let base;
  try { base = new URL(address); } catch { return null; }
  // "example.com/search?q=" saved on purpose: the rest is the search.
  if (/[?&][^=&]+=$/.test(base.search)) return { url: `${base.href}${queryText(text)}`, kind: "search" };
  const home = base.pathname === "/" && !base.search;
  const host = base.hostname.replace(/^www\./, "");
  const search = home && SEARCH_SITES.find(([pattern]) => pattern.test(host));
  if (search) return { url: `${base.origin}${search[1].replace("%s", queryText(text))}`, kind: "search" };
  const folder = (home && PATH_SITES.find(([pattern]) => pattern.test(host))?.[1]) || "";
  // A path: the rest's own ?query and #fragment win over the saved one's.
  const parts = text.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  const path = parts[1].replace(/^\/+/, "");
  const prefix = (folder || base.pathname).replace(/\/+$/, "");
  const tail = parts[2] || parts[3] ? `${parts[2] ?? ""}${parts[3] ?? ""}` : `${base.search}${base.hash}`;
  let url;
  try { url = new URL(`${prefix}/${path}${tail}`, base.origin); } catch { return null; }
  // ".." can't climb above the saved address's site.
  if (url.origin !== base.origin) return null;
  return { url: url.href, kind: "path" };
}

/** What an entry opens as a website shortcut: the whole entry is the word,
 * or "word/rest". { word, rest, url, kind } or null. */
export function shortcutTarget(query, shortcuts) {
  const typed = String(query ?? "").trim();
  const split = splitShortcut(typed);
  const word = split?.word ?? normalizeShortcut(typed);
  if (!word || (!split && typed.length !== word.length)) return null;
  const map = parseShortcuts(shortcuts);
  if (!Object.hasOwn(map, word)) return null;
  const filled = fillShortcut(map[word], split?.rest ?? "");
  return filled ? { word, rest: split?.rest ?? "", ...filled } : null;
}

/** The address an entry opens as a website shortcut ("gh" or
 * "gh/hosfeldli/lima"), or null. */
export function shortcutURL(query, shortcuts) {
  return shortcutTarget(query, shortcuts)?.url ?? null;
}

/** How a shortcut entry reads in a result: "gh/hosfeldli/lima →
 * github.com/hosfeldli/lima", or "yt/cats → Search youtube.com for “cats”". */
export function shortcutTitle(target) {
  if (!target) return "";
  const typed = target.rest ? `${target.word}/${target.rest}` : target.word;
  if (target.kind === "search") {
    let host = target.url;
    try { host = new URL(target.url).host.replace(/^www\./, ""); } catch {}
    return `${typed} → Search ${host} for “${target.rest}”`;
  }
  return `${typed} → ${shortAddress(target.url)}`;
}

/** "github.com" or "github.com/orgs/x" for showing a shortcut's address. */
export function shortAddress(url) {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`.replace(/^\/$/, "");
    return `${parsed.host.replace(/^www\./, "")}${path}`;
  } catch { return String(url ?? ""); }
}
