/* What Mini Lima's header, card stack and hint line show, as data. Pure, so
 * `browser/tests/mini-view.test.mjs` runs it in Node.
 *
 *   [Slack] example.com                   Reader  Quick|Keep  Save  Open in Lima  ⋯
 *
 * The chip says which app the link came from; the site name stands for the
 * address (the whole of it on click or ⌘L). Back, forward and reload appear
 * once you've navigated inside the card. With two or more pages, a row of
 * page pills sits under the header: every page, the one you're on lit,
 * picked with a click, ⌘1–9 or ⌃Tab. The hint line shows the keys for the
 * first few times you use Mini Lima. Quick or Kept is always visible: a
 * Quick card goes with Esc or a click elsewhere, a Kept one stays. */

/** How many times the key hints line shows (one per Mini Lima opened). */
export const HINT_USES = 3;

/** The keys the hint line names, in order. */
export const KEY_HINTS = [["Esc", "dismiss"], ["⌘S", "save"], ["⌘O", "open in Lima"], ["⌘L", "address"], ["⌘[", "back"]];

/** The site name the header shows for an address: the host without www,
 * "Mini Lima" for its own search page, a file's name, or the address. */
export function siteName(spec) {
  const text = String(spec ?? "");
  if (!text || text === "about:blank") return "";
  if (text.startsWith("about:lima")) return "Mini Lima";
  if (text.startsWith("about:reader")) {
    try { return siteName(decodeURIComponent(new URL(text).searchParams.get("url") ?? "")); } catch { return "Reader"; }
  }
  try {
    const url = new URL(text);
    if (/^https?:$/.test(url.protocol)) return url.hostname.replace(/^www\./, "");
    if (url.protocol === "file:") return decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "") || "File";
    if (url.protocol === "data:") return "Page";
  } catch {}
  return text;
}

/** Back, forward and reload show only once you've moved inside the card. */
export function navShown({ canGoBack = false, canGoForward = false } = {}) {
  return !!(canGoBack || canGoForward);
}

/** The pages row for `count` pages: shown from two, with what it reads to
 * VoiceOver ("2 pages"). */
export function pagesView(count) {
  const n = Math.max(0, Number(count) || 0);
  return { shown: n > 1, label: n === 1 ? "1 page" : `${n} pages` };
}

/** The page `delta` steps from `index` among `count`, wrapping round
 * (⌃Tab, ⌃⇧Tab, the arrow keys in the row). */
export function stepPage(index, count, delta) {
  const n = Math.max(0, Number(count) || 0);
  if (!n) return -1;
  const from = Math.min(n - 1, Math.max(0, Number(index) || 0));
  return ((from + Number(delta || 0)) % n + n) % n;
}

/** ⌘1–⌘8 pick that page and ⌘9 the last, as in a main window; -1 for none. */
export function pageForDigit(digit, count) {
  const d = Number(digit), n = Math.max(0, Number(count) || 0);
  if (!Number.isInteger(d) || d < 1 || d > 9 || !n) return -1;
  if (d === 9) return n - 1;
  return d <= n ? d - 1 : -1;
}

/** A pill's tooltip: the title, the site and its key ("⌘2"). */
export function pageTooltip({ title = "", spec = "", index = 0, count = 1 } = {}) {
  const site = siteName(spec);
  const name = String(title ?? "").trim() || site || "Page";
  const key = index < 8 ? `⌘${index + 1}` : index === count - 1 ? "⌘9" : "";
  return [name, site && site !== name ? site : "", key].filter(Boolean).join(" · ");
}

/** The key hints for the `uses`-th Mini Lima (counting from 0); none once
 * you've seen them a few times or turned hints off. */
export function keyHints(uses, { enabled = true, limit = HINT_USES } = {}) {
  return enabled && Number(uses) < limit ? KEY_HINTS : [];
}

const KEPT_BECAUSE = {
  you: "Kept: it stays until you close it (⌘W).",
  learned: "Kept because you usually keep these pages: it stays until you close it (⌘W). Quick lets it go.",
  typing: "Kept because you typed in the page: it stays until you close it (⌘W).",
  media: "Kept because it's playing: it stays until you close it (⌘W).",
  download: "Kept while a download finishes: it stays until you close it (⌘W).",
  popup: "Kept while its sign-in window is open: it stays until you close it (⌘W).",
};

/** The Quick/Keep switch: which half is on and what it says. `app`: the
 * app the page came from, for "you usually keep pages from Slack". */
export function modeView(mode = "quick", reason = "", { app = "" } = {}) {
  const kept = mode === "kept";
  const from = String(app ?? "").trim();
  const learned = from ? `Kept because you usually keep pages from ${from}: it stays until you close it (⌘W). Quick lets it go.` : KEPT_BECAUSE.learned;
  return {
    kept,
    quickTitle: "Quick: Esc or clicking elsewhere puts it away (it waits in Browsing Rewind)",
    keepLabel: kept ? "Kept" : "Keep",
    keepTitle: kept ? (reason === "learned" ? learned : KEPT_BECAUSE[reason] ?? KEPT_BECAUSE.you) : "Keep this page open until you close it",
  };
}

/** How a Mini Lima page opens: your setting, except that on-device learning
 * (`learned`: { mode } from LimaLearning, or null) may open it Kept when
 * you usually keep pages from that app or site. Learning never opens a page
 * Quick against a Kept setting, since Quick can put a page away: it only
 * ever keeps more. Returns { mode, keptBy }. */
export function openingMode({ keptByDefault = false, learned = null } = {}) {
  if (keptByDefault) return { mode: "kept", keptBy: "you" };
  if (learned?.mode === "kept") return { mode: "kept", keptBy: "learned" };
  return { mode: "quick", keptBy: "" };
}

/** What a Quick/Keep choice teaches LimaLearning, or null. `from`: the
 * state before ({ mode, keptBy }); `to`: the mode you chose; `how`:
 * "switch" (you clicked Quick or Keep) or "dismissed" (Esc on a Quick
 * page). Only your own choices teach: keeping by itself (typing, media, a
 * download) doesn't. */
export function modeLesson(from = {}, to, how = "switch") {
  if (how === "dismissed") return from.mode === "quick" ? { mode: "quick", amount: 0.25, corrected: false } : null;
  if (to !== "quick" && to !== "kept") return null;
  if (from.mode === to) return null;
  return { mode: to, amount: 1, corrected: from.keptBy === "learned" && to === "quick" };
}

/** The note when a page arrives in a Mini Lima that's already open. A page
 * that opens it says nothing: the source chip shows where it came from. */
export function joinedHint({ app = "" } = {}) {
  const from = String(app ?? "").trim();
  return from ? `New page from ${from}` : "New page";
}

/** Where pages a Mini Lima from another app was dismissed with go: the
 * Rewind record's `name` is the app ("Slack"), or "another app". */
export function sourceName(app) {
  const name = String(app ?? "").trim().slice(0, 40);
  return name || "another app";
}
