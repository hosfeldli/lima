/* Focus sessions: the arithmetic, shared by LimaFocus and the tests. */
import { parseBlockList } from "./site-permissions.sys.mjs";

/** Suggested until you choose your own (⌘K → Focus…). */
export const DEFAULT_FOCUS_SITES = ["youtube.com", "x.com", "reddit.com", "instagram.com", "facebook.com", "tiktok.com", "netflix.com"];

/** Minutes for a session: whole minutes from 5 to 4 hours, 45 by default. */
export function focusDuration(minutes) {
  const value = Math.round(Number(minutes));
  return Number.isFinite(value) && value > 0 ? Math.max(5, Math.min(240, value)) : 45;
}

/** The sites to block, from text or a list ("https://www.youtube.com/x" → "youtube.com"). */
export function parseFocusSites(value) {
  return parseBlockList(Array.isArray(value) ? value.join("\n") : value);
}

/** What's left of a session at `now`: whole minutes (rounded up, so the
 * ring never reads 0 while it runs) and the fraction of the ring still lit. */
export function focusRemaining({ started, until }, now = Date.now()) {
  const total = Math.max(1, until - started);
  const left = Math.max(0, until - now);
  return { minutes: Math.ceil(left / 60_000), fraction: Math.min(1, left / total) };
}
