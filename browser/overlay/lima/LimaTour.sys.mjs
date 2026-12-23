/* The Welcome Tour as coach marks on the real interface (ui/tour.sys.mjs
 * plans it). Each callout points at one control (or sits in the middle),
 * dims the rest of the window slightly, and has Back, Next and Skip; it
 * glides to the next control, or crossfades under Reduce Motion. "Try It"
 * opens or does the thing for real (Lima Search, a note, Rewind); when you
 * do a card's thing yourself (pin a tab, save a note), it ticks itself off
 * and moves on. "More to try" lists the rest, each opening Lima Search. The dots along the
 * bottom fill in as you go, and the last card says how much you tried.
 *
 * It runs after the walkthrough's Import, from Settings → About Lima → Help and
 * from Lima Search ("tutorial", "tour", "onboarding", "welcome", "help").
 * It never changes a setting: it only reads where the controls are. */

import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
import { CHAPTERS, calloutPosition, planTour, tourSummary } from "resource://lima/ui/tour.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaMini: "resource://lima/LimaMini.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
});

/** "Try It": each opens or does the card's thing for real. */
const ACTIONS = {
  openSearch: null, // Lima Search's own (the tour steps aside while it's open)
  newNote: win => runCommand(win, "note"),
  openRewind: win => lazy.LimaTabs.openOrFocus(win, "about:lima?view=rewind"),
  openMini: () => lazy.LimaMini.open(),
  openAutomations: win => lazy.LimaTabs.openOrFocus(win, "about:lima?view=automations"),
  openIntegrations: win => lazy.LimaTabs.openOrFocus(win, "about:lima?view=integrations"),
};

function runCommand(win, id) {
  const command = lazy.LimaCommands.get(id);
  return command?.run({ win, context: null, isPrivate: false, close() {}, openSearch() {} }, {});
}

/** Noticing you did a card's thing: (win, done) → stop. */
const DETECTORS = {
  search(win, done) {
    const scrim = win.document.getElementById("lima-search-scrim");
    if (!scrim) return () => {};
    const observer = new win.MutationObserver(() => { if (!scrim.hidden) done(); });
    observer.observe(scrim, { attributes: true, attributeFilter: ["hidden"] });
    return () => observer.disconnect();
  },
  pinOrFolder(win, done) {
    const container = win.gBrowser.tabContainer;
    const on = () => done();
    for (const type of ["TabPinned", "TabGrouped", "TabAddedToEssentials"]) container.addEventListener(type, on);
    return () => { for (const type of ["TabPinned", "TabGrouped", "TabAddedToEssentials"]) container.removeEventListener(type, on); };
  },
  cleanup(win, done) {
    const ran = (subject, topic, id) => { if (subject === win && ["cleanup", "clear-all", "review-cleanup"].includes(id)) done(); };
    Services.obs.addObserver(ran, "lima-command-ran");
    // The broom and Clear All in the Tabs header.
    const click = event => { if (event.target?.closest?.("[lima-tabs-bar] :is(button, toolbarbutton)")) win.setTimeout(done, 300); };
    win.document.addEventListener("click", click, true);
    return () => { Services.obs.removeObserver(ran, "lima-command-ran"); win.document.removeEventListener("click", click, true); };
  },
  note(win, done) {
    return lazy.LimaBridge.onEvent(message => { if (message?.event === "notes.changed") done(); });
  },
  glance(win, done) {
    const container = win.gBrowser.tabContainer;
    const opened = event => win.setTimeout(() => { if (event.target?.hasAttribute?.("zen-glance-tab")) done(); }, 100);
    container.addEventListener("TabOpen", opened);
    return () => container.removeEventListener("TabOpen", opened);
  },
  mini(win, done) {
    const started = subject => { if (subject?.limaMini) done(); };
    Services.obs.addObserver(started, "browser-delayed-startup-finished");
    return () => Services.obs.removeObserver(started, "browser-delayed-startup-finished");
  },
  censor(win, done) {
    return lazy.LimaCensor.subscribe(on => { if (on) done(); });
  },
  teach(win, done) {
    const started = () => done();
    Services.obs.addObserver(started, "lima-teach-started");
    return () => Services.obs.removeObserver(started, "lima-teach-started");
  },
};

const HTML = "http://www.w3.org/1999/xhtml";
const GLIDE_MS = 220;
const PAD = 6;

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child) node.append(child);
  return node;
}

