/* Remember what you read (Settings → Privacy, every part off until you turn
 * it on): the pure decisions, so node tests them. LimaRecall.sys.mjs and the
 * LimaRecall actor do the work; native/Sources/LimaRuntime/Recall.swift
 * keeps what's kept, sealed. See docs/architecture/recall.md.
 *
 *  - which pages may be remembered at all (never private windows, the vault,
 *    excluded or throwaway containers, excluded sites, sign-in, banking or
 *    health pages, or a page with a password field);
 *  - when a page counts as read (on screen 20 seconds, or 10 with a scroll);
 *  - paragraph fingerprints and which paragraphs changed since last time;
 *  - finding a line in open tabs' text;
 *  - when a scroll is worth a snapshot of the tab's past. */

import { sensitiveURL } from "./rewind-privacy.sys.mjs";

export const RECALL_PREFS = Object.freeze({
  /** J1: remember pages I read. */
  read: "lima.recall.read",
  /** J5: read text in pictures (needs nothing else on). */
  images: "lima.recall.images",
  /** J3: show what changed since my last visit. */
  changes: "lima.recall.changes",
  /** J3: on every site I revisit, instead of only the sites I choose. */
  changesEverywhere: "lima.recall.changesEverywhere",
  /** J3: the sites I chose (comma-separated). */
  changeSites: "lima.recall.changeSites",
  /** J4: search inside open tabs. */
  tabsText: "lima.recall.tabsText",
  /** J2: a scrubbable past for each tab. */
  tabPast: "lima.recall.tabPast",
  /** 30, 90 (to start) or 365 days. */
  retentionDays: "lima.recall.retentionDays",
  /** Never for these sites (comma-separated). */
  excludedSites: "lima.recall.excludedSites",
  /** Never for these containers (comma-separated userContextIds). */
  excludedContainers: "lima.recall.excludedContainers",
  /** Seconds on screen before a page counts as read (20). */
  readSeconds: "lima.recall.readSeconds",
});

export const RETENTION_CHOICES = Object.freeze([30, 90, 365]);
export const READ_SECONDS = 20;
/** Snapshots a tab keeps of its past. */
export const PAST_LIMIT = 24;
/** A closed tab's past keeps at most this many (with Browsing Rewind). */
export const KEPT_PAST_LIMIT = 8;

// MARK: Which pages

/** Sites that are banks, insurers or health care as a whole, beyond the
 * ones Browsing Rewind already never pictures (ui/rewind-privacy.sys.mjs). */
const CATEGORY_SITES = /(^|\.)(hsbc\.[a-z.]+|barclays\.[a-z.]+|lloydsbank\.com|natwest\.com|santander\.[a-z.]+|monzo\.com|starlingbank\.com|n26\.com|ally\.com|usbank\.com|discover\.com|pnc\.com|truist\.com|td\.com|tdbank\.com|rbc\.com|rbcroyalbank\.com|scotiabank\.com|bmo\.com|cibc\.com|commbank\.com\.au|westpac\.com\.au|anz\.com(\.au)?|nab\.com\.au|ing\.[a-z.]+|deutsche-bank\.de|bnpparibas\.[a-z.]+|creditkarma\.com|mint\.intuit\.com|nhs\.uk|webmd\.com|mayoclinic\.org|healthline\.com|kp\.org|kaiserpermanente\.org|onemedical\.com|teladoc\.com|betterhelp\.com|talkspace\.com|23andme\.com|goodrx\.com|cvs\.com|walgreens\.com|bupa\.[a-z.]+|aetna\.com|cigna\.com|uhc\.com|anthem\.com|bcbs\.com|humana\.com|healthcare\.gov|medicare\.gov|ssa\.gov)$/;
/** A host whose labels say what it's for ("onlinebanking.", "patient-portal."). */
const CATEGORY_LABELS = /(^|[.-])(bank|banking|onlinebanking|ebanking|netbank|health|healthcare|clinic|hospital|pharmacy|patient|patientportal|medical|insurance|login|signin|sso|auth)([.-]|$)/;

