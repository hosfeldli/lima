/* Tabs in use on your other Macs, and Take Over (LimaTabHandoff, the
 * runtime's sync.tabs.* and sync.message.*, sealed through Lima's relay).
 * Pure, for the node tests.
 *
 * The rules ("reasonable logic"):
 *  - A Mac claims a page (address without its #fragment) while it's the tab
 *    in front of its front window. It says when it came to front (`since`)
 *    and, if it took the page over from another Mac, when (`took`).
 *  - When two Macs claim the same page, one holds it: the one that took it
 *    over last, else the one that had it in front first. So opening a page
 *    another Mac is using never takes it from that Mac; only Take Over does.
 *  - A claim counts while that Mac said so in the last ten minutes and it's
 *    still connected, and never from a private window or a tab in a call.
 *  - A tab here that another Mac holds shows a small lock; in front, it's
 *    view only (you can read and scroll it, not type, click or submit) with
 *    a bar saying which Mac has it and Take Over. Take Over brings the page
 *    with its scroll position and form contents; the Mac that gave it up
 *    stops claiming it and shows "Taken over by" with Take Back. A tab in a
 *    call there is never taken: that Mac answers no. */

export const IN_USE_MS = 10 * 60_000;
export const SETTLE_MS = 8_000;
export const ANSWER_MS = 8_000;

/** A page's key: its address without the fragment; null for anything
 * that isn't a plain web page. */
export function presenceKey(url) {
  try {
    const parsed = new URL(String(url ?? ""));
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    parsed.hash = "";
    const text = parsed.href;
    return text.length <= 2048 ? text : null;
  } catch {
    return null;
  }
}

const handedAt = value => typeof value === "number" ? value : Number(value?.at) || 0;
const sinceOf = tab => Number(tab?.since) || Number(tab?.used) || 0;

/** This Mac's tabs as it tells your other Macs: one per page, the one in
 * front first. `tabs` are plain: { url, title, selected, used, since, took }.
 * A tab handed to another Mac doesn't claim its page until it comes to
 * front here again (`since` after the hand-off). */
export function presenceTabs(tabs, { handedOff = new Map(), now = Date.now(), limit = 400 } = {}) {
  const byKey = new Map();
  for (const tab of tabs ?? []) {
    const key = presenceKey(tab.url);
    if (!key) continue;
    const since = sinceOf(tab);
    const handed = handedAt(handedOff.get(key));
    const selected = !!tab.selected && !(handed && handed >= since);
    const item = { key, url: String(tab.url), title: String(tab.title ?? "").slice(0, 300), selected, used: Number(tab.used) || 0, since,
      took: selected ? Number(tab.took) || 0 : 0 };
    const known = byKey.get(key);
    if (!known || (item.selected && !known.selected) || (item.selected === known.selected && item.used > known.used)) byKey.set(key, item);
  }
  return [...byKey.values()].sort((a, b) => Number(b.selected) - Number(a.selected) || b.used - a.used).slice(0, limit);
}

/** Of two claims on one page, whether `a` holds it over `b`: the later
 * Take Over, else the earlier `since`, else the lower device id. */
export function holdsOver(a, b) {
  const tookA = Number(a.took) || 0, tookB = Number(b.took) || 0;
  if (tookA !== tookB) return tookA > tookB;
  const sinceA = sinceOf(a), sinceB = sinceOf(b);
  if (sinceA !== sinceB) return sinceA < sinceB;
  return String(a.device ?? "") < String(b.device ?? "");
}

/** Which tabs here another Mac holds: key → { device, name, used, since,
 * took, taken }. `local` are this Mac's presence tabs (with `device`, this
 * Mac's handle, for ties); `macs` what sync.tabs.others says. `taken` is
 * set when this Mac handed the page to that Mac in its current turn in
 * front. A page just handed off counts as held by the Mac it went to for
 * a few seconds even before that Mac says so. */
