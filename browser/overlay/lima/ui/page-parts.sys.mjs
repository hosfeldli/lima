/* Parts of a page: the pure rules behind Pop Out This Part (LimaPagePopout),
 * Watch This Part (LimaPageWatch) and the picker that chooses them
 * (actors/LimaPagePartChild). No imports, no DOM of its own: the functions
 * take element-like objects (localName, id, parentElement, children,
 * getAttribute, textContent) so Node can test them.
 *
 *   partSelector(el)               → a stable CSS selector for `el`
 *   partLabel(el)                  → nearby words that name it ("Price")
 *   findPart(doc, part)            → the element again, after a reload
 *   fitZoom / clipTransform        → how a popout shows the part
 *   evaluateWatch(watch, before, after) → whether a check tells you
 *   textDiff(before, after)        → what changed, word by word
 *   handoff items ↔ SessionStore tab state */

/** Ids and classes that frameworks generate change between loads. */
const GENERATED = /^(?:[a-z]+-)?[0-9a-f]{6,}$|\d{4,}|^:r[0-9a-z]+:$|^(?:css|sc|jsx|emotion|svelte)-[\w-]+$|^ember\d+|^react-|^radix-|^headlessui-|^mui-\d/i;
const STABLE_ATTRIBUTES = ["data-testid", "data-test", "data-qa", "data-id", "itemprop", "aria-label", "name"];
const MAX_DEPTH = 14;