/** The site of an address or host, without www. ("" when there is none). */
export function siteOf(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return "";
  let host = text;
  try { host = new URL(text.includes("://") ? text : `https://${text}`).hostname; } catch { return ""; }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  // A name without a dot (localhost, an intranet host) is a site too.
  return /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(host) && !host.includes("..") ? host : "";
}

export function parseList(text) {
  return [...new Set(String(text ?? "").split(/[\s,]+/).filter(item => /[a-z0-9]/i.test(item) && !/\s/.test(item)).map(siteOf).filter(Boolean))];
}

export function onSite(url, site) {
  const host = siteOf(url);
  return !!host && !!site && (host === site || host.endsWith(`.${site}`));
}

/** Banking, health and sign-in pages, by address. */
export function sensitivePage(url) {
  if (sensitiveURL(url)) return true;
  const host = siteOf(url);
  return !host || CATEGORY_SITES.test(host) || CATEGORY_LABELS.test(host);
}

/** What may happen on a page, given where it is. `features` is what's on;
 * the answer turns off whatever this page may not have. A page with a
 * password field is checked again by the actor before anything is sent. */
export function pageFeatures(features, { url, isPrivate = false, container = 0, vault = 0, throwaway = [], excludedContainers = [], excludedSites = [], changeSites = [],
  changesEverywhere = false } = {}) {
  const none = { read: false, images: false, changes: false, tabsText: false, tabPast: false };
  if (isPrivate || !/^https?:/i.test(String(url ?? ""))) return { ...none, reason: isPrivate ? "private" : "address" };
  if (container && (container === vault || excludedContainers.includes(container) || throwaway.includes(container))) {
    return { ...none, reason: container === vault ? "vault" : "container" };
  }
  if (excludedSites.some(site => onSite(url, site))) return { ...none, reason: "site" };
  const out = { ...none };
  for (const key of Object.keys(none)) out[key] = !!features[key];
  if (sensitivePage(url)) {
    // Nothing of a bank, health or sign-in page is kept; its text in memory
    // for Search inside open tabs is all, as its title already is.
    out.read = out.images = out.changes = out.tabPast = false;
    out.reason = "sensitive";
  }
  if (out.changes && !changesEverywhere && !changeSites.some(site => onSite(url, site))) out.changes = false;
  return out;
}

// MARK: When a page counts as read

/** On screen `seconds` (20), or half that with a real scroll. */
export function actuallyRead({ visibleMs = 0, scrolledViewports = 0, seconds = READ_SECONDS } = {}) {
  const need = Math.max(1, Number(seconds) || READ_SECONDS) * 1000;
  return visibleMs >= need || (visibleMs >= need / 2 && scrolledViewports >= 1);
}