export function inUseElsewhere(local, macs, { now = Date.now(), settled = new Map(), handedOff = new Map(), device = "" } = {}) {
  const mine = new Map((local ?? []).map(tab => [tab.key, tab]));
  const out = new Map();
  for (const mac of macs ?? []) {
    if (mac.connected === false || !(now - (Number(mac.at) || 0) < IN_USE_MS)) continue;
    for (const tab of mac.tabs ?? []) {
      if (!tab.selected || !mine.has(tab.key)) continue;
      if ((settled.get(tab.key) ?? 0) > now - SETTLE_MS) continue;
      const claim = { device: mac.device, name: String(mac.name ?? "Another Mac"), used: Number(tab.used) || 0, since: sinceOf(tab), took: Number(tab.took) || 0 };
      const here = mine.get(tab.key);
      if (here.selected && holdsOver({ ...here, device }, claim)) continue;
      const known = out.get(tab.key);
      if (!known || holdsOver(claim, known)) out.set(tab.key, claim);
    }
  }
  for (const [key, handed] of handedOff) {
    if (!handed?.device || out.has(key) || !mine.has(key) || mine.get(key).selected) continue;
    if (!(now - handedAt(handed) < SETTLE_MS)) continue;
    out.set(key, { device: handed.device, name: String(handed.name ?? "Another Mac"), used: handedAt(handed), since: handedAt(handed), took: handedAt(handed) });
  }
  for (const [key, info] of out) {
    const handed = handedOff.get(key);
    const here = mine.get(key);
    info.taken = !!handed?.device && handed.device === info.device && handedAt(handed) >= sinceOf(here);
  }
  return out;
}

/** Tabs in front on your other Macs that this Mac doesn't have, for "Take
 * Over Tab from Another Mac" in ⌘K. */
export function takeableTabs(local, macs, { now = Date.now() } = {}) {
  const mine = new Set((local ?? []).map(tab => tab.key));
  const out = [];
  for (const mac of macs ?? []) {
    if (!(now - (Number(mac.at) || 0) < IN_USE_MS)) continue;
    for (const tab of mac.tabs ?? []) {
      if (tab.selected && !mine.has(tab.key) && presenceKey(tab.url)) out.push({ device: mac.device, name: String(mac.name ?? "Another Mac"), key: tab.key, url: tab.url, title: tab.title ?? "" });
    }
  }
  return out;
}

/** What a Mac asked to hand over answers: the page's state, or why not. */
export function answerTakeOver(request, tab) {
  if (!tab) return { type: "takeover-refused", body: { key: request?.key, reason: "That page isn't open there any more." } };
  if (tab.inCall) return { type: "takeover-refused", body: { key: request.key, reason: "It's in a call there." } };
  if (!tab.item) return { type: "takeover-refused", body: { key: request.key, reason: "That page can't move." } };
  return { type: "takeover-state", body: { key: request.key, item: tab.item } };
}

/** Plain words (the ⌘K command's notice). */
export function elsewhereWords(name) {
  return { title: `Open on ${name}`, detail: "Take Over brings it here where you left off: scroll position and anything typed." };
}

/** The view-only bar's words for each step: held (another Mac has it),
 * taken (you handed it to that Mac), taking, refused, silent (no answer). */
export function viewOnlyWords(phase, name, reason = "") {
  const mac = String(name || "your other Mac");
  switch (phase) {
    case "taken": return { title: `Taken over by ${mac}`, detail: "View only here", action: "Take Back" };
    case "taking": return { title: `Taking over from ${mac}…`, detail: "Bringing it here where you left off", action: "", busy: true };
    case "refused": return { title: `${mac} kept it`, detail: String(reason || "It said no.").replace(/\.?$/, "."), action: "Try Again", tone: "bad" };
    case "silent": return { title: `${mac} didn't answer`, detail: "It may be asleep or offline. The page here is as it was.", action: "Try Again", tone: "bad" };
    default: return { title: `In use on ${mac}`, detail: "View only here", action: "Take Over" };
  }
}

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " ", "Spacebar"]);
const BLOCKED = new Set(["click", "auxclick", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend",
  "submit", "beforeinput", "input", "paste", "cut", "drop", "dragstart", "dragover", "change"]);
const KEYS = new Set(["keydown", "keypress", "keyup"]);

/** Which events a view-only page keeps out: clicks, typing, forms, drops.
 * Scrolling (wheel, the arrow, page and space keys) and the browser's own
 * shortcuts (⌘ with a key: find, copy, zoom, tabs) still work. */
export function viewOnlyBlocks(event) {
  const type = String(event?.type ?? "");
  if (BLOCKED.has(type)) return true;
  if (!KEYS.has(type)) return false;
  if (event.metaKey && !["v", "x", "V", "X", "Enter", "Backspace", "Delete"].includes(event.key)) return false;
  if (SCROLL_KEYS.has(event.key) && !event.altKey && !event.ctrlKey) return false;
  return true;
}