const cssEscape = value => String(value).replace(/([^\w-])/g, "\\$1").replace(/^(\d)/, "\\3$1 ");
const attrEscape = value => String(value).replace(/["\\]/g, "\\$&");
const children = node => [...(node?.children ?? [])];

/** Whether an id or class looks hand-written (kept across loads). */
export function stableName(name) {
  const text = String(name ?? "");
  return text.length > 0 && text.length <= 64 && !GENERATED.test(text);
}

function nthOfType(node) {
  const parent = node.parentElement;
  if (!parent) return "";
  const same = children(parent).filter(child => child.localName === node.localName);
  return same.length > 1 ? `:nth-of-type(${same.indexOf(node) + 1})` : "";
}

/** One step of the path: `#id`, `tag[data-testid="…"]` or `tag:nth-of-type(n)`. */
function step(node) {
  if (node.id && stableName(node.id)) return { text: `#${cssEscape(node.id)}`, anchored: true };
  for (const name of STABLE_ATTRIBUTES) {
    const value = node.getAttribute?.(name);
    if (value && value.length <= 80 && stableName(value.replace(/\s+/g, "-"))) {
      return { text: `${node.localName}[${name}="${attrEscape(value)}"]`, anchored: name.startsWith("data-") };
    }
  }
  return { text: `${node.localName}${nthOfType(node)}`, anchored: false };
}

/** A CSS selector for `el` that survives a reload: up from the element to
 * the nearest hand-written id (or the body), each step by a stable attribute
 * or its place among siblings of its kind. */
export function partSelector(el) {
  const steps = [];
  let node = el;
  for (let depth = 0; node && depth < MAX_DEPTH; depth++) {
    if (node.localName === "html") break;
    if (node.localName === "body") { steps.unshift("body"); break; }
    const { text, anchored } = step(node);
    steps.unshift(text);
    if (anchored) break;
    node = node.parentElement;
  }
  return steps.join(" > ");
}

const squash = text => String(text ?? "").replace(/\s+/g, " ").trim();

/** Words near `el` that name it: its own aria-label or title, a label for
 * it, the previous sibling's text or a heading just before it. Used to find
 * the part again when the page's structure moved. */
export function partLabel(el) {
  const own = squash(el.getAttribute?.("aria-label") || el.getAttribute?.("title"));
  if (own) return own.slice(0, 80);
  let node = el;
  for (let depth = 0; node && depth < 4; depth++) {
    let sibling = node.previousElementSibling;
    for (let hops = 0; sibling && hops < 3; hops++, sibling = sibling.previousElementSibling) {
      const text = squash(sibling.textContent);
      if (text && text.length <= 120) return text.slice(0, 80);
    }
    node = node.parentElement;
  }
  return "";
}

/** The part's text as a watch compares it: whitespace folded, capped. */
export function partText(el) {
  return squash(el?.innerText ?? el?.textContent).slice(0, 4000);
}

/** The element `part` names in `doc`, or null: its selector first; if
 * that's gone, an element of the same kind whose label (the words near it)
 * still matches. */
export function findPart(doc, part) {
  if (!doc || !part) return null;
  let found = null;
  try { found = part.selector ? doc.querySelector(part.selector) : null; } catch {}
  if (found) return found;
  // The part's own id is gone: so is the part.
  if (!part.label || !part.tag || /^#[^ >]+$/.test(part.selector ?? "")) return null;
  let candidates = [];
  try { candidates = [...doc.querySelectorAll(part.tag)]; } catch { return null; }
  return candidates.find(node => partLabel(node) === part.label) ?? null;
}

// MARK: Popout

/** The zoom that fits a `rect` (CSS px) into a `box` (the window's page
 * area), never above 4× or below 0.1×. */
export function fitZoom(rect, box) {
  if (!(rect?.width > 0 && rect?.height > 0 && box?.width > 0 && box?.height > 0)) return 1;
  return Math.max(0.1, Math.min(4, Math.min(box.width / rect.width, box.height / rect.height)));
}

/** The CSS transform on the popout's page: the part's top-left at the
 * window's top-left, scaled by `zoom`, centred in the box when it fits with
 * room to spare. */
export function clipTransform(rect, zoom, box = null) {
  const z = Number(zoom) || 1;
  const dx = box ? Math.max(0, (box.width - rect.width * z) / 2) : 0;
  const dy = box ? Math.max(0, (box.height - rect.height * z) / 2) : 0;
  const round = value => Math.round(value * 100) / 100;
  return `translate(${round(dx - rect.x * z)}px, ${round(dy - rect.y * z)}px) scale(${round(z)})`;
}

/** The popout window's first size: the part at 1× when that fits in
 * 640×480, scaled down to fit when it doesn't, and at least 160×90. */
export function popoutSize(rect, { max = { width: 640, height: 480 }, min = { width: 160, height: 90 } } = {}) {
  const zoom = Math.min(1, fitZoom(rect, max));
  return { width: Math.round(Math.max(min.width, rect.width * zoom)), height: Math.round(Math.max(min.height, rect.height * zoom)), zoom };
}

/** Whether two rects differ by more than half a pixel. */
export function rectMoved(a, b) {
  if (!a || !b) return a !== b;
  return ["x", "y", "width", "height"].some(key => Math.abs((a[key] ?? 0) - (b[key] ?? 0)) > 0.5);
}

// MARK: Watches

/** How often a watch checks, in minutes: 15 minutes to daily. */
export const WATCH_INTERVALS = [
  [15, "Every 15 minutes"], [30, "Every 30 minutes"], [60, "Every hour"], [180, "Every 3 hours"],
  [360, "Every 6 hours"], [720, "Every 12 hours"], [1440, "Every day"],
];
export const WATCH_CONDITIONS = [
  ["any", "It changes at all"], ["above", "A number goes above"], ["below", "A number goes below"], ["contains", "The text contains"],
];

export function intervalLabel(minutes) {
  return WATCH_INTERVALS.find(([value]) => value === minutes)?.[1] ?? `Every ${minutes} minutes`;
}

/** A valid interval (minutes), clamped to 15 minutes … a day. */
export function clampInterval(minutes) {
  const value = Math.round(Number(minutes));
  if (!Number.isFinite(value)) return 60;
  return Math.max(15, Math.min(1440, value));
}

/** The first number in `text` ("$1,299.50" → 1299.5, "−3" → -3), or null. */
export function parseNumber(text) {
  const match = String(text ?? "").replace(/\u2212/g, "-").match(/-?\d[\d,]*(?:\.\d+)?|-?\.\d+/);
  if (!match) return null;
  const value = Number(match[0].replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

/** "Tell me when it changes", "…goes above 50"… */
export function conditionLabel(condition) {
  const value = condition?.value ?? "";
  switch (condition?.kind) {
    case "above": return `When a number goes above ${value}`;
    case "below": return `When a number goes below ${value}`;
    case "contains": return `When the text contains “${value}”`;
    default: return "When it changes";
  }
}

/** Whether a check from `before` to `after` (the part's text, or null when
 * it wasn't found) tells you, and why. The first check only records. A
 * threshold or "contains" tells you when it becomes true, not every check
 * while it stays true. */
export function evaluateWatch(watch, before, after) {
  const condition = watch?.condition ?? { kind: "any" };
  if (after == null) return { notify: false, changed: false, reason: "missing" };
  if (before == null) return { notify: false, changed: false, reason: "first" };
  const changed = before !== after;
  if (!changed) return { notify: false, changed: false, reason: "same" };
  const holds = text => {
    switch (condition.kind) {
      case "above": { const n = parseNumber(text); const limit = Number(condition.value); return n != null && Number.isFinite(limit) && n > limit; }
      case "below": { const n = parseNumber(text); const limit = Number(condition.value); return n != null && Number.isFinite(limit) && n < limit; }
      case "contains": return !!condition.value && String(text).toLowerCase().includes(String(condition.value).toLowerCase());
      default: return true;
    }
  };
  if (condition.kind === "any" || !condition.kind) return { notify: true, changed: true, reason: "changed" };
  return holds(after) && !holds(before)
    ? { notify: true, changed: true, reason: condition.kind }
    : { notify: false, changed: true, reason: "changed-quietly" };
}

/** Word-level difference, as [{ op: "same" | "add" | "remove", text }]. */
export function textDiff(before, after) {
  const a = String(before ?? "").split(/(\s+)/).filter(Boolean);
  const b = String(after ?? "").split(/(\s+)/).filter(Boolean);
  // Too long for the table: the whole text out and in.
  if (a.length * b.length > 250_000) return [{ op: "remove", text: a.join("") }, { op: "add", text: b.join("") }];
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const out = [];
  const push = (op, text) => { const last = out.at(-1); if (last?.op === op) last.text += text; else out.push({ op, text }); };
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { push("same", a[i]); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) push("remove", a[i++]);
    else push("add", b[j++]);
  }
  while (i < a.length) push("remove", a[i++]);
  while (j < b.length) push("add", b[j++]);
  return out;
}

/** A diff in one line for a toast or notification: "42 → 37". */
export function diffSummary(before, after, max = 120) {
  const parts = textDiff(before, after).filter(part => part.op !== "same" && part.text.trim());
  const removed = squash(parts.filter(part => part.op === "remove").map(part => part.text).join(" "));
  const added = squash(parts.filter(part => part.op === "add").map(part => part.text).join(" "));
  const clip = text => (text.length > max / 2 ? `${text.slice(0, max / 2 - 1)}…` : text);
  if (removed && added) return `${clip(removed)} → ${clip(added)}`;
  if (added) return `Added: ${clip(added)}`;
  if (removed) return `Removed: ${clip(removed)}`;
  return "";
}

/** When a watch checks next (ms), from its last check and interval. */
export function nextCheckAt(watch, now = Date.now()) {
  const every = clampInterval(watch?.interval) * 60_000;
  return watch?.lastCheckedAt ? watch.lastCheckedAt + every : now;
}

/** Watches due now, soonest first; paused ones never are. */
export function dueWatches(watches, now = Date.now()) {
  return (watches ?? []).filter(watch => !watch.paused && nextCheckAt(watch, now) <= now)
    .sort((a, b) => nextCheckAt(a, now) - nextCheckAt(b, now));
}

/** Whether a check may run now: never in Low Power Mode, nor on battery
 * below 20 %. */
export function powerAllows(power) {
  if (!power) return true;
  if (power.lowPower) return false;
  if (power.onBattery && Number.isFinite(power.level) && power.level < 20) return false;
  return true;
}

// MARK: Handoff

/** "Sam's MacBook sent 3 tabs", "…sent the folder Trip". */
export function handoffWords(sender, count, folder = "") {
  const who = squash(sender) || "Another Mac";
  if (folder) return `${who} sent the folder ${squash(folder)}`;
  return `${who} sent ${count === 1 ? "a tab" : `${count} tabs`}`;
}

/** What a tab sends, from its SessionStore state: the page it's on, its
 * scroll position and form contents, and its container's name. */
export function itemFromTabState(state, container = "") {
  const entries = state?.entries ?? [];
  const entry = entries[Math.max(0, Math.min(entries.length - 1, (state?.index ?? entries.length) - 1))] ?? {};
  const url = String(entry.url ?? "");
  if (!/^https?:/.test(url)) return null;
  const item = { url, title: String(entry.title ?? "").slice(0, 300) };
  const scroll = state?.scroll?.scroll ?? entry.scroll ?? null;
  if (typeof scroll === "string" && /^\d+,\d+$/.test(scroll)) item.scroll = scroll;
  const form = state?.formdata ?? entry.formdata ?? null;
  if (form && typeof form === "object" && (form.id || form.xpath)) item.formdata = { ...form, url };
  if (container) item.container = String(container).slice(0, 60);
  return item;
}

/** The SessionStore state that opens a sent item where it was. */
export function tabStateFromItem(item, userContextId = 0) {
  const entry = { url: item.url, title: item.title ?? "", triggeringPrincipal_base64: "" };
  const state = { entries: [entry], index: 1, userContextId };
  if (item.scroll) state.scroll = { scroll: item.scroll };
  if (item.formdata) state.formdata = { ...item.formdata, url: item.url };
  return state;
}
