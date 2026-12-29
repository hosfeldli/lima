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
 *    a bar saying which Mac has it, and it follows that Mac live: where it
 *    is scrolled to and what's typed in its fields (viewFields), sealed
 *    through the relay, a few times a second at most (VIEW_EVERY_MS).
 *  - The first click or key press anywhere in a view-only page takes it
 *    over (viewOnlyActivates); that click or key never reaches the page.
 *    The bar's Take Over does the same. Take Over keeps the page as it is
 *    here, already where the other Mac left off; the Mac that gave it up
 *    stops claiming it, shows "Taken over by" with Take Back, and follows
 *    this one. A tab in a call there is never taken: that Mac answers no.
 *  - Never followed: password fields, card numbers and one-time codes,
 *    hidden and file fields (liveFieldAllowed), private windows, the vault. */

export const IN_USE_MS = 10 * 60_000;
export const SETTLE_MS = 8_000;
export const ANSWER_MS = 8_000;
/** At most one live view update this often per page (each is a write to
 * the relay and a read on each Mac following it, so a page scrolled or
 * typed in without a break stays well inside the relay's budget). */
export const VIEW_EVERY_MS = 300;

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
      took: selected ? Number(tab.took) || 0 : 0, viewing: !!tab.viewing };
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

/** What a Mac asked to hand over answers: the page's state (and its live
 * view, when that Mac was following it), or why not. */
export function answerTakeOver(request, tab) {
  if (!tab) return { type: "takeover-refused", body: { key: request?.key, reason: "That page isn't open there any more." } };
  if (tab.inCall) return { type: "takeover-refused", body: { key: request.key, reason: "It's in a call there." } };
  if (!tab.item) return { type: "takeover-refused", body: { key: request.key, reason: "That page can't move." } };
  return { type: "takeover-state", body: { key: request.key, item: tab.item, ...(tab.live ? { live: tab.live } : {}) } };
}

/** The Macs following the page `key` this Mac has in front: those that
 * show it view only in front, said in the last ten minutes. */
export function viewWatchers(macs, key, { now = Date.now() } = {}) {
  if (!key) return [];
  return (macs ?? []).filter(mac => mac.connected !== false && now - (Number(mac.at) || 0) < IN_USE_MS
    && (mac.tabs ?? []).some(tab => tab.key === key && tab.viewing)).map(mac => String(mac.device ?? "")).filter(Boolean).sort();
}

const SECRET_TYPES = new Set(["password", "hidden", "file", "submit", "button", "reset", "image"]);
const SECRET_COMPLETE = /(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password|webauthn)(\s|$)/i;
const SECRET_NAME = /passw(or)?d|passcode|(^|[^a-z])(pw|pin|otp|totp|ssn|cvc|cvv|csc|2fa|mfa)([^a-z]|$)|one.?time|verification.?code|security.?code|card.?(number|no|num)|cc.?(num|number|exp|csc)|ccnum|iban|social.?security/i;

/** Whether a form field's value may follow to your other Macs: text,
 * choices and ticks, never a password, a card's details, a one-time code,
 * a hidden or file field. `field` is plain: { tag, type, autocomplete,
 * name, id, editable }. */
export function liveFieldAllowed(field) {
  const tag = String(field?.tag ?? "").toLowerCase();
  if (!["input", "textarea", "select"].includes(tag) && !field?.editable) return false;
  const type = String(field?.type ?? "").toLowerCase();
  if (tag === "input" && SECRET_TYPES.has(type)) return false;
  if (SECRET_COMPLETE.test(String(field?.autocomplete ?? ""))) return false;
  if (SECRET_NAME.test(String(field?.name ?? "")) || SECRET_NAME.test(String(field?.id ?? ""))) return false;
  return true;
}

/** The fields of a live view as they travel: at most 200, each with an id
 * and a value of at most 20,000 characters or a tick. */
