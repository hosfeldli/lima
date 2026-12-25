// The phone's runner for live pages (Browse/LivePages.swift), appended by
// recipe_bundle.py to the classic bundle of Lima's own tab-elsewhere.sys.mjs,
// unchanged: which fields may follow (liveFieldAllowed), how a live view
// travels (viewFields) and what a view-only page keeps out (viewOnlyBlocks,
// viewOnlyActivates). It runs in Lima's own content world in every frame, so
// the page can't see or change it, and does what the Mac's
// actors/LimaViewOnlyChild.sys.mjs does, line for line where it can:
//
//  - Followed (the top frame of the page the phone holds, while a Mac views
//    it): where it's scrolled to and the fields you changed go to the app at
//    most every 50 ms. Never a password, a card's details, a one-time code, a
//    hidden or a file field.
//  - View only (a Mac holds the page): reading and scrolling work; taps,
//    typing, forms, pasting and drops are kept out before the page's own
//    listeners. The first tap or key takes the page over, and the rest of it
//    never reaches the page. A touch that scrolls is never a tap: a touch is
//    only kept out once it ends where it began, so scrolling stays the page's.
//  - "apply": the Mac's scroll position and fields, straight there.
// Field ids are the Mac's: #id, else n:tag:name:index, else i:index.
const { liveFieldAllowed, viewFields, viewOnlyActivates, viewOnlyBlocks } = modules["tab-elsewhere.sys.mjs"];

const isTop = window.top === window;
const FIELDS = "input, textarea, select";
// The Mac's list, less the touches that start and move a scroll: those stay the page's.
const TYPES = ["click", "auxclick", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchend",
  "submit", "beforeinput", "input", "paste", "cut", "drop", "dragstart", "dragover", "change", "keydown", "keypress", "keyup"];
