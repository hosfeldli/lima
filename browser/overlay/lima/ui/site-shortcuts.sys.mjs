/* Website shortcuts: a short word you type in the address field or Lima
 * Search that opens a site ("gh" → github.com). No special syntax: the whole
 * entry has to be the word. You set them in Settings → Browsing or with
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

/** The address an entry opens when the whole entry is a shortcut, or null. */
export function shortcutURL(query, shortcuts) {
  const word = normalizeShortcut(query);
  if (!word || String(query).trim().length !== word.length) return null;
  const map = parseShortcuts(shortcuts);
  return Object.hasOwn(map, word) ? map[word] : null;
}

/** "github.com" or "github.com/orgs/x" for showing a shortcut's address. */
export function shortAddress(url) {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`.replace(/^\/$/, "");
    return `${parsed.host.replace(/^www\./, "")}${path}`;
  } catch { return String(url ?? ""); }
}