/** The visible box of the first matching element, or null when it's hidden
 * (no size, or outside the window). "selector | inner" needs something
 * matching `inner` inside: an Essentials row with no Essentials yet isn't
 * worth pointing at. */
function visibleRect(win, selectors) {
  for (const entry of selectors) {
    const [selector, inner] = entry.split(" | ");
    for (const node of win.document.querySelectorAll(selector)) {
      if (node.closest("[hidden], [collapsed='true']")) continue;
      if (inner && !node.querySelector(inner)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) continue;
      if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= win.innerWidth || rect.top >= win.innerHeight) continue;
      const style = win.getComputedStyle(node);
      if (style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      return rect;
    }
  }
  return null;
}

/** Where each control lives in Zen's and Lima's chrome. */
export const ANCHORS = {
  search: ["#urlbar", "#zen-sidebar-top-buttons"],
  essentials: [".zen-essentials-container | .tabbrowser-tab:not([zen-empty-tab])"],
  pinned: [".zen-workspace-pinned-tabs-section | .tabbrowser-tab:not([zen-empty-tab]), zen-folder"],
  tabs: [".zen-workspace-normal-tabs-section", "#tabbrowser-arrowscrollbox"],
  "tabs-header": ["[lima-tabs-bar]"],
  notes: ["#lima-notes-shortcut"],
  history: ["#lima-dock [aria-label='History']"],
  music: ["#lima-music:not([hidden])"],
  site: ["#zen-site-data-icon-button", "#identity-box"],
};

class Tour {
  constructor(win, { onEnd } = {}) {
    this.win = win;
    this.doc = win.document;
    this.onEnd = onEnd;
    this.index = 0;
    this.reduce = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.plan = this.measure();
    /** The cards you did (by trying, or by yourself). */
    this.done = new Set();
    this.stopDetect = null;
  }

  /** Which controls are on screen now. */
  rects() {
    return Object.fromEntries(Object.entries(ANCHORS).map(([name, selectors]) => [name, visibleRect(this.win, selectors)]));
  }

  measure() {
    const rects = this.rects();
    return planTour(Object.fromEntries(Object.entries(rects).map(([name, rect]) => [name, !!rect])));
  }

