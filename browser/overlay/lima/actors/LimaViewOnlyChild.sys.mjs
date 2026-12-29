/* A page in use on another Mac, in the page (LimaTabHandoff), and the page
 * this Mac holds while another Mac follows it.
 *
 * View only: you can read it and scroll it (wheel, trackpad, the arrow, page
 * and space keys) and use the browser's own shortcuts; clicks, typing,
 * forms, pasting and drops are kept out, and whatever had focus loses it.
 * The first click or key press takes the page over (viewOnlyActivates): it
 * tells the browser, and the rest of that click or key (up, click, the
 * typed character) is kept out too, even once the page is live again, so
 * the click that takes over never follows a link or submits a form. While
 * it's view only the page follows the Mac that holds it: the browser hands
 * this frame that Mac's scroll position and fields ("apply").
 *
 * Followed (the top frame of the page this Mac holds, while another Mac
 * views it): where it's scrolled to and the fields you changed go to the
 * browser, at most every 50 ms (it sends them on, sealed, at most every
 * VIEW_EVERY_MS). Never a password, a card's details, a one-time code, a
 * hidden or a file field (liveFieldAllowed). With them go where the pointer
 * is, which field you're in, and a count (`turn`) that goes up when the page
 * loads again or what you did there changed what it says from its server; the
 * Mac following then loads its copy again, so the two say the same.
 *
 * Each frame follows the shared `lima.viewOnly` and `lima.viewWatch` lists
 * of browsers (and the browser's direct word), so a frame that loads while
 * the page is view only or followed is too. Registered only while some page
 * is; when none is, it's unregistered, which takes every listener away. The
 * page itself is left exactly as it is and keeps running. */

import { liveFieldAllowed, pageChanged, viewFields, viewOnlyActivates, viewOnlyBlocks } from "resource://lima/ui/tab-elsewhere.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const KEY = "lima.viewOnly";
const WATCH_KEY = "lima.viewWatch";
const TYPES = ["click", "auxclick", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend",
  "submit", "beforeinput", "input", "paste", "cut", "drop", "dragstart", "dragover", "change", "keydown", "keypress", "keyup"];
