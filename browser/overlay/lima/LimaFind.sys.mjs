/* Find (⌘F): Lima's find pill, in place of Firefox's find bar.
 *
 * A small pill floats at the top right of the page with a live count
 * ("3 of 41"). Typing refines; Return and ⌘G go to the next match, ⇧Return
 * and ⇧⌘G to the previous; Esc closes it and leaves you where you are, with
 * the match selected. Every match is softly highlighted and the current one
 * strongly, the scrollbar is marked where matches are (the current mark in
 * lime), and the page scrolls smoothly between them (at once under Reduce
 * Motion).
 *
 *   Aa   match case          W    whole words
 *   .*   regular expression  é    match accents (off: "resume" finds "résumé")
 *
 * The switches are remembered per site (`lima.find.sites`, at most 300
 * sites, never from a private window, forgotten with your history).
 *
 * The list button shows every match with the words around it; click one to
 * go there, or Save Matches to Notebook (their sentences, each linking back).
 * ⌥⌘F (or the pill's scope button) searches every open tab instead.
 *
 * The same pill works in PDFs (pdf.js's own find), Lima's document viewers,
 * notes (which also replace, ⌥⌘F in a note), Glance and Mini Lima: it sits
 * on the <browser> it searches, so a layout around it is left alone.
 * Firefox's find bar opens only when the pill can't reach a page (no
 * frame answers).
 *
 * Each frame answers through LimaFindChild; this module keeps no page text. */
import { countLabel, DEFAULT_OPTIONS, findMatches, MATCH_LIMIT, matchesMarkdown, normalizeOptions, OPTION_NAMES, optionsForSite, rememberSite, siteKey, snippet }
  from "resource://lima/ui/find-match.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SetClipboardSearchString: "resource://gre/modules/Finder.sys.mjs",
  saveToNotebook: "resource://lima/LimaCommands.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const ACTOR = "LimaFind";
export const SITES_PREF = "lima.find.sites";
const SHEET = "resource://lima/find.css";
const TABS_PER_SEARCH = 200;
const SNIPPETS_PER_TAB = 6;

const sessions = new WeakMap();
/** Text for tabs that aren't loaded: set by Lima's reading memory when it's
 * on (`LimaFind.setUnloadedSource`); otherwise unloaded tabs are skipped and
 * the list says how many. */
let unloadedSource = null;

/** Without a source set, an unloaded tab is searched in the text Remember
 * what you read kept for it (LimaReadIndex), when that's on; else skipped. */
async function rememberedText(tab, query, options) {
  if (!Services.prefs.getBoolPref("lima.recall.read", false)) return null;
  const { LimaReadIndex } = ChromeUtils.importESModule("resource://lima/LimaReadIndex.sys.mjs");
  const page = await LimaReadIndex.textFor(tab);
  if (!page?.text) return null;
  const matches = findMatches(page.text, query, options);
  if (!matches.length) return null;
  return { count: matches.length, snippets: matches.slice(0, SNIPPETS_PER_TAB).map(({ start, end }, index) => ({ index, ...snippet(page.text, start, end) })) };
}

const OPTION_BUTTONS = [
  { name: "caseSensitive", label: "Aa", title: "Match Case" },
  { name: "wholeWord", label: "W", title: "Whole Words" },
  { name: "regex", label: ".*", title: "Regular Expression" },
  // Shown as "match accents", so all four are off by default.
  { name: "ignoreAccents", label: "é", title: "Match Accents", inverted: true },
];

function readSites() {
  try { return JSON.parse(Services.prefs.getStringPref(SITES_PREF, "{}")) ?? {}; } catch { return {}; }
}

const reducedMotion = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A query to one frame's LimaFindChild, or null if it can't answer in time. */
async function ask(context, name, data, ms = 4000) {
  let timer;
  try {
    const actor = context?.currentWindowGlobal?.getActor(ACTOR);
    if (!actor) return null;
    return await Promise.race([actor.sendQuery(name, data),
      new Promise(resolve => { timer = lazy.setTimeout(() => resolve(null), ms); })]);
  } catch {
    return null;
  } finally {
    lazy.clearTimeout(timer);
  }
}

/** The frames of a <browser> that have a document, top first. */
function framesOf(browser) {
  try {
    return (browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? []).filter(context => context.currentWindowGlobal);
  } catch { return []; }
}

function el(doc, tag, attributes = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === null || value === undefined) continue;
    if (name === "class") node.className = value;
    else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? "" : String(value));
  }
  node.append(...children.filter(child => child !== null && child !== undefined));
  return node;
}

const iconNode = (doc, name) => el(doc, "span", { class: "lima-find-glyph", style: `--lima-find-icon: url("resource://lima-ui/icons/${name}.svg")`, "aria-hidden": "true" });

/** The words around a match, with the match marked. */
function snippetNode(doc, { before = "", match = "", after = "" }) {
  return el(doc, "span", { class: "lima-find-snippet" }, before, el(doc, "mark", {}, match), after);
}