/** Readable text, tidied: one blank line between paragraphs, at most `max`. */
export function tidyText(text, max = 60_000) {
  return String(text ?? "").replace(/\r/g, "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

// MARK: What changed since your last visit

/** 32-bit FNV-1a of `text`, as 8 hex digits. */
export function hash(text) {
  let h = 0x811c9dc5;
  const value = String(text);
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export const normalizeParagraph = text => String(text ?? "").replace(/\s+/g, " ").trim();
/** Shorter paragraphs (bylines, buttons, dates) aren't compared. */
export const MIN_PARAGRAPH = 40;

/** The page's paragraphs as { h, t }: a hash of each and its first words. */
export function fingerprint(texts) {
  return texts.map(normalizeParagraph).filter(text => text.length >= MIN_PARAGRAPH).slice(0, 800)
    .map(text => ({ h: hash(text), t: text.slice(0, 80) }));
}

/** Which of `current` (texts, in page order) are new or changed since
 * `previous` (a fingerprint), as indices into `current`. Null when there's
 * nothing to compare with or the page is mostly different (another
 * article at the same address): underlining everything says nothing. */
export function changedParagraphs(previous, current) {
  if (!Array.isArray(previous) || !previous.length) return null;
  const known = new Set(previous.map(item => item.h));
  const changed = [];
  let compared = 0;
  current.forEach((text, index) => {
    const clean = normalizeParagraph(text);
    if (clean.length < MIN_PARAGRAPH) return;
    compared++;
    if (!known.has(hash(clean))) changed.push(index);
  });
  if (!compared) return null;
  if (changed.length / compared > 0.6) return null;
  return changed;
}

export function changesSummary(count) {
  return count === 1 ? "1 paragraph changed since your last visit" : `${count} paragraphs changed since your last visit`;
}

// MARK: Search inside open tabs

const words = text => String(text ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const fold = text => String(text ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** Lines of open tabs' text with every word of `query` (two letters or
 * more), best first: [{ key, line, score }]. `tabs`: [{ key, title, text }]. */
export function searchTabsText(tabs, query, { limit = 6 } = {}) {
  const wanted = [...new Set(words(query).filter(word => word.length >= 2))];
  if (!wanted.length || wanted.join("").length < 3) return [];
  const phrase = fold(query).trim();
  const found = [];
  for (const tab of tabs) {
    const text = String(tab.text ?? "");
    if (!text) continue;
    const folded = fold(text);
    if (!wanted.every(word => folded.includes(word))) continue;
    let best = null;
    for (const raw of text.split(/\n+/)) {
      const line = raw.replace(/\s+/g, " ").trim();
      if (line.length < 3) continue;
      const lower = fold(line);
      const hits = wanted.filter(word => lower.includes(word)).length;
      if (!hits) continue;
      const score = hits / wanted.length * 10 + (phrase.length > 3 && lower.includes(phrase) ? 6 : 0) - Math.min(3, line.length / 400);
      if (!best || score > best.score) best = { line, score };
      if (hits === wanted.length && score >= 16) break;
    }
    if (best && best.score >= 10 * Math.min(1, 2 / wanted.length)) found.push({ key: tab.key, line: excerpt(best.line, wanted), score: best.score });
  }
  return found.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** At most 160 characters of `line`, around the first word found. */
export function excerpt(line, wanted) {
  if (line.length <= 160) return line;
  const lower = fold(line);
  const at = Math.max(0, Math.min(...wanted.map(word => lower.indexOf(word)).filter(index => index >= 0)));
  const start = Math.max(0, at - 50);
  return `${start ? "…" : ""}${line.slice(start, start + 150).trim()}…`;
}

/** Where `passage` is in `text` once whitespace is ignored: [start, end]
 * in `text`, or null. Case and accents are ignored too. */
export function locate(text, passage) {
  const target = fold(passage).replace(/\s+/g, "");
  if (target.length < 3) return null;
  const map = [];
  let squashed = "";
  const folded = fold(text);
  // fold keeps length for most text; fall back to the original when not.
  const source = folded.length === text.length ? folded : String(text).toLowerCase();
  for (let i = 0; i < source.length; i++) {
    if (/\s/.test(source[i])) continue;
    map.push(i);
    squashed += source[i];
  }
  let at = squashed.indexOf(target);
  // A long passage that changed a little: its start is enough.
  if (at < 0 && target.length > 40) at = squashed.indexOf(target.slice(0, 40));
  if (at < 0) return null;
  const length = Math.min(target.length, squashed.length - at);
  return [map[at], map[at + length - 1] + 1];
}

// MARK: The tab's past

/** A scroll worth a snapshot: at least a screen and a half from the last one. */
export function scrollWorthSnapshot(lastY, y, viewport) {
  return Math.abs((Number(y) || 0) - (Number(lastY) || 0)) >= Math.max(200, (Number(viewport) || 800) * 1.5);
}

/** Adds `stop` to `stops`, oldest first: a stop on the same page entry at
 * nearly the same place replaces the last one; at most `limit`, the
 * oldest dropping first. */
export function addStop(stops, stop, limit = PAST_LIMIT) {
  const out = [...stops];
  const last = out[out.length - 1];
  if (last && last.entry === stop.entry && last.url === stop.url && Math.abs((last.y ?? 0) - (stop.y ?? 0)) < 40) out[out.length - 1] = { ...last, ...stop, id: last.id };
  else out.push(stop);
  while (out.length > limit) out.shift();
  return out;
}

/** "3 min ago", "yesterday", "12 Mar" for a snapshot or a read. */
export function agoText(at, now = Date.now()) {
  const seconds = Math.max(0, (now - at) / 1000);
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  const days = Math.round(seconds / 86_400);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: days > 300 ? "numeric" : undefined });
}