/** What's left of a click or a key press once it took the page over. */
const REST = { pointer: new Set(["mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "touchend", "submit", "change", "input"]),
  key: new Set(["keypress", "keyup", "beforeinput", "input", "submit", "change", "click"]) };
const GESTURE_MS = 1500;
const STATE_EVERY_MS = 50;
const FIELDS = "input, textarea, select";
/** How long after a click or Return the page has to say something new. */
const SETTLE_MS = 1500;
const TEXT_LIMIT = 200_000;

function listed(key, browserId) {
  try {
    const ids = Services.cpmm.sharedData.get(key);
    return Array.isArray(ids) && ids.includes(browserId);
  } catch {
    return false;
  }
}

/** A field as liveFieldAllowed reads it. */
const describe = node => ({ tag: node.localName, type: node.type, autocomplete: node.getAttribute?.("autocomplete") ?? "",
  name: node.getAttribute?.("name") ?? "", id: node.id ?? "", editable: !FIELDS.includes(node.localName) && !!node.isContentEditable });

/** The topmost editable element `node` is in (a contenteditable region). */
function editableRoot(node) {
  let root = null;
  for (let at = node; at?.isContentEditable; at = at.parentElement) root = at;
  return root;
}

export class LimaViewOnlyChild extends JSWindowActorChild {
  #on = false;
  #targets = [];
  #listening = false;
  /** The click or key that took the page over, while its rest is kept out. */
  #gesture = null;
  #watching = false;
  #dirty = new Set();
  #stateTimer = null;
  #sentAt = 0;
  #pointer = null;
  #turn = 0;
  #settleTimer = null;

  #onShared = event => {
    if (event.changedKeys?.includes(KEY)) this.#set(listed(KEY, this.browsingContext.browserId));
    if (event.changedKeys?.includes(WATCH_KEY)) this.#watch(listed(WATCH_KEY, this.browsingContext.browserId));
  };

  #block = event => {
    const gesture = this.#gesture;
    if (gesture) {
      if (Date.now() > gesture.until) this.#endGesture();
      else if (REST[gesture.kind].has(event.type) && (gesture.kind === "pointer" || !event.key || event.key === gesture.key)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type === "click" || event.type === "auxclick" || (event.type === "keyup" && event.key === gesture.key)) this.#endGesture();
        return;
      }
    }
    if (!this.#on || !viewOnlyBlocks(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // The first click or key takes the page over; the rest of it stays out.
    if (viewOnlyActivates(event) && !this.#gesture) {
      const kind = event.type === "keydown" ? "key" : "pointer";
      this.#gesture = { kind, key: event.key ?? "", until: Date.now() + GESTURE_MS };
      try { this.sendAsyncMessage("activate", { type: event.type }); } catch {}
    }
  };

  /** You scrolled it yourself: what's drawn over the page no longer fits it. */
  #moved = () => { if (this.#on) { try { this.sendAsyncMessage("moved", {}); } catch {} } };

  #unfocus = event => {
    if (!this.#on) return;
    const target = event.target;
    if (target && typeof target.blur === "function" && target !== this.contentWindow) {
      try { target.blur(); } catch {}
    }
  };

  actorCreated() {
    try {
      Services.cpmm.sharedData.addEventListener("change", this.#onShared);
      this.#listening = true;
    } catch {}
    this.#set(listed(KEY, this.browsingContext.browserId));
    this.#watch(listed(WATCH_KEY, this.browsingContext.browserId));
  }

  didDestroy() {
    this.#gesture = null;
    this.#set(false);
    this.#watch(false);
    if (!this.#listening) return;
    this.#listening = false;
    try { Services.cpmm.sharedData.removeEventListener("change", this.#onShared); } catch {}
  }

  handleEvent() {
    this.#set(listed(KEY, this.browsingContext.browserId));
    this.#watch(listed(WATCH_KEY, this.browsingContext.browserId));
  }

  receiveMessage({ name, data }) {
    if (name === "set") this.#set(!!data?.on);
    if (name === "watch") this.#watch(!!data?.on);
    if (name === "apply") return this.#apply(data);
    if (name === "snapshot") return this.#state(true);
    if (name === "set" || name === "state") {
      const win = this.contentWindow;
      return { on: this.#on, watching: this.#watching, focused: win?.document?.activeElement?.localName ?? null };
    }
    return null;
  }

  #listen(on) {
    const win = this.contentWindow;
    if (on && !this.#targets.length && win) {
      // The frame's root, ahead of anything the page listens to; the window too,
      // for a frame without one.
      let root = null;
      try { root = this.docShell?.chromeEventHandler ?? null; } catch {}
      this.#targets = [root, win].filter(Boolean);
      for (const target of this.#targets) {
        for (const type of TYPES) target.addEventListener(type, this.#block, { capture: true });
        target.addEventListener("focusin", this.#unfocus, { capture: true });
        target.addEventListener("wheel", this.#moved, { capture: true, passive: true });
      }
    } else if (!on) {
      for (const target of this.#targets) {
        try {
          for (const type of TYPES) target.removeEventListener(type, this.#block, { capture: true });
          target.removeEventListener("focusin", this.#unfocus, { capture: true });
          target.removeEventListener("wheel", this.#moved, { capture: true });
        } catch {}
      }
      this.#targets = [];
    }
  }

  #endGesture() {
    this.#gesture = null;
    if (!this.#on) this.#listen(false);
  }

  #set(on) {
    if (on === this.#on) return;
    const win = this.contentWindow;
    if (on && !win) return;
    this.#on = on;
    if (on) {
      this.#listen(true);
      try {
        const active = win.document?.activeElement;
        if (active && active !== win.document.body && active !== win.document.documentElement) active.blur();
      } catch {}
      // A page that loads while it's view only takes the live view again.
      if (this.#top()) { try { this.sendAsyncMessage("ready", {}); } catch {} }
    } else if (!this.#gesture) {
      this.#listen(false);
    } else {
      // The click that took the page over is still going: its rest stays out, then the listeners go.
      lazy.setTimeout(() => { if (this.#gesture && Date.now() > this.#gesture.until) this.#endGesture(); }, GESTURE_MS + 50);
    }
  }

  #top() {
    try { return !this.browsingContext.parent; } catch { return false; }
  }

  // MARK: Followed: this Mac holds the page and another Mac views it

  #onChange = event => {
    const target = event.composedTarget ?? event.target;
    const field = target?.closest?.(FIELDS) ?? editableRoot(target);
    if (field) this.#dirty.add(field);
    this.#queue();
  };

  #onScroll = () => this.#queue();

  /** The pointer: across as a share of the page's width (the two windows may
   * differ), down in the page's own pixels. */
  #onPointer = event => {
    const win = this.contentWindow;
    if (!win || event.pointerType === "touch") return;
    this.#pointer = { x: event.clientX / Math.max(1, win.innerWidth), y: Math.round(event.clientY + win.scrollY), t: (this.#pointer?.t ?? 0) + (event.type === "pointerdown" ? 1 : 0) };
    this.#queue();
  };

  #onFocus = () => this.#queue();

  /** What the page says, to tell whether what you did changed it. */
  #says() {
    const body = this.contentWindow?.document?.body;
    return { text: String(body?.innerText ?? "").slice(0, TEXT_LIMIT), requests: this.#requests() };
  }

  #requests() {
    try { return this.contentWindow.performance.getEntriesByType("resource").filter(entry => ["fetch", "xmlhttprequest"].includes(entry.initiatorType)).length; } catch { return 0; }
  }

  #onAct = event => {
    if (event.type === "keydown" && event.key !== "Enter") return;
    if (this.#settleTimer) return;
    const before = this.#says();
    this.#settleTimer = lazy.setTimeout(() => {
      this.#settleTimer = null;
      if (!this.#watching || !pageChanged(before, this.#says())) return;
      this.#turn++;
      this.#queue();
    }, SETTLE_MS);
  };

  #watch(on) {
    on = on && this.#top();
    if (on === this.#watching) return;
    const win = this.contentWindow;
    if (on && !win) return;
    this.#watching = on;
    if (on) {
      win.addEventListener("scroll", this.#onScroll, { capture: true, passive: true });
      for (const type of ["input", "change"]) win.addEventListener(type, this.#onChange, { capture: true });
      for (const type of ["pointermove", "pointerdown"]) win.addEventListener(type, this.#onPointer, { capture: true, passive: true });
      for (const type of ["focusin", "focusout"]) win.addEventListener(type, this.#onFocus, { capture: true });
      for (const type of ["click", "keydown"]) win.addEventListener(type, this.#onAct, { capture: true, passive: true });
      this.#queue(true);
    } else {
      try {
        win?.removeEventListener("scroll", this.#onScroll, { capture: true });
        for (const type of ["input", "change"]) win?.removeEventListener(type, this.#onChange, { capture: true });
        for (const type of ["pointermove", "pointerdown"]) win?.removeEventListener(type, this.#onPointer, { capture: true });
        for (const type of ["focusin", "focusout"]) win?.removeEventListener(type, this.#onFocus, { capture: true });
        for (const type of ["click", "keydown"]) win?.removeEventListener(type, this.#onAct, { capture: true });
      } catch {}
      lazy.clearTimeout(this.#stateTimer);
      lazy.clearTimeout(this.#settleTimer);
      this.#stateTimer = this.#settleTimer = null;
      this.#pointer = null;
      this.#dirty.clear();
    }
  }

  /** Sends the view soon: at once after a quiet moment, else 50 ms after the last. */
  #queue() {
    if (this.#stateTimer) return;
    const wait = Math.max(0, this.#sentAt + STATE_EVERY_MS - Date.now());
    this.#stateTimer = lazy.setTimeout(() => {
      this.#stateTimer = null;
      if (!this.#watching) return;
      this.#sentAt = Date.now();
      try { this.sendAsyncMessage("state", this.#state()); } catch {}
    }, wait);
  }

  /** Every field the page knows, in order, with an id both Macs give it alike. */
  #fields() {
    const doc = this.contentWindow?.document;
    if (!doc) return [];
    const list = [...doc.querySelectorAll(`${FIELDS}, [contenteditable]`)].filter(node => FIELDS.includes(node.localName) || editableRoot(node) === node);
    const named = new Map();
    return list.map((node, index) => {
      let id = `i:${index}`;
      if (node.id && doc.getElementById(node.id) === node) id = `#${node.id}`;
      else if (node.getAttribute("name")) {
        const base = `n:${node.localName}:${node.getAttribute("name")}`;
        const n = named.get(base) ?? 0;
        named.set(base, n + 1);
        id = `${base}:${n}`;
      }
      return { node, id };
    });
  }

  /** Where the page is scrolled to and the fields that differ from how the
   * page made them (or that you changed), never the secret ones. */
  #state() {
    const win = this.contentWindow;
    if (!win) return null;
    const fields = [];
    const active = win.document?.activeElement;
    let focus = "";
    for (const { node, id } of this.#fields()) {
      if (!liveFieldAllowed(describe(node))) continue;
      if (node === active || node === editableRoot(active)) focus = id;
      const read = this.#read(node);
      if (read && (this.#dirty.has(node) || read.changed)) fields.push({ f: id, ...read.value });
    }
    return { scroll: { x: Math.round(win.scrollX), y: Math.round(win.scrollY) }, fields: viewFields(fields), focus, pointer: this.#pointer,
      // When the page here loaded, and how often what you did changed it since.
      turn: Math.round(win.performance.timeOrigin) + this.#turn };
  }

  #read(node) {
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

  // MARK: View only: following the Mac that holds the page

  #apply(state) {
    const win = this.contentWindow;
    if (!win || !state || !this.#top()) return false;
    const byId = new Map(this.#fields().map(({ node, id }) => [id, node]));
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
    // Straight there: nothing travels across the page (Reduce Motion or not).
    if (Math.abs(win.scrollX - x) > 1 || Math.abs(win.scrollY - y) > 1) win.scrollTo({ left: x, top: y, behavior: "instant" });
    // Where the browser draws the other Mac's pointer and field, in this window's view of the page.
    const out = { width: win.innerWidth, height: win.innerHeight };
    if (state.pointer) out.pointer = { x: state.pointer.x * win.innerWidth, y: state.pointer.y - win.scrollY };
    const field = state.focus && byId.get(state.focus);
    if (field && liveFieldAllowed(describe(field))) {
      const box = field.getBoundingClientRect();
      if (box.width && box.height) out.focus = { x: box.x, y: box.y, width: box.width, height: box.height };
    }
    return out;
  }
}