/** One <browser>'s find: its pill, its marks and what it last found. */
class FindSession {
  constructor(win, browser) {
    this.win = win;
    this.browser = browser;
    this.doc = win.document;
    this.query = "";
    this.options = normalizeOptions();
    this.frames = [];
    this.total = 0;
    this.index = -1;
    this.generation = 0;
    this.mode = "page";
    this.isOpen = false;
    this.listOpen = false;
    this.canReplace = false;
    this.canRegex = true;
    this.error = null;
    this.tabGroups = [];
    this.skipped = 0;
    this.build();
  }

  get private() {
    return lazy.PrivateBrowsingUtils.isWindowPrivate(this.win);
  }

  // MARK: The pill

  build() {
    const doc = this.doc;
    this.input = el(doc, "input", { class: "lima-find-input", type: "text", placeholder: "Find on Page", "aria-label": "Find on page",
      spellcheck: "false", autocomplete: "off" });
    this.count = el(doc, "span", { class: "lima-find-count", role: "status", "aria-live": "polite" });
    this.scope = el(doc, "button", { class: "lima-find-scope", type: "button", title: "Find in All Tabs (⌥⌘F)", "aria-pressed": "false",
      onclick: () => this.setMode(this.mode === "tabs" ? "page" : "tabs") }, iconNode(doc, "tab"));
    this.toggles = OPTION_BUTTONS.map(({ name, label, title, inverted }) => el(doc, "button", {
      class: "lima-find-toggle", type: "button", title, "aria-label": title, "aria-pressed": "false", "data-option": name,
      onclick: () => {
        const on = !this.options[name];
        this.setOptions({ ...this.options, [name]: on });
      },
      "data-inverted": inverted ? "true" : null,
    }, label));
    const navButton = (title, label, flip, run) => el(doc, "button", { class: "lima-find-nav", type: "button", title, "aria-label": label,
      "data-flip": flip ? "true" : null, onclick: run }, iconNode(doc, "chevron"));
    this.previous = navButton("Previous (⇧⌘G)", "Previous match", true, () => this.step(true));
    this.next = navButton("Next (⌘G)", "Next match", false, () => this.step(false));
    this.listButton = el(doc, "button", { class: "lima-find-nav lima-find-list-button", type: "button", title: "Show All Matches",
      "aria-label": "Show all matches", "aria-pressed": "false", onclick: () => this.toggleList() }, iconNode(doc, "list"));
    this.replaceButton = el(doc, "button", { class: "lima-find-nav lima-find-replace-button", type: "button", title: "Replace (⌥⌘F)",
      "aria-label": "Replace", "aria-pressed": "false", hidden: true, onclick: () => this.showReplace(this.replaceRow.hidden) }, iconNode(doc, "redo"));
    this.closeButton = el(doc, "button", { class: "lima-find-nav", type: "button", title: "Close (Esc)", "aria-label": "Close find",
      onclick: () => this.close() }, iconNode(doc, "close"));
    this.replaceInput = el(doc, "input", { class: "lima-find-input", type: "text", placeholder: "Replace With", "aria-label": "Replace with",
      spellcheck: "false", autocomplete: "off" });
    this.replaceRow = el(doc, "div", { class: "lima-find-row lima-find-replace", hidden: true },
      this.replaceInput,
      el(doc, "button", { class: "lima-find-action", type: "button", onclick: () => this.replace(false) }, "Replace"),
      el(doc, "button", { class: "lima-find-action", type: "button", title: "Replace every match, as one change (⌘Z undoes it)",
        onclick: () => this.replace(true) }, "All"));
    this.list = el(doc, "div", { class: "lima-find-list", role: "listbox", "aria-label": "Matches" });
    this.note = el(doc, "span", { class: "lima-find-note" });
    this.saveButton = el(doc, "button", { class: "lima-find-action", type: "button", onclick: () => this.saveMatches() }, "Save Matches to Notebook");
    this.results = el(doc, "div", { class: "lima-find-results", hidden: true }, this.list,
      el(doc, "div", { class: "lima-find-foot" }, this.note, this.saveButton));
    this.pill = el(doc, "div", { class: "lima-find", role: "search", hidden: true, "data-mode": "page" },
      el(doc, "div", { class: "lima-find-row" },
        this.scope, iconNode(doc, "search"), this.input, this.count,
        el(doc, "span", { class: "lima-find-toggles" }, ...this.toggles),
        this.previous, this.next, this.listButton, this.replaceButton, this.closeButton),
      this.replaceRow, this.results);
    this.ticks = el(doc, "div", { class: "lima-find-ticks", hidden: true, "aria-hidden": "true" });

    let typing = 0;
    this.input.addEventListener("input", () => {
      lazy.clearTimeout(typing);
      typing = lazy.setTimeout(() => this.search({ fromTyping: true }), this.mode === "tabs" ? 220 : 60);
    });
    this.input.addEventListener("keydown", event => this.onKey(event));
    this.replaceInput.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); this.replace(event.metaKey); }
      else if (event.key === "Escape") { event.preventDefault(); this.close(); }
    });
    this.pill.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); this.close(); }
    });
  }

  /** On the <browser>'s own stack, so it moves with Glance, split view and
   * Mini Lima's card and never changes their layout. */
  attach() {
    const stack = this.browser.parentNode;
    if (!stack) return false;
    if (this.pill.parentNode !== stack) stack.append(this.ticks, this.pill);
    return true;
  }

  onKey(event) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (this.mode === "tabs") this.openTabResult(this.tabCursor ?? 0);
      else this.step(event.shiftKey);
    } else if (event.key === "Escape") {
      event.preventDefault();
      this.close();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && (this.mode === "tabs" || this.listOpen)) {
      event.preventDefault();
      if (this.mode === "tabs") this.moveTabCursor(event.key === "ArrowDown" ? 1 : -1);
      else this.step(event.key === "ArrowUp");
    }
  }

  // MARK: Opening and closing

  async open({ query = null, allTabs = false, replace = false, select = true, index = null } = {}) {
    if (!this.attach()) return false;
    const wasOpen = this.isOpen;
    this.isOpen = true;
    if (!wasOpen) {
      this.options = this.rememberedOptions();
      this.renderToggles();
    }
    const modeChanged = allTabs !== (this.mode === "tabs");
    if (modeChanged) this.setMode(allTabs ? "tabs" : "page", { search: false });
    const text = query ?? (wasOpen ? this.input.value : (this.win.limaFindLast ?? ""));
    const changed = text !== this.input.value || !wasOpen || modeChanged;
    this.input.value = text;
    this.pill.hidden = false;
    if (!wasOpen && !reducedMotion(this.win)) {
      this.pill.animate([{ opacity: 0, transform: "translateY(-6px) scale(.97)" }, { opacity: 1, transform: "none" }],
        { duration: 140, easing: "cubic-bezier(.2, .8, .25, 1)" });
    }
    if (select) {
      this.input.focus();
      this.input.select();
    }
    if (replace) this.showReplace(true);
    if (changed || index !== null) {
      const found = await this.search({ index });
      if (found === "fallback") return false;
    }
    return true;
  }

  /** Esc: highlights and marks go; the current match stays selected. */
  close({ keep = true, focus = true } = {}) {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.generation++;
    if (this.query) this.win.limaFindLast = this.query;
    const hadFocus = this.pill.contains(this.doc.activeElement);
    const owner = this.ownerOf(this.index);
    for (const frame of this.frames) ask(frame.context, "Find:Clear", { keep: keep && frame === owner?.frame });
    this.frames = [];
    this.total = 0;
    this.index = -1;
    this.ticks.hidden = true;
    this.ticks.replaceChildren();
    this.showList(false);
    this.replaceRow.hidden = true;
    this.replaceButton.setAttribute("aria-pressed", "false");
    if (reducedMotion(this.win)) this.pill.hidden = true;
    else {
      const animation = this.pill.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(-4px) scale(.98)" }],
        { duration: 120, easing: "cubic-bezier(.5, 0, .75, .2)" });
      animation.finished.then(() => { if (!this.isOpen) this.pill.hidden = true; }, () => {});
    }
    if (this.mode === "tabs") this.setMode("page", { search: false });
    if (focus && hadFocus) this.browser.focus();
  }

  setMode(mode, { search = true } = {}) {
    this.mode = mode;
    this.pill.dataset.mode = mode;
    this.scope.setAttribute("aria-pressed", String(mode === "tabs"));
    this.input.placeholder = mode === "tabs" ? "Find in All Tabs" : "Find on Page";
    this.input.setAttribute("aria-label", mode === "tabs" ? "Find in all tabs" : "Find on page");
    if (mode === "tabs") {
      // The page's own highlights go while you look across tabs.
      for (const frame of this.frames) ask(frame.context, "Find:Clear", {});
      this.frames = [];
      this.ticks.hidden = true;
      this.showList(true);
    } else {
      this.tabGroups = [];
      this.showList(false);
    }
    this.render();
    if (search && this.isOpen) this.search();
    this.input.focus();
  }

  // MARK: Switches, per site

  get site() {
    return siteKey(this.browser.currentURI?.spec ?? "");
  }

  rememberedOptions() {
    return this.private ? normalizeOptions(this.options) : optionsForSite(readSites(), this.site);
  }

  setOptions(options) {
    this.options = normalizeOptions(options);
    if (!this.private && this.site) {
      Services.prefs.setStringPref(SITES_PREF, JSON.stringify(rememberSite(readSites(), this.site, this.options)));
    }
    this.renderToggles();
    if (this.isOpen && this.input.value) this.search({ keepIndex: true });
  }

  renderToggles() {
    for (const button of this.toggles) {
      const { name, inverted } = OPTION_BUTTONS.find(option => option.name === button.dataset.option);
      const on = inverted ? !this.options[name] : !!this.options[name];
      button.setAttribute("aria-pressed", String(on));
      button.disabled = name === "regex" && !this.canRegex;
      button.title = button.disabled ? "Regular expressions don't work in PDFs" : OPTION_BUTTONS.find(option => option.name === name).title;
    }
  }

  // MARK: Searching this page

  async search({ index = null, keepIndex = false, fromTyping = false } = {}) {
    if (this.mode === "tabs") return this.searchTabs();
    const generation = ++this.generation;
    const query = this.input.value;
    this.query = query;
    if (query) {
      this.win.limaFindLast = query;
      try { lazy.SetClipboardSearchString(query); } catch {}
    }
    const previous = this.frames;
    if (!query) {
      for (const frame of previous) ask(frame.context, "Find:Clear", {});
      this.frames = [];
      this.total = 0;
      this.index = -1;
      this.error = null;
      this.render();
      return null;
    }
    const contexts = framesOf(this.browser);
    const options = this.options;
    const answers = await Promise.all(contexts.map(context => ask(context, "Find:Search", { query, options, start: 0 })));
    if (generation !== this.generation || !this.isOpen) return null;
    // Nothing answered the first search: a page the pill can't reach, so
    // Firefox's find bar. Later (a page between loads) it's no matches.
    if (!answers.some(Boolean) && !this.reached && !fromTyping) return this.fallback();
    if (answers.some(Boolean)) this.reached = true;
    // Frames that no longer exist (or didn't answer) leave the list.
    for (const frame of previous) if (!contexts.includes(frame.context)) ask(frame.context, "Find:Clear", {});
    let offset = 0;
    this.frames = [];
    contexts.forEach((context, i) => {
      const answer = answers[i];
      if (!answer || answer.error === undefined && answer.count === undefined) return;
      this.frames.push({ context, kind: answer.kind, count: answer.count ?? 0, offset, firstVisible: answer.firstVisible ?? 0,
        index: answer.index ?? -1, ticks: answer.ticks ?? null, top: i === 0 });
      offset += answer.count ?? 0;
    });
    this.total = offset;
    this.error = answers.find(answer => answer?.error)?.error ?? null;
    this.canReplace = this.frames.some(frame => frame.kind === "note");
    this.canRegex = !this.frames.some(frame => frame.kind === "pdf");
    this.replaceButton.hidden = !this.canReplace;
    this.renderToggles();
    let target = 0;
    if (index !== null) target = index;
    else if (keepIndex && this.index >= 0) target = Math.min(this.index, this.total - 1);
    else {
      const pdf = this.frames.find(frame => frame.kind === "pdf" && frame.count);
      const first = this.frames.find(frame => frame.count && frame.top) ?? this.frames.find(frame => frame.count);
      target = pdf ? pdf.offset + Math.max(0, pdf.index) : first ? first.offset + first.firstVisible : 0;
    }
    this.index = this.total ? Math.max(0, Math.min(target, this.total - 1)) : -1;
    await this.select(this.index, { reveal: true });
    if (this.listOpen) this.fillList();
    return this.total;
  }

  /** Which frame (and which of its matches) global match `index` is. */
  ownerOf(index) {
    for (const frame of this.frames) {
      if (index >= frame.offset && index < frame.offset + frame.count) return { frame, local: index - frame.offset };
    }
    return null;
  }

  async select(index, { reveal = true } = {}) {
    const owner = this.ownerOf(index);
    this.index = owner ? index : -1;
    const generation = this.generation;
    // Only one frame shows a current match.
    const others = this.frames.filter(frame => frame !== owner?.frame && frame.count && frame.kind !== "pdf");
    for (const frame of others) ask(frame.context, "Find:Select", { index: -1, reveal: false });
    this.render();
    if (!owner) return;
    const answer = await ask(owner.frame.context, "Find:Select", { index: owner.local, reveal });
    if (generation !== this.generation) return;
    if (owner.frame.kind === "pdf" && typeof answer?.index === "number" && answer.index >= 0) this.index = owner.frame.offset + answer.index;
    this.renderTicks();
    this.renderListCursor();
  }

  /** Return, ⌘G (next) and ⇧Return, ⇧⌘G (previous); round at the ends. */
  async step(backwards) {
    if (this.mode === "tabs") return this.moveTabCursor(backwards ? -1 : 1);
    if (!this.isOpen) return this.open({ select: false });
    if (this.query !== this.input.value || (!this.frames.length && this.input.value)) return this.search();
    if (!this.total) return null;
    const owner = this.ownerOf(this.index);
    // pdf.js moves through a PDF itself (it knows the order of its pages).
    if (owner?.frame.kind === "pdf" && this.frames.filter(frame => frame.count).length === 1) {
      const answer = await ask(owner.frame.context, "Find:Step", { backwards });
      if (typeof answer?.index === "number") {
        owner.frame.count = answer.count ?? owner.frame.count;
        this.total = this.frames.reduce((sum, frame) => sum + frame.count, 0);
        this.index = owner.frame.offset + answer.index;
        this.render();
        this.renderTicks();
        this.renderListCursor();
      }
      return this.index;
    }
    const next = (this.index + (backwards ? -1 : 1) + this.total) % this.total;
    if ((backwards && next > this.index) || (!backwards && next < this.index)) this.flash();
    await this.select(next);
    return this.index;
  }

  /** Going round from the last match to the first (or back): a short pulse on the count. */
  flash() {
    if (reducedMotion(this.win)) return;
    this.count.animate([{ color: "var(--lima-signal-ink)" }, { color: "inherit" }], { duration: 600, easing: "ease-out" });
  }

  /** A frame's matches changed while the pill was open (a page that loads
   * more, a note you're typing in, a PDF still being read). */
  frameUpdated(context, data) {
    if (!this.isOpen || this.mode !== "page") return;
    const frame = this.frames.find(entry => entry.context === context);
    if (!frame) return;
    const ownerBefore = this.ownerOf(this.index);
    frame.count = data.count ?? frame.count;
    if (data.ticks) frame.ticks = data.ticks;
    let offset = 0;
    for (const entry of this.frames) { entry.offset = offset; offset += entry.count; }
    this.total = offset;
    if (ownerBefore?.frame === frame && typeof data.index === "number" && data.index >= 0) this.index = frame.offset + data.index;
    else if (this.index >= this.total) this.index = this.total - 1;
    if (!this.total) this.index = -1;
    this.render();
    this.renderTicks();
    if (this.listOpen) this.fillList();
  }

  fallback() {
    this.close({ keep: false, focus: false });
    LimaFind.fallbacks++;
    this.win.limaFindOriginal?.("onFindCommand");
    return "fallback";
  }

  // MARK: Showing it

  render() {
    const tabs = this.mode === "tabs";
    if (this.error && !tabs) {
      this.count.textContent = "Invalid";
      this.count.title = this.error;
    } else if (tabs) {
      const matches = this.tabGroups.reduce((sum, group) => sum + group.count, 0);
      this.count.textContent = !this.input.value ? "" : !matches ? "No matches"
        : `${matches >= MATCH_LIMIT ? `${MATCH_LIMIT}+` : matches} in ${this.tabGroups.length} ${this.tabGroups.length === 1 ? "tab" : "tabs"}`;
      this.count.title = "";
    } else {
      this.count.textContent = countLabel(this.index, this.total, { query: !!this.input.value });
      this.count.title = "";
    }
    this.pill.toggleAttribute("data-none", !!this.input.value && !(tabs ? this.tabGroups.length : this.total));
    const none = tabs ? !this.tabGroups.length : !this.total;
    this.previous.disabled = none;
    this.next.disabled = none;
    this.listButton.hidden = tabs;
    this.listButton.disabled = !this.total;
  }

  /** Marks beside the scrollbar for each match; the current one in lime. */
  renderTicks() {
    const frame = this.tickFrame();
    if (!frame || this.mode !== "page") {
      this.ticks.hidden = true;
      return;
    }
    const height = this.browser.getBoundingClientRect().height || 600;
    const buckets = new Map();
    for (const fraction of frame.ticks.fractions) buckets.set(Math.round(fraction * height / 3), fraction);
    const owner = this.ownerOf(this.index);
    const current = owner?.frame === frame ? frame.ticks.fractions[owner.local] : null;
    const nodes = [...buckets.values()].map(fraction => el(this.doc, "i", { style: `top: ${(fraction * 100).toFixed(2)}%` }));
    if (current !== null && current !== undefined) nodes.push(el(this.doc, "i", { class: "current", style: `top: ${(current * 100).toFixed(2)}%` }));
    this.ticks.replaceChildren(...nodes);
    this.ticks.hidden = !nodes.length;
  }

  /** The frame whose scrolling the marks show: the page, or a frame that
   * holds the document (Lima's viewer, a PDF under its bar). */
  tickFrame() {
    const usable = this.frames.filter(frame => frame.count && frame.ticks?.scrollable && frame.ticks.fractions?.length);
    return usable.find(frame => frame.top) ?? usable.sort((a, b) => b.count - a.count)[0] ?? null;
  }

  // MARK: The list of matches

  toggleList() {
    this.showList(!this.listOpen);
    if (this.listOpen) this.fillList();
  }

  showList(open) {
    this.listOpen = open;
    this.results.hidden = !open;
    this.listButton.setAttribute("aria-pressed", String(open));
    if (!open) this.list.replaceChildren();
  }

  async fillList() {
    const generation = this.generation;
    const answers = await Promise.all(this.frames.map(frame => frame.count ? ask(frame.context, "Find:Snippets", { limit: 400 }) : []));
    if (generation !== this.generation || !this.listOpen || this.mode !== "page") return;
    const rows = [];
    this.frames.forEach((frame, i) => {
      for (const item of answers[i] ?? []) {
        const index = frame.offset + item.index;
        const row = el(this.doc, "div", { class: "lima-find-item", role: "option", "data-index": index, "aria-selected": String(index === this.index),
          onclick: () => this.select(index) },
          item.page ? el(this.doc, "span", { class: "lima-find-where" }, `p. ${item.page}`) : null, snippetNode(this.doc, item));
        rows.push(row);
      }
    });
    this.list.replaceChildren(...rows);
    const shown = rows.length;
    this.note.textContent = !shown ? "No matches" : shown < this.total ? `First ${shown} of ${this.total}` : `${shown} ${shown === 1 ? "match" : "matches"}`;
    this.saveButton.disabled = !shown || this.private;
    this.saveButton.title = this.private ? "Private windows don't save to the Notebook" : "";
    this.renderListCursor();
  }

  renderListCursor() {
    if (!this.listOpen || this.mode !== "page") return;
    for (const row of this.list.children) {
      const on = Number(row.dataset.index) === this.index;
      row.setAttribute("aria-selected", String(on));
      if (on) row.scrollIntoView({ block: "nearest" });
    }
  }

  // MARK: Find in all tabs (⌥⌘F)

  tabsToSearch() {
    const isPrivate = this.private;
    const windows = [this.win, ...[...Services.wm.getEnumerator("navigator:browser")].filter(win => win !== this.win && !win.closed &&
      lazy.PrivateBrowsingUtils.isWindowPrivate(win) === isPrivate)];
    const tabs = [];
    for (const win of windows) {
      for (const tab of win.gBrowser?.tabs ?? []) {
        if (tab.closing || tab.hasAttribute("zen-empty-tab")) continue;
        const url = tab.linkedBrowser?.currentURI?.spec ?? "";
        if (!url || url === "about:blank" || url === "about:newtab" || url === "about:home") continue;
        tabs.push(tab);
      }
    }
    return tabs.slice(0, TABS_PER_SEARCH);
  }

  async searchTabs() {
    const generation = ++this.generation;
    const query = this.input.value;
    this.query = query;
    this.tabGroups = [];
    this.skipped = 0;
    if (!query) {
      this.render();
      this.list.replaceChildren();
      this.note.textContent = "Type to search the text of every open tab";
      this.saveButton.disabled = true;
      return null;
    }
    this.win.limaFindLast = query;
    const options = this.options;
    const tabs = this.tabsToSearch();
    const groups = await Promise.all(tabs.map(async tab => {
      const browser = tab.linkedBrowser;
      const loaded = !tab.hasAttribute("pending") && browser?.browsingContext?.currentWindowGlobal;
      if (!loaded) {
        const source = unloadedSource ?? rememberedText;
        if (!source) return { tab, skipped: true };
        try {
          const found = await source(tab, query, options);
          return found ? { tab, count: found.count ?? 0, snippets: found.snippets ?? [], unloaded: true } : { tab, skipped: true };
        } catch { return { tab, skipped: true }; }
      }
      let offset = 0;
      const snippets = [];
      for (const context of framesOf(browser)) {
        const answer = await ask(context, "Find:Text", { query, options, limit: SNIPPETS_PER_TAB }, 2500);
        if (!answer) continue;
        for (const item of answer.snippets ?? []) if (snippets.length < SNIPPETS_PER_TAB) snippets.push({ ...item, index: offset + item.index });
        offset += answer.count ?? 0;
      }
      return { tab, count: offset, snippets };
    }));
    if (generation !== this.generation || !this.isOpen || this.mode !== "tabs") return null;
    this.skipped = groups.filter(group => group.skipped).length;
    this.tabGroups = groups.filter(group => !group.skipped && group.count);
    this.tabCursor = 0;
    this.render();
    this.renderTabResults();
    return this.tabGroups.length;
  }

  renderTabResults() {
    const doc = this.doc;
    const rows = [];
    let cursor = 0;
    this.tabResults = [];
    for (const group of this.tabGroups) {
      const title = group.tab.label || group.tab.linkedBrowser?.currentURI?.spec || "Untitled";
      const icon = group.tab.getAttribute("image");
      rows.push(el(doc, "div", { class: "lima-find-tab" },
        icon ? el(doc, "img", { class: "lima-find-favicon", src: icon, alt: "" }) : iconNode(doc, "tab"),
        el(doc, "span", { class: "lima-find-tab-title" }, title),
        el(doc, "span", { class: "lima-find-tab-count" }, group.unloaded ? `${group.count} · not loaded` : String(group.count))));
      for (const item of group.snippets) {
        const at = cursor++;
        this.tabResults.push({ group, item });
        rows.push(el(doc, "div", { class: "lima-find-item", role: "option", "data-cursor": at, "aria-selected": String(at === this.tabCursor),
          onclick: () => this.openTabResult(at) }, snippetNode(doc, item)));
      }
    }
    this.list.replaceChildren(...rows);
    const searched = this.tabsToSearch().length - this.skipped;
    const parts = [`${searched} ${searched === 1 ? "tab" : "tabs"} searched`];
    if (this.skipped) parts.push(`${this.skipped} not loaded, so not searched`);
    this.note.textContent = parts.join(" · ");
    this.saveButton.disabled = !this.tabGroups.length || this.private;
    this.saveButton.title = this.private ? "Private windows don't save to the Notebook" : "";
  }

  moveTabCursor(delta) {
    const total = this.tabResults?.length ?? 0;
    if (!total) return null;
    this.tabCursor = ((this.tabCursor ?? 0) + delta + total) % total;
    for (const row of this.list.querySelectorAll(".lima-find-item")) {
      const on = Number(row.dataset.cursor) === this.tabCursor;
      row.setAttribute("aria-selected", String(on));
      if (on) row.scrollIntoView({ block: "nearest" });
    }
    return this.tabCursor;
  }

  /** Switches to the tab and goes to that match, with the pill open there. */
  async openTabResult(at) {
    const result = this.tabResults?.[at];
    if (!result) return false;
    const { group, item } = result;
    const tab = group.tab;
    const win = tab.ownerDocument.defaultView;
    const query = this.input.value;
    const options = this.options;
    this.close({ focus: false });
    if (win !== this.win) win.focus();
    win.gBrowser.selectedTab = tab;
    const browser = tab.linkedBrowser;
    if (group.unloaded) {
      for (let i = 0; i < 100 && (tab.hasAttribute("pending") || browser.webProgress?.isLoadingDocument); i++) await new Promise(r => lazy.setTimeout(r, 100));
    }
    const session = LimaFind.sessionFor(win, browser);
    session.options = options;
    return session.open({ query, index: item.index });
  }

  // MARK: Save Matches to Notebook

  async saveMatches() {
    if (this.private) return;
    const query = this.input.value;
    let sources;
    let title;
    if (this.mode === "tabs") {
      sources = await Promise.all(this.tabGroups.filter(group => !group.unloaded).map(async group => {
        const browser = group.tab.linkedBrowser;
        const sentences = [];
        for (const context of framesOf(browser)) {
          const answer = await ask(context, "Find:Text", { query, options: this.options, limit: 0, sentences: true }, 3000);
          sentences.push(...(answer?.sentences ?? []));
        }
        return { title: group.tab.label, url: browser.currentURI?.spec ?? "", sentences };
      }));
      title = `“${query}” in ${sources.length} ${sources.length === 1 ? "tab" : "tabs"}`;
    } else {
      const sentences = [];
      for (const frame of this.frames.filter(entry => entry.count)) {
        const answer = await ask(frame.context, "Find:Sentences", {});
        sentences.push(...(answer?.sentences ?? []));
      }
      const pageTitle = this.browser.contentTitle || this.win.gBrowser.getTabForBrowser?.(this.browser)?.label || "";
      sources = [{ title: pageTitle, url: this.browser.currentURI?.spec ?? "", sentences }];
      title = `“${query}” on ${pageTitle || "this page"}`;
    }
    try {
      const note = await lazy.saveToNotebook(this.win, title, matchesMarkdown(query, sources));
      this.note.textContent = "Saved to Notebook";
      LimaFind.lastSaved = note;
      return note;
    } catch (error) {
      this.note.textContent = error.message ?? String(error);
      return null;
    }
  }

  // MARK: Replace (notes)

  showReplace(show) {
    if (!this.canReplace && show) return;
    this.replaceRow.hidden = !show;
    this.replaceButton.setAttribute("aria-pressed", String(show));
    if (show) {
      this.replaceInput.focus();
      this.replaceInput.select();
    }
  }

  async replace(all) {
    const owner = this.ownerOf(this.index);
    const frame = owner?.frame.kind === "note" ? owner.frame : this.frames.find(entry => entry.kind === "note");
    if (!frame) return null;
    const answer = await ask(frame.context, all ? "Find:ReplaceAll" : "Find:Replace",
      { index: owner?.frame === frame ? owner.local : 0, replacement: this.replaceInput.value });
    if (!answer) return null;
    frame.count = answer.count ?? 0;
    if (answer.ticks) frame.ticks = answer.ticks;
    let offset = 0;
    for (const entry of this.frames) { entry.offset = offset; offset += entry.count; }
    this.total = offset;
    this.index = frame.count ? frame.offset + Math.max(0, answer.index ?? 0) : (this.total ? 0 : -1);
    this.render();
    if (all) this.count.textContent = `Replaced ${answer.replaced ?? 0}`;
    this.renderTicks();
    if (this.listOpen) this.fillList();
    return answer.replaced ?? 0;
  }
}