const REST = { pointer: new Set(["mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "touchend", "submit", "change", "input"]),
  key: new Set(["keypress", "keyup", "beforeinput", "input", "submit", "change", "click"]) };
const GESTURE_MS = 1500;
const STATE_EVERY_MS = 50;
/** A touch that moved less than this and lasted less than TAP_MS is a tap. */
const TAP_SLOP = 10;
const TAP_MS = 800;

let on = false, watching = false, listening = false, gesture = null, touch = null;
let stateTimer = null, sentAt = 0;
const dirty = new Set();

function post(message) {
  try { window.webkit.messageHandlers.limaLive.postMessage(JSON.stringify(message)); } catch {}
}

/** A field as liveFieldAllowed reads it. */
const describe = node => ({ tag: node.localName, type: node.type, autocomplete: node.getAttribute?.("autocomplete") ?? "",
  name: node.getAttribute?.("name") ?? "", id: node.id ?? "", editable: !FIELDS.includes(node.localName) && !!node.isContentEditable });

function editableRoot(node) {
  let root = null;
  for (let at = node; at?.isContentEditable; at = at.parentElement) root = at;
  return root;
}

function endGesture() {
  gesture = null;
  if (!on) listen(false);
}

function activate(kind, key) {
  if (gesture) return;
  gesture = { kind, key: key ?? "", until: Date.now() + GESTURE_MS };
  post({ type: "activate" });
}

function block(event) {
  if (gesture) {
    if (Date.now() > gesture.until) endGesture();
    else if (REST[gesture.kind].has(event.type) && (gesture.kind === "pointer" || !event.key || event.key === gesture.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === "click" || event.type === "auxclick" || (event.type === "keyup" && event.key === gesture.key)) endGesture();
      return;
    }
  }
  if (!on) return;
  if (event.type === "touchend") {
    // Only a tap is kept out (and takes the page over); the end of a scroll isn't.
    const point = event.changedTouches?.[0];
    const start = touch;
    touch = null;
    const tapped = start && point && Math.hypot(point.clientX - start.x, point.clientY - start.y) < TAP_SLOP && Date.now() - start.at < TAP_MS;
    if (!tapped) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    activate("pointer");
    return;
  }
  if (!viewOnlyBlocks(event)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  // A tap reaches here as pointer and mouse events only after its touchend; a
  // keyboard's key goes by the Mac's rule.
  if (event.type === "keydown" && viewOnlyActivates(event)) activate("key", event.key);
}

function touchStart(event) {
  const point = event.touches?.[0];
  touch = point && event.touches.length === 1 ? { x: point.clientX, y: point.clientY, at: Date.now() } : null;
}

function unfocus(event) {
  if (!on) return;
  const target = event.target;
  if (target && typeof target.blur === "function" && target !== window) {
    try { target.blur(); } catch {}
  }
}

function listen(want) {
  if (want && !listening) {
    listening = true;
    for (const type of TYPES) window.addEventListener(type, block, { capture: true });
    window.addEventListener("touchstart", touchStart, { capture: true, passive: true });
    window.addEventListener("focusin", unfocus, { capture: true });
  } else if (!want && listening) {
    listening = false;
    for (const type of TYPES) window.removeEventListener(type, block, { capture: true });
    window.removeEventListener("touchstart", touchStart, { capture: true });
    window.removeEventListener("focusin", unfocus, { capture: true });
  }
}

function set(want) {
  want = !!want;
  if (want === on) return on;
  on = want;
  if (on) {
    listen(true);
    try {
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) active.blur();
    } catch {}
  } else if (!gesture) {
    listen(false);
  } else {
    setTimeout(() => { if (gesture && Date.now() > gesture.until) endGesture(); }, GESTURE_MS + 50);
  }
  return on;
}

// MARK: Followed: the phone holds the page and a Mac views it

function onChange(event) {
  const target = event.composedPath?.()[0] ?? event.target;
  const field = target?.closest?.(FIELDS) ?? editableRoot(target);
  if (field) dirty.add(field);
  queue();
}

function onScroll() { queue(); }

function watch(want) {
  want = !!want && isTop;
  if (want === watching) return watching;
  watching = want;
  if (watching) {
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    for (const type of ["input", "change"]) window.addEventListener(type, onChange, { capture: true });
    queue();
  } else {
    window.removeEventListener("scroll", onScroll, { capture: true });
    for (const type of ["input", "change"]) window.removeEventListener(type, onChange, { capture: true });
    clearTimeout(stateTimer);
    stateTimer = null;
    dirty.clear();
  }
  return watching;
}

function queue() {
  if (stateTimer) return;
  const wait = Math.max(0, sentAt + STATE_EVERY_MS - Date.now());
  stateTimer = setTimeout(() => {
    stateTimer = null;
    if (!watching) return;
    sentAt = Date.now();
    post({ type: "state", state: snapshot() });
  }, wait);
}

/** Every field the page knows, in order, with the id the Macs give it. */
function fields() {
  const list = [...document.querySelectorAll(`${FIELDS}, [contenteditable]`)].filter(node => FIELDS.includes(node.localName) || editableRoot(node) === node);
  const named = new Map();
  return list.map((node, index) => {
    let id = `i:${index}`;
    if (node.id && document.getElementById(node.id) === node) id = `#${node.id}`;
    else if (node.getAttribute("name")) {
      const base = `n:${node.localName}:${node.getAttribute("name")}`;
      const n = named.get(base) ?? 0;
      named.set(base, n + 1);
      id = `${base}:${n}`;
    }
    return { node, id };
  });
}

function read(node) {
  if (node.localName === "select") {
    const options = [...node.options];
    return { value: { v: options.filter(option => option.selected).map(option => option.value).join("\u0001") },
      changed: options.some(option => option.selected !== option.defaultSelected) };
  }
  if (node.localName === "input" && ["checkbox", "radio"].includes(node.type)) return { value: { c: node.checked }, changed: node.checked !== node.defaultChecked };
  if (node.localName === "input" || node.localName === "textarea") return { value: { v: node.value }, changed: node.value !== node.defaultValue };
  if (node.isContentEditable) return { value: { v: node.innerText }, changed: false };
  return null;
}

/** Where the page is scrolled to and the fields that differ from how the
 * page made them (or that you changed), never the secret ones. */
function snapshot() {
  const out = [];
  for (const { node, id } of fields()) {
    if (!liveFieldAllowed(describe(node))) continue;
    const value = read(node);
    if (value && (dirty.has(node) || value.changed)) out.push({ f: id, ...value.value });
  }
  return { scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) }, fields: viewFields(out) };
}

// MARK: View only: following the Mac that holds the page

function apply(state) {
  if (!state || !isTop) return false;
  const byId = new Map(fields().map(({ node, id }) => [id, node]));
  for (const field of viewFields(state.fields)) {
    const node = byId.get(field.f);
    if (!node || !liveFieldAllowed(describe(node))) continue;
    try {
      if (typeof field.c === "boolean" && node.localName === "input") node.checked = field.c;
      else if (typeof field.v !== "string") continue;
      else if (node.localName === "select") {
        const wanted = new Set(field.v.split("\u0001"));
        for (const option of node.options) option.selected = wanted.has(option.value);
      } else if (node.localName === "input" || node.localName === "textarea") {
        if (node.value !== field.v) node.value = field.v;
      } else if (node.isContentEditable && node.innerText !== field.v) node.innerText = field.v;
    } catch {}
  }
  const x = Number(state.scroll?.x) || 0, y = Number(state.scroll?.y) || 0;
  if (Math.abs(window.scrollX - x) > 1 || Math.abs(window.scrollY - y) > 1) window.scrollTo({ left: x, top: y, behavior: "instant" });
  return true;
}

window.__limaLive = { set, watch, apply: text => apply(typeof text === "string" ? JSON.parse(text) : text), snapshot: () => JSON.stringify(snapshot()),
  state: () => ({ on, watching, top: isTop }) };
// Tells the app this frame is here, so it gets the page's mode (a frame that
// loads while the page is view only is too).
post({ type: "hello", top: isTop, url: location.href });
