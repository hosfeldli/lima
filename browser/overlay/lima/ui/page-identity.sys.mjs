/* Content-aware duplicates: the same article at two addresses.
 *
 * Cleanup already treats two addresses as one page when they differ only by
 * tracking or share parameters, redirect wrappers or anchors (pageKey in
 * tab-cleanup). A page can also say which address it really is
 * (<link rel="canonical">, <meta property="og:url">), and two copies of one
 * article have nearly the same words. This module turns both into keys:
 *
 *   canonicalFor(url, { canonical, ogURL })  the address the page claims,
 *                                           when it's on the same site
 *   simhash(text)                           a 64-bit fingerprint of the words
 *   sameArticle(a, b)                       fingerprints within 3 bits, similar
 *                                           length and title, same site
 *
 * A page may only claim an address on its own site (www., m. and amp.
 * aside), so a page can never make Cleanup close a tab from another site.
 * Fingerprints are worked out on this Mac when Cleanup asks, from the text
 * of the page's article (or main part), and kept in memory only. */

const SITE_PREFIX = /^(www|m|mobile|amp)\./;

/** The site an address is on, ignoring www., m., mobile. and amp. */
export function articleSite(url) {
  try { return new URL(url).hostname.toLowerCase().replace(SITE_PREFIX, ""); } catch { return ""; }
}

/** The address a page says it is (canonical first, then og:url), when it's
 * an http(s) address on the page's own site; otherwise null. */
export function canonicalFor(url, { canonical = "", ogURL = "" } = {}) {
  const site = articleSite(url);
  if (!site) return null;
  for (const claim of [canonical, ogURL]) {
    if (typeof claim !== "string" || !claim) continue;
    let resolved;
    try { resolved = new URL(claim, url); } catch { continue; }
    if (!/^https?:$/.test(resolved.protocol) || articleSite(resolved.href) !== site) continue;
    return resolved.href;
  }
  return null;
}

/** Words for fingerprinting: lowercase letters and digits, in order. */
export function words(text) {
  return String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

// FNV-1a, 64-bit, on BigInt: stable and the same in every process.
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK = (1n << 64n) - 1n;
function hash64(value) {
  let hash = FNV_OFFSET;
  for (let i = 0; i < value.length; i++) {
    hash ^= BigInt(value.charCodeAt(i));
    hash = (hash * FNV_PRIME) & MASK;
  }
  return hash;
}

/** A 64-bit SimHash of `text` over three-word shingles, as 16 hex digits,
 * or "" when there are too few words to say anything. */
export function simhash(text, { shingle = 3, limit = 4000 } = {}) {
  const list = words(text).slice(0, limit);
  if (list.length < shingle + 20) return "";
  const weights = new Array(64).fill(0);
  for (let i = 0; i + shingle <= list.length; i++) {
    const hash = hash64(list.slice(i, i + shingle).join(" "));
    for (let bit = 0; bit < 64; bit++) weights[bit] += (hash >> BigInt(bit)) & 1n ? 1 : -1;
  }
  let result = 0n;
  for (let bit = 0; bit < 64; bit++) if (weights[bit] > 0) result |= 1n << BigInt(bit);
  return result.toString(16).padStart(16, "0");
}

/** How many of the 64 bits differ between two fingerprints. */
export function hamming(a, b) {
  if (!/^[0-9a-f]{16}$/.test(a ?? "") || !/^[0-9a-f]{16}$/.test(b ?? "")) return 64;
  let diff = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (diff) { count += Number(diff & 1n); diff >>= 1n; }
  return count;
}

const titleWords = title => new Set(words(title).filter(word => word.length > 2));
function titlesAlike(a, b) {
  const x = titleWords(a), y = titleWords(b);
  if (!x.size || !y.size) return false;
  let shared = 0;
  for (const word of x) if (y.has(word)) shared++;
  return shared / Math.min(x.size, y.size) >= 0.6;
}

/** The same article at two addresses: same site, fingerprints within 3
 * bits, text lengths within 15 % and titles that share most of their words.
 * Each side is { url, title, fingerprint, length }. */
export function sameArticle(a, b, { maxBits = 3 } = {}) {
  if (!a?.fingerprint || !b?.fingerprint || a.url === b.url) return false;
  if (articleSite(a.url) !== articleSite(b.url) || !articleSite(a.url)) return false;
  const [short, long] = [a.length || 0, b.length || 0].sort((m, n) => m - n);
  if (short < 600 || short / long < 0.85) return false;
  return hamming(a.fingerprint, b.fingerprint) <= maxBits && titlesAlike(a.title, b.title);
}