  build() {
    const doc = this.doc;
    this.spot = el(doc, "div", { class: "lima-tour-spot", "aria-hidden": "true" });
    this.count = el(doc, "span", { class: "lima-tour-count" });
    this.check = el(doc, "span", { class: "lima-tour-check", "aria-live": "polite" });
    this.dots = el(doc, "ol", { class: "lima-tour-dots", "aria-hidden": "true" });
    this.try = el(doc, "button", { type: "button", class: "lima-tour-try", onclick: () => this.tryIt() });
    this.title = el(doc, "h2", { class: "lima-tour-title", id: "lima-tour-title" });
    this.lines = el(doc, "ul", { class: "lima-tour-lines" });
    this.more = el(doc, "div", { class: "lima-tour-more", role: "group", "aria-label": "More to try", hidden: true });
    this.back = el(doc, "button", { type: "button", class: "lima-tour-back", onclick: () => this.go(this.index - 1) }, "Back");
    this.next = el(doc, "button", { type: "button", class: "lima-tour-next", onclick: () => this.advance() }, "Next");
    this.skip = el(doc, "button", { type: "button", class: "lima-tour-skip", onclick: () => this.end() }, "Skip");
    this.card = el(doc, "div", { class: "lima-tour-card", role: "dialog", "aria-modal": "false", "aria-labelledby": "lima-tour-title" },
      el(doc, "div", { class: "lima-tour-head" }, this.count, this.check, this.skip), this.title, this.lines, this.more,
      el(doc, "div", { class: "lima-tour-actions" }, this.dots, this.back, this.try, this.next));
    this.root = el(doc, "div", { id: "lima-tour", "data-reduce": this.reduce ? "" : null }, this.spot, this.card);
    this.root.setAttribute("lima-theme", lazy.LimaAppearance.theme());
    this.root.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); this.end(); }
      else if (event.key === "ArrowRight") { event.preventDefault(); this.advance(); }
      else if (event.key === "ArrowLeft" && this.index > 0) { event.preventDefault(); this.go(this.index - 1); }
    });
    // A click on the dimmed window is a click on the window: the tour moves
    // out of the way rather than catching it.
    doc.documentElement.append(this.root);
    this.onResize = () => this.place(false);
    this.win.addEventListener("resize", this.onResize);
  }

  start() {
    if (!this.plan.length) return false;
    this.previousFocus = this.doc.activeElement;
    this.build();
    this.go(0, false);
    return true;
  }

  get step() { return this.plan[this.index]; }

  advance() {
    if (this.index >= this.plan.length - 1) return this.end();
    return this.go(this.index + 1);
  }

  /** You did this card's thing: a tick, then the next card. */
  completed(id) {
    if (this.done.has(id)) return;
    this.done.add(id);
    if (this.step?.id !== id || !this.root) return;
    this.paintDone();
    // Not while Lima Search covers the window: it carries on when it closes.
    if (this.root.hidden) return;
    this.win.clearTimeout(this.moveOn);
    this.moveOn = this.win.setTimeout(() => { if (this.root && this.step?.id === id) this.advance(); }, 1100);
  }

  paintDone() {
    const step = this.step;
    const did = !!step && this.done.has(step.id);
    this.card.toggleAttribute("data-done", did);
    this.check.textContent = did ? "Done" : "";
    for (const [position, dot] of [...this.dots.children].entries()) {
      const item = this.plan[position];
      dot.toggleAttribute("data-done", !!item && this.done.has(item.id));
      dot.toggleAttribute("data-current", position === this.index);
    }
  }

  /** "Try It": the card's thing, for real. Lima Search's opens it so you can
   * type one thing; the tour steps aside and carries on when it closes. */
  tryIt() {
    const step = this.step;
    if (!step?.action) return undefined;
    if (step.action !== "openSearch") {
      try { ACTIONS[step.action]?.(this.win); } catch (error) { Cu.reportError(error); }
      this.completed(step.id);
      return undefined;
    }
    this.tried = true;
    this.completed(step.id);
    return this.searchFor("", { next: true });
  }

  /** Lima Search over the tour, with `text` typed; the tour steps aside and
   * carries on when it closes, to the next card (`next`) or this one. */
  searchFor(text, { next = false } = {}) {
    this.root.hidden = true;
    lazy.LimaSearchPanel.open(this.win, text);
    const scrim = this.doc.getElementById("lima-search-scrim");
    const after = () => this.go(this.index + (next ? 1 : 0));
    if (!scrim) { this.root.hidden = false; return after(); }
    this.watch?.disconnect();
    this.watch = new this.win.MutationObserver(() => {
      if (!scrim.hidden) return;
      this.watch.disconnect();
      this.watch = null;
      if (!this.root?.isConnected) return;
      this.root.hidden = false;
      after();
    });
    this.watch.observe(scrim, { attributes: true, attributeFilter: ["hidden"] });
    return undefined;
  }

  go(index, glide = true) {
    if (!this.root) return;
    // The window may have changed (a tab opened, the sidebar moved).
    const target = this.plan[Math.max(0, Math.min(this.plan.length - 1, index))];
    this.plan = this.measure();
    const found = this.plan.findIndex(step => step.id === target.id);
    this.index = found >= 0 ? found : Math.min(index, this.plan.length - 1);
    const step = this.step;
    if (!step) return this.end();
    const doc = this.doc;
    this.count.textContent = `${step.chapter ? `${CHAPTERS[step.chapter]} · ` : ""}${this.index + 1} of ${this.plan.length}`;
    this.title.textContent = step.title;
    const last = this.index === this.plan.length - 1;
    const lines = last ? [tourSummary(this.done, this.plan), ...step.lines] : step.lines;
    this.lines.replaceChildren(...lines.map(line => el(doc, "li", { text: line })));
    // More to try: each opens Lima Search with its name typed.
    this.more.hidden = !step.more?.length;
    this.more.replaceChildren(...(step.more ?? []).map(item => el(doc, "button", { type: "button", class: "lima-tour-more-item",
      "data-query": item.query, onclick: () => this.searchFor(item.query) }, item.label)));
    this.back.hidden = this.index === 0;
    this.next.textContent = last ? "Done" : "Next";
    this.try.textContent = step.tryIt ?? "";
    this.try.hidden = !step.tryIt;
    this.skip.hidden = last;
    if (this.dots.childElementCount !== this.plan.length) {
      this.dots.replaceChildren(...this.plan.map(() => el(doc, "li")));
    }
    // Watch for this card's thing while it shows.
    this.stopDetect?.();
    this.stopDetect = null;
    this.win.clearTimeout(this.moveOn);
    if (step.detect && DETECTORS[step.detect]) {
      const id = step.id;
      try { this.stopDetect = DETECTORS[step.detect](this.win, () => this.completed(id)); } catch (error) { Cu.reportError(error); }
    }
    this.paintDone();
    this.root.dataset.step = step.id;
    this.place(glide);
    (step.tryIt && !this.done.has(step.id) ? this.try : this.next).focus({ preventScroll: true });
    return undefined;
  }

  /** Moves the spotlight and the callout to the step's control. */
  place(glide = true) {
    const step = this.step;
    if (!step || !this.root || this.root.hidden) return;
    // A card centres only when what it points at is hidden.
    const rect = step.anchor ? visibleRect(this.win, ANCHORS[step.anchor]) : null;
    const size = { width: this.win.innerWidth, height: this.win.innerHeight };
    const card = this.card.getBoundingClientRect();
    const spot = rect ? { x: rect.left - PAD, y: rect.top - PAD, width: rect.width + 2 * PAD, height: rect.height + 2 * PAD } : null;
    const at = calloutPosition(spot ? { left: spot.x, top: spot.y, right: spot.x + spot.width, bottom: spot.y + spot.height, width: spot.width, height: spot.height } : null,
      { width: card.width || 300, height: card.height || 160 }, size);
    this.card.dataset.side = at.side;
    // Where the spotlight and callout land (the glide may still be on its way).
    this.landing = { spot: spot && { left: Math.round(spot.x), top: Math.round(spot.y), right: Math.round(spot.x + spot.width), bottom: Math.round(spot.y + spot.height) },
      card: { left: Math.round(at.x), top: Math.round(at.y) } };
    this.root.toggleAttribute("data-center", !spot);
    const apply = () => {
      if (spot) Object.assign(this.spot.style, { transform: `translate(${spot.x}px, ${spot.y}px)`, width: `${spot.width}px`, height: `${spot.height}px` });
      this.card.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
    };
    if (!glide || this.reduce || !this.placed) {
      // Nothing travels under Reduce Motion: the callout crossfades in place.
      this.root.removeAttribute("data-glide");
      apply();
      if (this.placed) this.card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "linear" });
    } else {
      this.root.setAttribute("data-glide", "");
      this.root.style.setProperty("--lima-tour-glide", `${GLIDE_MS}ms`);
      this.root.style.setProperty("--lima-tour-ease", SETTLE);
      apply();
    }
    this.placed = true;
  }

  end() {
    if (!this.root) return;
    this.watch?.disconnect();
    this.stopDetect?.();
    this.stopDetect = null;
    this.win.clearTimeout(this.moveOn);
    this.win.removeEventListener("resize", this.onResize);
    const root = this.root;
    this.root = null;
    if (this.reduce) root.remove();
    else {
      // It fades out; it's gone by the time the fade would end, even if animations are held back.
      root.id = "lima-tour-leaving";
      root.style.pointerEvents = "none";
      root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: "ease-out", fill: "forwards" });
      this.win.setTimeout(() => root.remove(), 150);
    }
    try { if (this.previousFocus?.isConnected) this.previousFocus.focus(); else this.win.gBrowser.selectedBrowser.focus(); } catch {}
    this.onEnd?.();
  }
}

const tours = new WeakMap();

export const LimaTour = {
  /** Starts the tour in `win`, or brings it back to its first step if it's
   * already showing. Returns false when nothing it points at is on screen. */
  start(win) {
    if (!win || win.closed) return false;
    tours.get(win)?.end();
    const tour = new Tour(win, { onEnd: () => { if (tours.get(win) === tour) tours.delete(win); } });
    if (!tour.start()) return false;
    tours.set(win, tour);
    return true;
  },

  /** For tests: the tour showing in `win`, if any. */
  current(win) {
    const tour = tours.get(win);
    return tour?.root ? { step: tour.step?.id ?? null, index: tour.index, steps: tour.plan.map(step => step.id), anchor: tour.step?.anchor ?? null,
      landing: tour.landing ?? null, done: [...tour.done], hidden: !!tour.root.hidden } : null;
  },

  next(win) { tours.get(win)?.advance(); },
  tryIt(win) { tours.get(win)?.tryIt(); },
  back(win) { const tour = tours.get(win); tour?.go(tour.index - 1); },
  end(win) { tours.get(win)?.end(); },
};