export function viewFields(fields) {
  const out = [];
  for (const field of fields ?? []) {
    if (out.length >= 200) break;
    if (!field || typeof field.f !== "string" || !field.f || field.f.length > 300) continue;
    if (typeof field.v === "string") out.push({ f: field.f, v: field.v.slice(0, 20_000) });
    else if (typeof field.c === "boolean") out.push({ f: field.f, c: field.c });
  }
  return out;
}

/** The rest of a live view as it travels: the pointer (`x` a share of the
 * page's width, `y` in the page, `t` counting presses), the field you're in
 * and the page's turn. */
export function viewPresence(state) {
  const x = Number(state?.pointer?.x), y = Number(state?.pointer?.y);
  const pointer = state?.pointer && Number.isFinite(x) && Number.isFinite(y)
    ? { x: Math.min(1, Math.max(0, x)), y: Math.min(10_000_000, Math.max(0, y)), t: Math.max(0, Number(state.pointer.t) || 0) } : null;
  const focus = typeof state?.focus === "string" && state.focus.length <= 300 ? state.focus : "";
  return { ...(pointer ? { pointer } : {}), focus, turn: Math.max(0, Number(state?.turn) || 0) };
}

/** Whether what you did changed the page from its server: it asked for
 * something and says something else than before. A menu that opened, or a
 * page that only counts clicks, doesn't. `before` and `after`: { text, requests }. */
export function pageChanged(before, after) {
  return after.requests > before.requests && after.text !== before.text;
}

/** What the person there is doing, for the view-only bar; "" when nothing moved. */
export function viewActivity(before, now) {
  if (!before) return "";
  if (now.turn && before.turn && now.turn > before.turn) return "Updating";
  if (JSON.stringify(now.fields ?? []) !== JSON.stringify(before.fields ?? [])) return "Typing";
  if (now.scroll?.y !== before.scroll?.y || now.scroll?.x !== before.scroll?.x) return "Scrolling";
  if ((now.pointer?.t ?? 0) > (before.pointer?.t ?? 0)) return "Clicking";
  if (now.pointer?.x !== before.pointer?.x || now.pointer?.y !== before.pointer?.y) return "Pointing";
  return "";
}

/** Whether a live view another Mac sent is newer than the one applied. */
export function newerView(state, applied) {
  if (!state) return false;
  if (!applied) return true;
  const at = Number(state.at) || 0, before = Number(applied.at) || 0;
  return at !== before ? at > before : (Number(state.seq) || 0) > (Number(applied.seq) || 0);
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
    case "taken": return { title: `Taken over by ${mac}`, detail: "Following it live. Click or type to take it back", action: "Take Back" };
    case "taking": return { title: `Taking over from ${mac}…`, detail: "Bringing it here where you left off", action: "", busy: true };
    case "refused": return { title: `${mac} kept it`, detail: String(reason || "It said no.").replace(/\.?$/, "."), action: "Try Again", tone: "bad" };
    case "silent": return { title: `${mac} didn't answer`, detail: "It may be asleep or offline. The page here is as it was.", action: "Try Again", tone: "bad" };
    default: return { title: `In use on ${mac}`, detail: "Following it live. Click or type to take over", action: "Take Over" };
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

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS", "Dead", "Unidentified"]);

/** Whether an event a view-only page keeps out takes the page over: the
 * first press of the main button (or a touch), or a key that would type or
 * act. Scrolling, ⌘ shortcuts, a modifier on its own, a key held down and
 * the other mouse buttons don't. */
export function viewOnlyActivates(event) {
  const type = String(event?.type ?? "");
  if (type === "pointerdown" || type === "mousedown") return (Number(event.button) || 0) === 0 && event.isPrimary !== false;
  if (type === "touchstart") return true;
  if (type !== "keydown" || event.repeat || MODIFIERS.has(event.key)) return false;
  return viewOnlyBlocks(event);
}

