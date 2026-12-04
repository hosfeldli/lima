/* Quick text transformations, offered where a piece of text already is: a
 * clipboard history item (Copy as…). Each one is pure and returns null when
 * it doesn't apply, so only the ones that change the text are offered.
 * When the formatter (roadmap §14) grows one shared engine, these move into
 * it; the clipboard keeps calling `transformsFor`. */

const words = text => text.match(/[\p{L}\p{N}]+/gu) ?? [];
const changed = (before, after) => (after !== null && after !== undefined && after !== before ? after : null);

function base64Decode(text) {
  const compact = text.trim();
  if (compact.length < 8 || compact.length % 4 === 1 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) return null;
  try {
    const bytes = Uint8Array.from(atob(compact.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    // Only text that reads as text.
    return /^[\P{C}\n\r\t]*$/u.test(decoded) ? decoded : null;
  } catch { return null; }
}

function base64Encode(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The transformations, in the order they're offered. */
export const TRANSFORMS = [
  { id: "trim", title: "Trimmed", run: text => text.split("\n").map(line => line.replace(/[ \t]+$/g, "")).join("\n").replace(/^\s+|\s+$/g, "").replace(/[ \t]{2,}/g, " ") },
  { id: "one-line", title: "One line", run: text => (text.includes("\n") ? text.split(/\s*\n\s*/).filter(Boolean).join(" ") : null) },
  { id: "upper", title: "UPPERCASE", run: text => text.toUpperCase() },
  { id: "lower", title: "lowercase", run: text => text.toLowerCase() },
  { id: "title", title: "Title Case", run: text => text.toLowerCase().replace(/(^|[\s\-–—(["“])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()) },
  { id: "sentence", title: "Sentence case", run: text => text.toLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()) },
  { id: "camel", title: "camelCase", run: text => { const list = words(text); return list.length > 1 ? list.map((word, i) => i ? word[0].toUpperCase() + word.slice(1).toLowerCase() : word.toLowerCase()).join("") : null; } },
  { id: "snake", title: "snake_case", run: text => { const list = words(text); return list.length > 1 ? list.map(word => word.toLowerCase()).join("_") : null; } },
  { id: "kebab", title: "kebab-case", run: text => { const list = words(text); return list.length > 1 ? list.map(word => word.toLowerCase()).join("-") : null; } },
  { id: "sort", title: "Lines sorted", run: text => { const lines = text.split("\n"); return lines.length > 1 ? [...lines].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })).join("\n") : null; } },
  { id: "dedupe", title: "Repeated lines removed", run: text => [...new Set(text.split("\n"))].join("\n") },
  { id: "json", title: "Formatted JSON", run: text => { try { const value = JSON.parse(text); return typeof value === "object" && value ? JSON.stringify(value, null, 2) : null; } catch { return null; } } },
  { id: "json-min", title: "Compact JSON", run: text => { try { const value = JSON.parse(text); return typeof value === "object" && value ? JSON.stringify(value) : null; } catch { return null; } } },
  { id: "url-decode", title: "URL-decoded", run: text => { if (!/%[0-9A-Fa-f]{2}/.test(text)) return null; try { return decodeURIComponent(text.replace(/\+/g, " ")); } catch { return null; } } },
  { id: "url-encode", title: "URL-encoded", run: text => (/[^A-Za-z0-9\-_.~]/.test(text) && text.length <= 4000 && !text.includes("\n") ? encodeURIComponent(text) : null) },
  { id: "clean-link", title: "Link without tracking", run: text => {
    let url;
    try { url = new URL(text.trim()); } catch { return null; }
    if (!/^https?:$/.test(url.protocol)) return null;
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_|igshid$|si$|ref_src$|spm$)/i.test(key)) url.searchParams.delete(key);
    return url.toString();
  } },
  { id: "base64-decode", title: "Base64-decoded", run: base64Decode },
  { id: "base64-encode", title: "Base64", run: text => (text.length <= 20000 ? base64Encode(text) : null) },
];

/** The transformations that change `text`: [{ id, title, text }]. */
export function transformsFor(text, { limit = 12 } = {}) {
  if (typeof text !== "string" || !text.trim() || text.length > 200000) return [];
  const out = [];
  for (const transform of TRANSFORMS) {
    let result = null;
    try { result = changed(text, transform.run(text)); } catch { result = null; }
    if (result !== null && !out.some(item => item.text === result)) out.push({ id: transform.id, title: transform.title, text: result });
    if (out.length >= limit) break;
  }
  return out;
}
