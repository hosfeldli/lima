/* Reading: where you got to in long pages, the Reading List, and the
 * pieces of a page ⌘K reads for you (its outline, the links in a
 * selection). Pure functions, so `browser/tests` runs them in Node. */

import { cleanLink } from "./formatter.sys.mjs";

export const PROGRESS_LIMIT = 500;
const DAY = 86_400_000;

/** One article, whatever tracking or fragment its link carried. */
export function progressKey(url) {
  const clean = cleanLink(url)?.url;
  if (!clean || !/^https?:/i.test(clean)) return null;
  return clean.replace(/#.*$/, "").replace(/^http:/i, "https:");
}

/** Whether a page is long enough to remember: three screens or more. */
export const isLong = ({ scrollHeight, viewport }) => scrollHeight >= viewport * 3 && viewport > 0;

/** Keeps where you got to: { [key]: { fraction, y, title, at } }, newest
 * first, at most PROGRESS_LIMIT. Finishing a page (95%) forgets it. */
export function rememberProgress(store, { url, fraction, y, title }, now = Date.now()) {
  const key = progressKey(url);
  const out = { ...(store && typeof store === "object" ? store : {}) };
  if (!key || !Number.isFinite(fraction)) return out;
  delete out[key];
  if (fraction >= 0.95) return out;
  if (fraction < 0.05 && !store?.[key]) return out;
  const kept = Object.entries(out).sort((a, b) => b[1].at - a[1].at).slice(0, PROGRESS_LIMIT - 1);
  return Object.fromEntries([[key, { fraction: Math.round(fraction * 1000) / 1000, y: Math.max(0, Math.round(y ?? 0)), title: String(title ?? "").slice(0, 200), at: now }], ...kept]);
}

/** Whether to offer "Continue reading": between 10% and 90%, left more
 * than two minutes ago, within the last 60 days. */
export function resumable(entry, now = Date.now()) {
  return !!entry && entry.fraction >= 0.1 && entry.fraction <= 0.9 && now - entry.at > 120_000 && now - entry.at < 60 * DAY;
}

export const percent = fraction => `${Math.round(fraction * 100)}%`;

/** Articles you started and didn't finish, newest first. */
export function inProgress(store, now = Date.now()) {
  return Object.entries(store ?? {}).filter(([, entry]) => entry.fraction >= 0.05 && now - entry.at < 60 * DAY)
    .sort((a, b) => b[1].at - a[1].at).map(([url, entry]) => ({ url, ...entry }));
}

/** Headings worth navigating by: in order, deduplicated, at most 150,
 * with the outline's lowest level as level 1. */
export function outline(headings) {
  const list = (headings ?? []).filter(heading => heading?.text?.trim()).slice(0, 150);
  const top = Math.min(...list.map(heading => heading.level), 6);
  return list.map(heading => ({ ...heading, text: heading.text.replace(/\s+/g, " ").trim().slice(0, 140), depth: Math.max(0, heading.level - top) }));
}

/** Links from a selection as Markdown, once each, in order. */
export function linksMarkdown(links) {
  const seen = new Set();
  const out = [];
  for (const { href, text } of links ?? []) {
    if (!/^https?:/i.test(href ?? "") || seen.has(href)) continue;
    seen.add(href);
    const label = String(text ?? "").replace(/\s+/g, " ").trim().replace(/[[\]\\]/g, "\\$&") || href;
    out.push(`- [${label.slice(0, 200)}](<${href.replace(/[<>\s]/g, encodeURIComponent)}>)`);
  }
  return out.join("\n");
}
