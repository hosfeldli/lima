/* Tabs in use on your other Macs, and Take Over (LimaTabHandoff, the
 * runtime's sync.tabs.* and sync.message.*, sealed through Lima's relay).
 * Pure, for the node tests.
 *
 * The rules ("reasonable logic"):
 *  - A tab here shows as in use on another Mac when that Mac has the same
 *    page (address without its #fragment) as the tab in front of one of its
 *    windows, it said so in the last ten minutes, and it's still connected.
 *  - Not when this Mac used the tab more recently than that Mac did: the
 *    last Mac you touched it on holds it.
 *  - Never a page this Mac took over or handed off in the last few seconds
 *    (the other Mac's next word settles it), and never a private window's.
 *  - The lock only marks the tab and offers Take Over when you open it; the
 *    tab still works. Take Over brings the page with its scroll position and
 *    form contents, and the other Mac stops counting the tab as in use. A
 *    tab in a call there is never taken: that Mac answers no. */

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

/** This Mac's tabs as it tells your other Macs: one per page, the one in
 * front first. `tabs` are plain: { url, title, selected, used }. */
export function presenceTabs(tabs, { handedOff = new Map(), now = Date.now(), limit = 400 } = {}) {
  const byKey = new Map();
  for (const tab of tabs ?? []) {
    const key = presenceKey(tab.url);
    if (!key) continue;
    // A tab you just handed to another Mac isn't in use here any more.
    const handed = handedOff.get(key);
    const selected = !!tab.selected && !(handed && handed > (tab.used ?? 0));
    const item = { key, url: String(tab.url), title: String(tab.title ?? "").slice(0, 300), selected, used: Number(tab.used) || 0 };
    const known = byKey.get(key);
    if (!known || (item.selected && !known.selected) || (item.selected === known.selected && item.used > known.used)) byKey.set(key, item);
  }
  return [...byKey.values()].sort((a, b) => Number(b.selected) - Number(a.selected) || b.used - a.used).slice(0, limit);
}

/** Which tabs here are in use on another Mac: key → { device, name, used }.
 * `local` are this Mac's presence tabs; `macs` what sync.tabs.others says. */
export function inUseElsewhere(local, macs, { now = Date.now(), settled = new Map() } = {}) {
  const mine = new Map((local ?? []).map(tab => [tab.key, tab]));
  const out = new Map();
  for (const mac of macs ?? []) {
    if (mac.connected === false || !(now - (Number(mac.at) || 0) < IN_USE_MS)) continue;
    for (const tab of mac.tabs ?? []) {
      if (!tab.selected || !mine.has(tab.key)) continue;
      if ((settled.get(tab.key) ?? 0) > now - SETTLE_MS) continue;
      const here = mine.get(tab.key);
      if ((here.used ?? 0) > (tab.used ?? 0) && here.selected) continue;
      const known = out.get(tab.key);
      if (!known || (tab.used ?? 0) > known.used) out.set(tab.key, { device: mac.device, name: String(mac.name ?? "Another Mac"), used: tab.used ?? 0 });
    }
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

/** Plain words. */
export function elsewhereWords(name) {
  return { title: `Open on ${name}`, detail: "Take Over brings it here where you left off: scroll position and anything typed." };
}
