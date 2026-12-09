/* What Mini Lima's header, card stack and hint line show, as data. Pure, so
 * `browser/tests/mini-view.test.mjs` runs it in Node.
 *
 *   [Slack] example.com                   Reader  Quick|Keep  Save  Open in Lima  ⋯
 *
 * The chip says which app the link came from; the site name stands for the
 * address (the whole of it on click or ⌘L). Back, forward and reload appear
 * once you've navigated inside the card. Pages that arrive while one is open
 * stack as cards: the newest on top, the one before it peeking above with
 * "+1"; click the peek to fan them out. The hint line shows the keys for the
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

/** The card stack for `count` pages: how many peek above the top card (at
 * most two) and the badge on the first ("+1", "+2"…). */
export function stackView(count) {
  const others = Math.max(0, Number(count) - 1 || 0);
  return { peeks: Math.min(2, others), badge: others ? `+${others}` : "" };
}

/** The key hints for the `uses`-th Mini Lima (counting from 0); none once
 * you've seen them a few times or turned hints off. */
export function keyHints(uses, { enabled = true, limit = HINT_USES } = {}) {
  return enabled && Number(uses) < limit ? KEY_HINTS : [];
}

const KEPT_BECAUSE = {
  you: "Kept: it stays until you close it (⌘W).",
  typing: "Kept because you typed in the page: it stays until you close it (⌘W).",
  media: "Kept because it's playing: it stays until you close it (⌘W).",
  download: "Kept while a download finishes: it stays until you close it (⌘W).",
  popup: "Kept while its sign-in window is open: it stays until you close it (⌘W).",
};

/** The Quick/Keep switch: which half is on and what it says. */
export function modeView(mode = "quick", reason = "") {
  const kept = mode === "kept";
  return {
    kept,
    quickTitle: "Quick: Esc or clicking elsewhere puts it away (it waits in Browsing Rewind)",
    keepLabel: kept ? "Kept" : "Keep",
    keepTitle: kept ? KEPT_BECAUSE[reason] ?? KEPT_BECAUSE.you : "Keep this page open until you close it",
  };
}

/** The note when a page arrives in a Mini Lima that's already open. A page
 * that opens it says nothing: the source chip shows where it came from. */
export function joinedHint({ app = "" } = {}) {
  const from = String(app ?? "").trim();
  return from ? `New page from ${from}` : "New page";
}

/** Fanned-out cards: up to five abreast, centred, the outer ones turned a
 * little like a hand of cards. Returns [{ x, y, rotate }] (card centres,
 * relative to the middle of the area) for `count` cards in `width`. */
export function fanLayout(count, width, { card = 220, gap = 16, perRow = 5, rowHeight = 210 } = {}) {
  const n = Math.max(0, Number(count) || 0);
  const columns = Math.max(1, Math.min(perRow, n, Math.floor((Math.max(width, card) + gap) / (card + gap))));
  const rows = Math.ceil(n / columns);
  return Array.from({ length: n }, (_, index) => {
    const row = Math.floor(index / columns);
    const inRow = row === rows - 1 ? n - row * columns : columns;
    const column = index - row * columns;
    const middle = (inRow - 1) / 2;
    const offset = column - middle;
    return {
      x: Math.round(offset * (card + gap)),
      y: Math.round((row - (rows - 1) / 2) * rowHeight + Math.abs(offset) * 6),
      rotate: inRow > 1 ? Math.round(offset * 3 * 10) / 10 : 0,
    };
  });
}

/** Where pages a Mini Lima from another app was dismissed with go: the
 * Rewind record's `name` is the app ("Slack"), or "another app". */
export function sourceName(app) {
  const name = String(app ?? "").trim().slice(0, 40);
  return name || "another app";
}