export const LimaFind = {
  fallbacks: 0,
  lastSaved: null,

  /** Once, before any window: the actor every frame answers through. */
  register() {
    if (this.registered) return;
    this.registered = true;
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaFindParent.sys.mjs" },
      // Made when the pill asks, or when "/" is pressed outside a field.
      child: { esModuleURI: "resource://lima/actors/LimaFindChild.sys.mjs", events: { keypress: { mozSystemGroup: true } } },
      allFrames: true,
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    // "/" now opens the pill (LimaFindChild), not Firefox's quick find.
    Services.prefs.getDefaultBranch("").setBoolPref("accessibility.typeaheadfind.manual", false);
    // Forgetting your history forgets which sites had which switches.
    Services.obs.addObserver(() => Services.prefs.clearUserPref(SITES_PREF), "browser:purge-session-history");
  },

  /** Every browser window, Mini Lima included. */
  install(win) {
    if (win.limaFind || typeof win.gLazyFindCommand !== "function") return;
    win.limaFind = true;
    this.register();
    try { win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AUTHOR_SHEET); } catch {}
    const original = win.gLazyFindCommand;
    win.limaFindOriginal = (...args) => original.apply(win, args);
    // ⌘F, ⌘G, ⇧⌘G, ⌘E and the Edit menu all come through here.
    win.gLazyFindCommand = (command, ...args) => {
      const browser = win.gBrowser?.selectedBrowser;
      if (!browser || !this.canAttach(browser)) {
        if (command === "onFindCommand") this.fallbacks++;
        return original.call(win, command, ...args);
      }
      if (command === "onFindCommand") return this.open(win, { browser });
      if (command === "onFindAgainCommand") return this.sessionFor(win, browser).step(!!args[0]);
      if (command === "onFindSelectionCommand") return this.useSelection(win, browser);
      return original.call(win, command, ...args);
    };
    // A page that changes while the pill is open is searched again once it has loaded.
    win.gBrowser?.addTabsProgressListener({
      onLocationChange: (browser, progress, _request, _location, flags) => {
        if (!progress?.isTopLevel || flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) return;
        const session = sessions.get(browser);
        if (!session?.isOpen || session.mode !== "page") return;
        session.frames = [];
        session.total = 0;
        session.index = -1;
        session.ticks.hidden = true;
        session.options = session.rememberedOptions();
        session.renderToggles();
        session.render();
      },
      onStateChange: (browser, progress, _request, flags) => {
        const done = Ci.nsIWebProgressListener.STATE_STOP | Ci.nsIWebProgressListener.STATE_IS_WINDOW;
        if (!progress?.isTopLevel || (flags & done) !== done) return;
        const session = sessions.get(browser);
        if (session?.isOpen && session.mode === "page" && session.input.value) session.search();
      },
    });
  },

  /** Whether the pill can sit on this <browser> (Firefox's find bar
   * otherwise, or when no frame of it answers the first search). */
  canAttach(browser) {
    return !!browser?.parentNode && !!browser.browsingContext?.currentWindowGlobal;
  },

  sessionFor(win, browser) {
    let session = sessions.get(browser);
    if (!session) {
      session = new FindSession(win, browser);
      sessions.set(browser, session);
    }
    return session;
  },

  /** Opens the pill on a <browser> (the selected one by default). */
  async open(win, { browser = win.gBrowser?.selectedBrowser, query = null, allTabs = false, replace = false, index = null } = {}) {
    if (!browser) return false;
    if (!this.canAttach(browser)) {
      win.limaFindOriginal?.("onFindCommand");
      this.fallbacks++;
      return false;
    }
    return this.sessionFor(win, browser).open({ query, allTabs, replace, index });
  },

  /** ⌘E: the selected text becomes what ⌘G finds. */
  async useSelection(win, browser) {
    const text = await ask(browser.browsingContext?.focusedWindowGlobal?.browsingContext ?? browser.browsingContext, "Find:Selection", {});
    if (!text) return;
    win.limaFindLast = text;
    try { lazy.SetClipboardSearchString(text); } catch {}
    const session = sessions.get(browser);
    if (session?.isOpen) {
      session.input.value = text;
      session.search();
    }
  },

  frameUpdated(browser, context, data) {
    sessions.get(browser)?.frameUpdated(context, data);
  },

  /** Lima's reading memory (when on) gives text for unloaded tabs:
   * `source(tab, query, options)` → { count, snippets } or null. */
  setUnloadedSource(source) {
    unloadedSource = typeof source === "function" ? source : null;
  },

  /** For tests: the session on a <browser>, if any. */
  session(browser) {
    return sessions.get(browser) ?? null;
  },

  defaults: DEFAULT_OPTIONS,
  optionNames: OPTION_NAMES,
};
