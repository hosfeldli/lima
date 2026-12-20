import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
import { scanCardPlace } from "resource://lima/ui/window-geometry.sys.mjs";
import { contextKinds, emptyRows, emptySections, leadingCommand, rankCommands } from "resource://lima/ui/commands.sys.mjs";
import { buildSchemaForm, defaultValues, pruneValues } from "resource://lima/ui/schema-form.sys.mjs";
import { SETTINGS, settingLabel, settingSchema } from "resource://lima/ui/settings-index.sys.mjs";
import { readBrowserSetting, writeBrowserSetting } from "resource://lima/ui/browser-settings.sys.mjs";
import {
  INITIAL_LIMIT, ResultSet, SCOPES, TARGETS, WEB_LIMIT, classifyIntent, fuseRanks, likeTerms, navigationURL, openTabMatch, parseShortcuts, parseTimeFilter, shortcutMatch,
  parseQuery, partialScopes, recentDestinations, scopeLabel, suggestionParts,
} from "resource://lima/ui/search-ranking.sys.mjs";
import { CALCULATING_TOOLS, looksLikeCurrency, nativeTool } from "resource://lima/ui/search-tools.sys.mjs";
import { chainExpression, rememberCalculation } from "resource://lima/ui/calculator.sys.mjs";
import { SHORTCUTS_PREF, parseShortcuts as parseSiteShortcuts, shortcutTarget, shortcutTitle } from "resource://lima/ui/site-shortcuts.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaRecall: "resource://lima/LimaRecall.sys.mjs",
  LimaContainerRules: "resource://lima/LimaContainerRules.sys.mjs",
  preconnect: "resource://lima/LimaSpeculative.sys.mjs",
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaHangWatch: "resource://lima/LimaHangWatch.sys.mjs",
  suggestedCommands: "resource://lima/LimaFormatter.sys.mjs",
  LimaReading: "resource://lima/LimaReading.sys.mjs",
  LimaFocusGuard: "resource://lima/LimaFocusGuard.sys.mjs",
  LimaMini: "resource://lima/LimaMini.sys.mjs",
  LimaSiteSettings: "resource://lima/LimaSiteSettings.sys.mjs",
  transformsFor: "resource://lima/ui/text-transforms.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaUndoHistory: "resource://lima/LimaUndoHistory.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PageThumbs: "resource://gre/modules/PageThumbs.sys.mjs",
  cachedPicture: "resource://lima/LimaTabPreview.sys.mjs",
  thumbnailAllowed: "resource://lima/LimaBrowsingRewind.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  SearchSuggestionController: "moz-src:///toolkit/components/search/SearchSuggestionController.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const SOURCE = {
  note: { kind: "note", icon: "note" },
  app: { kind: "app", icon: "app" }, file: { kind: "file", icon: "file" },
};
const obsoleteCapability = id => /^(?:ai|chat|workspace)\./.test(id ?? "");
const SCOPE_ICON = { apps: "app", mcp: "integrations", tabs: "tab", notes: "note", files: "file", history: "history", bookmarks: "bookmark", clipboard: "copy", reading: "bookmark",
  web: "globe", page: "web", commands: "bolt", undo: "undo" };
// What Search may look in by default (Settings → Search → Universal Search).
export const PREFS = {
  source: name => `lima.search.sources.${name}`,
  tools: "lima.search.tools", recent: "lima.search.recent", webSuggestions: "lima.search.webSuggestions",
  dimming: "lima.search.dimming", suggest: "browser.search.suggest.enabled", rates: "lima.search.currencyRates",
  calculations: "lima.calculator.history",
};

/** Recent calculations (⌘K → Calculator), kept in the profile and never
 * from private windows. Clearing history clears them too. */
export const CalculatorHistory = {
  list() {
    try {
      const saved = JSON.parse(Services.prefs.getStringPref(PREFS.calculations, "[]"));
      return Array.isArray(saved) ? saved.filter(entry => entry && typeof entry.expression === "string" && typeof entry.answer === "string") : [];
    } catch { return []; }
  },
  add(entry) { Services.prefs.setStringPref(PREFS.calculations, JSON.stringify(rememberCalculation(this.list(), entry))); },
  clear() { Services.prefs.clearUserPref(PREFS.calculations); },
  watchHistoryClears() {
    if (this.watching) return;
    this.watching = true;
    // Clear Recent History, and anything else that empties Places, takes
    // the calculations with it.
    Services.obs.addObserver(() => this.clear(), "browser:purge-session-history");
    try { lazy.PlacesUtils.observers.addListener(["history-cleared"], () => this.clear()); } catch {}
  },
};
export const SOURCE_DEFAULTS = { tabs: true, history: true, notes: true, files: false };
const sourceOn = name => Services.prefs.getBoolPref(PREFS.source(name), SOURCE_DEFAULTS[name]);
const clipboard = () => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper);

/** "now", "5m", "3h", "2d", "Nov 3": how long ago, compactly. */
function ago(when, now = Date.now()) {
  if (!when) return "";
  const minutes = Math.round((now - when) / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)}h`;
  if (minutes < 7 * 24 * 60) return `${Math.round(minutes / 1440)}d`;
  return new Date(when).toLocaleDateString([], { month: "short", day: "numeric" });
}
const EMPTY_HINT = "Search, go anywhere or run any command · > for commands · @ for a scope";
const PLACEHOLDER = "Search, enter an address or run a command";
// The empty panel: recent destinations and commands together.
const EMPTY_ROWS = 8;
// ⌘T and ⌘L use Zen's address field instead (Settings → Browsing → Advanced).
export const ZEN_ADDRESS_BAR = "lima.search.zenAddressBar";
const usesLimaSearch = () => !Services.prefs.getBoolPref(ZEN_ADDRESS_BAR, false);
const ms = value => (value && value < 1e12 ? value * 1000 : value) || 0;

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

/** A JSON value as nested <details> you can fold; the first two levels
 * start open. Large arrays show their first 500 items. */
function jsonTree(doc, value, key = null, depth = 0) {
  const label = key === null ? null : el(doc, "span", { class: "key", text: `${JSON.stringify(key)}: ` });
  if (value && typeof value === "object") {
    const entries = Array.isArray(value) ? value.slice(0, 500).map((item, i) => [i, item]) : Object.entries(value).slice(0, 500);
    const count = Array.isArray(value) ? value.length : Object.keys(value).length;
    const meta = Array.isArray(value) ? `[${count}]` : `{${count}}`;
    const details = el(doc, "details", depth < 2 ? { open: true } : {},
      el(doc, "summary", {}, label, el(doc, "span", { class: "meta", text: meta })),
      entries.map(([childKey, child]) => jsonTree(doc, child, Array.isArray(value) ? null : childKey, depth + 1)),
      count > 500 ? el(doc, "div", { class: "lima-s-tree-row meta", text: `… ${count - 500} more` }) : null);
    return details;
  }
  const kind = value === null ? "null" : typeof value;
  return el(doc, "div", { class: "lima-s-tree-row" }, label, el(doc, "span", { class: kind, text: kind === "string" ? JSON.stringify(value) : String(value) }));
}

/** A command's shortcut as keycaps: ⌥⌘N → ⌥ ⌘ N. */
function keycaps(doc, shortcut) {
  const keys = String(shortcut).match(/[⌃⌥⇧⌘]|[^⌃⌥⇧⌘]+/g) ?? [];
  return el(doc, "span", { class: "lima-s-shortcut", "aria-label": shortcut }, keys.map(key => el(doc, "kbd", { text: key })));
}

// Rows whose name is marked where your words match it, and each kind's badge and name.
const WORD_KINDS = new Set(["tab", "history", "bookmark", "note", "file", "app"]);
const TYPE_BADGE = { tab: "tab", history: "history", bookmark: "bookmark", note: "note", file: "file" };
const KIND_NAME = { tab: "Open tab", history: "History", bookmark: "Bookmark", note: "Note", file: "File", app: "App", command: "Command",
  setting: "Setting", tool: "Answer", calculation: "Calculation", suggestion: "Search suggestion", clip: "Clipboard", undo: "Undo" };

function glyph(doc, name, className = "lima-s-glyph") {
  const node = el(doc, "span", { class: className });
  node.style.maskImage = `url("${name.startsWith("resource:") ? name : ICON(name)}")`;
  return node;
}

/** A site or engine icon in full colour; the monochrome glyph stays as the
 * fallback when the image is missing or fails to load. */
function picture(doc, src, fallback) {
  const image = el(doc, "img", { class: "lima-s-favicon", src, alt: "", referrerpolicy: "no-referrer" });
  image.addEventListener("error", () => image.replaceWith(glyph(doc, fallback)), { once: true });
  return image;
}

/** A failure the user can act on: one sentence, never JSON or a stack. */
function friendlyError(error) {
  const raw = String(error?.message ?? error ?? "").trim();
  if (!raw || /^[[{]/.test(raw)) return "Lima couldn't complete this action.";
  const line = raw.split("\n").find(part => part.trim() && !/^\s*at\s|@\S+:\d+/.test(part)) ?? raw;
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
}

/** The macOS icon for a file or app, as Finder shows it. */
function macIcon(path) {
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    return `moz-icon://${Services.io.newFileURI(file).spec}?size=32`;
  } catch { return undefined; }
}

class Panel {
  constructor(win) {
    this.win = win;
    this.doc = win.document;
    this.private = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    this.items = [];
    this.selectedKey = null;
    this.generation = 0;
    this.suggester = null;
    this.target = null;
    this.metrics = {};
    this.build();
  }

  build() {
    const doc = this.doc;
    this.input = el(doc, "input", { id: "lima-search-input", type: "text", role: "combobox", "aria-label": "Lima Search",
      "aria-controls": "lima-search-results", "aria-expanded": "false", "aria-autocomplete": "list",
      placeholder: PLACEHOLDER, autocomplete: "off", spellcheck: "false" });
    this.mark = el(doc, "span", { id: "lima-search-mark", "aria-hidden": "true" }, glyph(doc, "search"));
    // The active scope, as a token before the query. Backspace at the start
    // of the query or a click removes it.
    this.scope = el(doc, "button", { id: "lima-search-scope", type: "button", hidden: true, title: "Search everything (⌫)",
      onmousedown: event => event.preventDefault(), onclick: () => { this.setTarget(null); } });
    // Where a page opens: "New tab" for ⌘T, "This tab" for ⌘L, or the
    // workspace it was opened from. A click switches.
    this.where = el(doc, "button", { id: "lima-search-where", type: "button", hidden: true, title: "Switch where pages open",
      onmousedown: event => event.preventDefault(), onclick: () => { this.cycleMode(); this.input.focus(); } });
    this.spinner = el(doc, "span", { id: "lima-search-spinner", hidden: true, "aria-hidden": "true" });
    // The container pages open in, from a container tab (LimaContainerRules).
    this.account = el(doc, "span", { id: "lima-search-account", hidden: true });
    // Context for local actions on a page or selected text.
    this.contextChip = el(doc, "div", { id: "lima-search-context", hidden: true });
    this.results = el(doc, "div", { id: "lima-search-results", role: "listbox", "aria-label": "Results" });
    this.status = el(doc, "div", { id: "lima-search-status", role: "status", hidden: true });
    this.live = el(doc, "div", { id: "lima-search-live", class: "lima-s-visually-hidden", "aria-live": "polite" });
    // Scopes the user started typing ("@no" → @notes); Tab completes.
    this.scopeHint = el(doc, "div", { id: "lima-search-scope-hint", hidden: true });
    this.foot = el(doc, "div", { id: "lima-search-foot", "aria-hidden": "true" });
    this.panel = el(doc, "div", { id: "lima-search", role: "dialog", "aria-label": "Lima Search" },
      el(doc, "div", { id: "lima-search-field" }, this.mark, this.scope, this.input, this.spinner, this.account, this.where),
      this.scopeHint, this.contextChip, this.status, this.results, this.live, this.foot);
    this.scrim = el(doc, "div", { id: "lima-search-scrim", hidden: true, onpointerdown: event => { if (event.target === this.scrim) this.close(); } }, this.panel);
    doc.documentElement.append(this.scrim);

    this.input.addEventListener("input", () => {
      this.actionsFor = null;
      this.expanded = null;
      this.confirming = null;
      this.selectedKey = null;
      this.clearStatus();
      this.takeScope();
      this.query();
    });
    // More results load when the list is scrolled to its end.
    this.results.addEventListener("scroll", () => {
      const list = this.results;
      if (list.scrollTop + list.clientHeight >= list.scrollHeight - 24) this.showMore();
    }, { passive: true });
    this.results.addEventListener("wheel", event => {
      if (event.deltaY > 0 && this.results.scrollHeight <= this.results.clientHeight + 1) this.showMore();
    }, { passive: true });
    this.panel.addEventListener("keydown", event => {
      if (event.target === this.input || event.key === "Escape") this.onKey(event);
    });
  }

  get isOpen() { return !this.scrim.hidden; }

  async selectedEngine() {
    const search = lazy.SearchService;
    const engine = await (this.private ? search.getDefaultPrivate() : search.getDefault());
    return engine ?? search.getEngineByName("Google");
  }

  applyTheme() {
    // Follow macOS live while the panel is open (default "system").
    if (!this.unwatchAppearance) {
      this.unwatchAppearance = lazy.LimaAppearance.subscribe(() => { if (this.isOpen) this.applyTheme(); });
      this.win.addEventListener("unload", () => this.unwatchAppearance(), { once: true });
    }
    this.scrim.setAttribute("lima-theme", lazy.LimaAppearance.theme());
    // Dimming behind Search: none by default, at most 30%.
    const dim = Math.max(0, Math.min(30, Services.prefs.getIntPref(PREFS.dimming, 0)));
    this.scrim.style.setProperty("--lima-search-dim", `${dim}%`);
  }

  /** `context` (optional): { kind: "page" | "selection", title, url, text }.
   * The chip identifies the source page. Opening again while
   * open keeps the query and returns focus to the input. */
  open(initial = "", { context = null, mode = "new", target = null, summoned = false } = {}) {
    if (this.isOpen && !initial && !context && !target) {
      // Already open (⌘T twice, or Lima Search at startup): keep the query,
      // but take on what this shortcut means.
      if (summoned) this.summoned = true;
      if ((mode === "here" ? "here" : "new") !== this.mode) { this.setMode(mode); this.paintFoot(); }
      this.input.focus();
      return;
    }
    const started = this.win.performance.now();
    this.metrics = {};
    this.setMode(mode);
    this.loadKeywords();
    this.selectedEngine().then(async engine => {
      this.engineName = engine?.name;
      this.engineIcon = await Promise.resolve(engine?.getIconURL?.(16)).catch(() => null) || null;
      if (this.isOpen && this.set) {
        for (const item of this.set.best) if (item.key === "web") { item.subtitle = this.webSubtitle(); item.image = this.engineIcon; }
        this.paint();
      }
    }).catch(() => {});
    this.applyTheme();
    this.previousFocus = this.doc.activeElement;
    this.scrim.hidden = false;
    this.target = target && this.allowed(target) ? target : null;
    this.summoned = summoned;
    this.clipKind = null;
    this.confirming = null;
    this.actionsFor = null;
    this.expanded = null;
    this.view = null;
    this.pctx = null;
    this.openGeneration = (this.openGeneration ?? 0) + 1;
    this.input.value = initial;
    this.selectedKey = null;
    this.running = false;
    this.clearStatus();
    this.setContext(context);
    this.paintAccount();
    this.paintScope();
    this.takeScope();
    this.input.focus();
    this.input.select();
    this.query();
    this.metrics.open = this.win.performance.now() - started;
    this.startCommands();
    // Hybrid search: the Mac's language models get ready in the background
    // while you type, so notes and history are found by meaning too.
    if (!this.private) lazy.LimaBridge.request("search.prepare").catch(() => {});
  }

  /** The account chip: the container a page from here opens in. */
  paintAccount() {
    const about = this.private ? null : lazy.LimaContainerRules.describeTab(this.win.gBrowser.selectedTab);
    this.account.hidden = !about;
    if (!about) { this.account.replaceChildren(); this.account.removeAttribute("lima-container-color"); return; }
    this.account.setAttribute("lima-container-color", about.color);
    this.account.setAttribute("title", `Pages open in ${about.name}, with its cookies and sign-ins`);
    this.account.replaceChildren(el(this.doc, "span", { class: "lima-search-account-dot", "aria-hidden": "true" }), el(this.doc, "span", { text: about.text }));
  }

  /** The container a page opened from here goes in: the tab's. */
  containerHere() {
    if (this.private) return 0;
    return Number(this.win.gBrowser.selectedTab?.getAttribute("usercontextid")) || 0;
  }

  /** After the panel shows: the context commands rank by (the selection,
   * the image under the pointer, the selected tabs) and the tools connected
   * apps offer. The same for every shortcut. */
  startCommands() {
    this.watchCommands();
    if (!this.pctx) this.gatherContext(this.openGeneration);
    if (!this.private) lazy.LimaCommands.syncMCP({ refresh: this.target === "mcp" && !this.mcpRefreshed }).catch(() => {});
    if (this.target === "mcp") this.mcpRefreshed = true;
  }

  setMode(mode) {
    this.mode = mode === "here" ? "here" : "new";
    const doc = this.doc;
    this.where.hidden = false;
    this.where.dataset.mode = this.mode;
    const label = this.mode === "here" ? "This tab" : "New tab";
    this.where.replaceChildren(glyph(doc, this.mode === "here" ? "tab" : "plus"), el(doc, "span", { text: label }));
    this.where.setAttribute("aria-label", `Pages open: ${label}. Click to change`);
    this.input.placeholder = PLACEHOLDER;
  }

  cycleMode() {
    const modes = ["new", "here"];
    this.setMode(modes[(modes.indexOf(this.mode) + 1) % modes.length]);
    this.paintFoot();
  }

  // MARK: Scopes

  /** Moves a typed scope (`@tabs `, a leading `>` or `?`) into the token. */
  takeScope() {
    const value = this.input.value;
    const lead = value.match(/^\s*>\s*/);
    const word = value.match(/(^|\s)@([a-z]+)\s/i);
    let target = null, rest = value;
    if (lead && !this.target) { target = "commands"; rest = value.slice(lead[0].length); }
    else if (word) {
      const parsed = parseQuery(value.slice(0, word.index + word[0].length));
      if (parsed.target) { target = parsed.target; rest = (value.slice(0, word.index) + word[1] + value.slice(word.index + word[0].length)).replace(/^\s+/, ""); }
    }
    if (!target || !this.allowed(target)) return;
    this.input.value = rest;
    this.input.setSelectionRange(rest.length, rest.length);
    this.applyTarget(target);
  }

  allowed(target) {
    if (!target) return true;
    if (!TARGETS.includes(target)) return false;
    if (this.private) return ["tabs", "web", "page", "commands", "undo"].includes(target);
    return true;
  }

  applyTarget(target) {
    const connections = target === "mcp" && this.target !== target;
    this.target = target;
    this.confirming = null;
    this.expanded = null;
    this.view = null;
    if (target !== "page" && this.context?.kind === "page" && this.context.auto) this.setContext(null);
    this.paintScope();
    if (connections && this.isOpen) this.startCommands();
  }

  /** Searches one scope (or all). Keeps the typed query. */
  setTarget(target) {
    if (!this.allowed(target)) return;
    this.applyTarget(target);
    this.selectedKey = null;
    this.actionsFor = null;
    this.clearStatus();
    this.input.focus();
    this.query();
  }

  cycleTarget(backward) {
    const order = SCOPES.map(scope => scope.id).filter(id => this.allowed(id));
    const index = Math.max(0, order.indexOf(this.target));
    this.setTarget(order[(index + (backward ? order.length - 1 : 1)) % order.length]);
  }

  paintScope() {
    const doc = this.doc;
    const label = this.target ? scopeLabel(this.target) : "";
    this.scope.hidden = !label;
    this.scope.dataset.target = this.target ?? "";
    this.scope.replaceChildren(...(label ? [glyph(doc, SCOPE_ICON[this.target] ?? "search"), el(doc, "span", { text: label })] : []));
    this.scope.setAttribute("aria-label", label ? `Searching ${label}. Remove to search everything` : "");
    if (this.target === "commands") this.input.placeholder = "Commands and settings…";
    else if (this.target === "mcp") this.input.placeholder = "Search connected tools…";
    else if (this.target) this.input.placeholder = `Search ${scopeLabel(this.target).toLowerCase()}…`;
    else this.setMode(this.mode);
  }

  paintScopeHint() {
    const partial = this.target ? [] : partialScopes(this.input.value).filter(id => this.allowed(id));
    this.scopeMatches = partial;
    this.scopeHint.hidden = !partial.length;
    this.scopeHint.replaceChildren(...partial.map(id => el(this.doc, "button", { type: "button", class: "lima-s-hint-scope",
      onmousedown: event => event.preventDefault(), onclick: () => this.completeScope(id) },
    glyph(this.doc, SCOPE_ICON[id] ?? "search"), `@${id}`)),
    partial.length ? el(this.doc, "span", { class: "lima-s-hint-key" }, el(this.doc, "kbd", { text: "⇥" }), " to choose") : null);
  }

  completeScope(id) {
    this.input.value = this.input.value.replace(/(^|\s)@[a-z]*$/i, "$1").trimEnd();
    this.setTarget(id);
  }

  currentPage() {
    const browser = this.win.gBrowser.selectedBrowser;
    const url = browser?.currentURI?.spec ?? "";
    if (!/^https?:/i.test(url)) return null;
    return { kind: "page", title: browser.contentTitle || this.win.gBrowser.selectedTab.label, url, auto: true };
  }

  setContext(context) {
    this.context = context;
    const doc = this.doc;
    this.contextChip.hidden = !context;
    if (!context) { this.contextChip.replaceChildren(); return; }
    const what = context.kind === "selection" ? "Selected text" : context.kind === "tabs" ? `${context.count} selected tabs` : "Current page";
    const shares = context.kind === "selection" ? "Shares the selected text, page title and URL" : "Shares the page title and URL";
    this.contextChip.replaceChildren(glyph(doc, context.kind === "selection" ? "paragraph" : "web"),
      el(doc, "span", { text: what }), el(doc, "strong", { text: context.title || context.url, title: shares }),
      el(doc, "button", { class: "lima-s-chip-remove", title: "Don't share", "aria-label": `Don't share ${what.toLowerCase()}`,
        onmousedown: event => event.preventDefault(),
        onclick: () => { this.setContext(null); this.input.focus(); this.query(); } }, "×"));
  }

  close({ restoreFocus = true } = {}) {
    if (!this.isOpen) return;
    this.scrim.hidden = true;
    this.win.clearTimeout(this.holdTimer);
    this.results.style.removeProperty("min-height");
    this.generation++;
    this.actionsFor = null;
    this.expanded = null;
    this.view = null;
    this.confirming = null;
    this.spinner.hidden = true;
    this.input.setAttribute("aria-expanded", "false");
    this.setContext(null);
    this.suggester?.stop();
    // Opened with a global shortcut (⌘Space, ⌃⌘V) from another app: Escape goes back there.
    if (this.summoned && restoreFocus) { this.summoned = false; lazy.LimaBridge.request("system.activatePrevious").catch(() => {}); return; }
    this.summoned = false;
    // Back to where Search was opened from.
    if (restoreFocus) {
      try {
        const previous = this.previousFocus;
        if (previous?.isConnected && previous !== this.doc.documentElement && previous !== this.doc.body && !this.scrim.contains(previous)) previous.focus();
        else this.win.gBrowser.selectedBrowser.focus();
      } catch {}
    }
  }

  // MARK: Sources

  /** The query to search for. A scope still being typed ("@no") isn't
   * part of it: nothing is searched for it, here or on the web. */
  text() {
    const text = parseQuery(this.input.value).text;
    return !this.target && partialScopes(this.input.value).some(id => this.allowed(id)) ? text.replace(/(^|\s)@[a-z]*$/i, "").trim() : text;
  }
  scopeNow() { return this.target ?? parseQuery(this.input.value).target; }

  query() {
    const text = this.text();
    const target = this.scopeNow();
    const generation = ++this.generation;
    const started = this.win.performance.now();
    if (target === "page" && !this.context) this.setContext(this.currentPage());
    this.paintScopeHint();
    const remote = !this.private && Services.prefs.getBoolPref(PREFS.suggest, true);
    const webLimit = target === "web" ? 8 : Math.max(0, Math.min(8, Services.prefs.getIntPref(PREFS.webSuggestions, WEB_LIMIT)));
    const suggest = (!target || target === "web") && remote && webLimit > 0;
    this.set = new ResultSet(text, { webExpected: !!text && suggest, webLimit });
    this.pending = 0;
    this.holdHeight();
    const local = rows => {
      if (generation !== this.generation) return;
      for (const row of rows) row.learningKey ??= `${row.kind}:${row.url ?? row.key}`;
      this.set.addLocal(rows);
      this.metrics.local ??= this.win.performance.now() - started;
      this.paint();
    };
    const run = (fn, timeout = 1500, onTimeout = null) => {
      this.pending++;
      this.spinner.hidden = false;
      const deadline = new Promise(resolve => this.win.setTimeout(resolve, timeout));
      Promise.race([Promise.resolve().then(fn), deadline]).catch(() => {}).finally(() => {
        if (generation !== this.generation) return;
        onTimeout?.();
        if (--this.pending === 0) { this.spinner.hidden = true; if (this.win.performance.now() - this.typedAt > 350) this.releaseHeight(); }
      });
    };

    // ">" narrows to commands and settings, @mcp to connected tools.
    if (target === "commands" || target === "mcp") {
      this.metrics.local ??= this.win.performance.now() - started;
      return this.commandsQuery(text, { mcpOnly: target === "mcp" });
    }
    this.view = null;
    if (target === "clipboard") return this.clipboardQuery(text, generation);
    if (target === "reading") return this.readingQuery(text, generation);
    if (target === "undo") return this.undoQuery(text, generation);
    if (!target && text.startsWith("=")) return this.calculatorQuery(text);
    if (!text) {
      this.set.titles = ["Suggested", "Recent"];
      if (!target) this.set.setBest(this.contextActions());
      this.empty(target, generation);
      // The empty panel paints its commands at once; destinations follow.
      this.metrics.local ??= this.win.performance.now() - started;
      return;
    }
    this.ranked = null;
    this.set.setBest(this.bestRows(text, target));
    if ((!target && sourceOn("tabs")) || target === "tabs") local(this.tabRows(text).filter(row => !this.set.best.some(best => best.key === row.key)));
    // Commands, settings and site settings rank with everything else.
    if (!target) local(this.commandRows(text));
    if (!target) this.loadRates(text);
    if (!this.private && (!target || target === "notes" || target === "apps")) run(async () => {
      const response = await lazy.LimaBridge.request("search.query", { query: text, limit: 18, ...(target === "notes" ? { source: "note" } : target === "apps" ? { source: "app" } : {}) });
      if (generation !== this.generation) return;
      this.set.learning = response.learning ?? {};
      local(this.limaRows(text, target, response));
    });
    if (target === "files" || (!target && sourceOn("files"))) run(() => this.fileRows(text).then(local), 2500);
    if (target === "history" || target === "bookmarks" || (!target && sourceOn("history"))) run(() => this.historyRows(text, { bookmarksOnly: target === "bookmarks", limit: target ? 30 : 12 }).then(local));
    // History by meaning: pages whose titles use words near yours, below
    // every page that has your words.
    if (target === "history" || (!target && sourceOn("history"))) run(() => this.relatedHistoryRows(text, { limit: target ? 8 : 4 }).then(local), 1500);
    // "github yesterday", "notes from last week": the same places, in that time.
    const when = !this.private && (!target || ["history", "bookmarks", "notes"].includes(target)) ? parseTimeFilter(text) : null;
    if (when && target !== "notes" && (target || sourceOn("history"))) {
      run(() => this.historyRows(when.text, { ...when, bookmarksOnly: target === "bookmarks", limit: target ? 30 : 8 })
        .then(rows => local(rows.map(row => ({ ...row, key: `when:${row.url}`, score: 900 })))));
    }
    if (when && (target === "notes" || (!target && sourceOn("notes")))) run(() => this.notesInRange(when).then(local));
    // Remember what you read (off until you turn it on): lines inside open
    // tabs, and pages you read, by words or meaning.
    if (!this.private && (!target || target === "tabs" || target === "history")) run(() => lazy.LimaRecall.searchRows(this, text).then(local), 1500);
    if (suggest) run(() => this.webRows(text, webLimit).then(rows => {
      if (generation !== this.generation) return;
      this.set.setWeb(rows);
      this.paint();
    }), 2500, () => { if (this.set.webExpected) { this.set.webDone(); this.paint(); } });
    this.paint();
  }

  /** The icon Places saved for a page or its site, from the local favicon
   * store only: typing an address never contacts the site. */
  async pageIcon(url) {
    if (this.private) return null;
    const favicons = lazy.PlacesUtils.favicons;
    for (const candidate of new Set([url, `${new URL(url).origin}/`])) {
      try {
        const uri = Services.io.newURI(candidate);
        const found = await favicons.getFaviconForPage?.(uri, 32);
        if (found) return found.dataURI?.spec ?? `page-icon:${candidate}`;
      } catch {}
    }
    return null;
  }

  webSubtitle() { return `Search with ${this.engineName ?? "your search engine"}`; }

  /** Search engine keywords (@wikipedia, or one you set in Firefox's search
   * settings) and bookmark keywords, read once per open so Best Match can
   * use them synchronously. Your own shortcuts come from Settings. */
  loadKeywords() {
    const generation = this.openGeneration;
    Promise.resolve(lazy.SearchService.getVisibleEngines()).then(engines => {
      this.engineKeywords = engines.flatMap(engine => (engine.aliases ?? []).map(keyword => ({ keyword, engine })));
    }).catch(() => {});
    if (this.private) { this.bookmarkKeywords = []; return; }
    lazy.PlacesUtils.promiseDBConnection().then(db => db.executeCached(
      "SELECT k.keyword, h.url FROM moz_keywords k JOIN moz_places h ON h.id = k.place_id LIMIT 500")).then(rows => {
      this.bookmarkKeywords = rows.map(row => ({ keyword: String(row.getResultByName("keyword")).toLowerCase(), url: row.getResultByName("url") }))
        .filter(item => /^https?:/i.test(item.url));
      if (generation === this.openGeneration && this.isOpen && this.input.value) this.query();
    }).catch(() => { this.bookmarkKeywords = []; });
  }

  shortcutRow(text) {
    // A website shortcut with %s ("w" → en.wikipedia.org/wiki/%s) takes what
    // you type after it; plain ones are handled in bestRows, where they can
    // switch to a tab already on that site.
    const templated = Object.entries(parseSiteShortcuts(Services.prefs.getStringPref(SHORTCUTS_PREF, "{}")))
      .filter(([, url]) => url.includes("%s")).map(([keyword, url]) => ({ keyword, url }));
    const found = shortcutMatch(text, { shortcuts: templated, bookmarks: this.bookmarkKeywords ?? [], engines: this.engineKeywords ?? [] });
    if (!found) return null;
    if (found.kind === "engine") {
      return { key: `keyword:${found.keyword}`, icon: "search", title: found.query, subtitle: `Search ${found.engine.name} · “${found.keyword}”`, action: "Search",
        browser: true, url: null, run: () => {
          const submission = found.engine.getSubmission(found.query);
          if (submission?.uri) this.openURL(submission.uri.spec, submission.postData);
        } };
    }
    let host = found.url;
    try { host = new URL(found.url).host.replace(/^www\./, ""); } catch {}
    return { key: `shortcut:${found.url}`, icon: "globe", title: host, subtitle: `${found.kind === "bookmark" ? "Bookmark keyword" : "Website shortcut"} “${found.keyword}” · ${found.url}`,
      url: found.url, action: "Open", browser: true, run: () => this.openURL(found.url) };
  }

  webRow(text) {
    return { key: "web", icon: "search", image: this.engineIcon, title: `Search the web for “${text}”`, subtitle: this.webSubtitle(),
      action: "Search", run: () => this.webSearch(text), browser: true, url: null };
  }

  /** Synchronous, so row one never changes while sources load. */
  bestRows(text, target) {
    // A scope (Notes, Files, Tabs, Workspaces…) shows only its own results.
    if (target && !["page", "web"].includes(target)) return [];
    if (target === "page") {
      const rows = [{ key: "find", icon: "search", title: text, subtitle: "Find on this page", action: "Find", run: () => this.findInPage(text) }];
      return rows;
    }
    if (target === "web") return [this.webRow(text)];
    const rows = [];
    // Search and bookmark keywords ("w lima") mean exactly what they say.
    const keyword = this.shortcutRow(text);
    if (keyword) return [keyword, this.webRow(text)];
    // A deterministic answer (2100 / 2, 5 km to mi) is the best match.
    const tool = this.toolRow(text);
    if (tool) rows.push(tool);
    // A website shortcut you saved ("gh" → github.com) is an address.
    // "gh/hosfeldli/lima" adds the rest as a path, or a search on
    // search-style sites (ui/site-shortcuts.sys.mjs).
    const target = shortcutTarget(text, Services.prefs.getStringPref(SHORTCUTS_PREF, "{}"));
    const shortcut = target?.url ?? null;
    const url = shortcut ?? navigationURL(text);
    // An open tab you mean (its address, its site, or its title) comes
    // first as Switch to Tab, so Return doesn't open a duplicate.
    let match = (url || !tool) && sourceOn("tabs") ? openTabMatch(shortcut ?? text, this.tabRows(text)) : null;
    // A question is for the web even when a tab's title starts the same way.
    if (match?.by === "title" && classifyIntent(text) === "question") match = null;
    if (match) rows.unshift({ ...match.tab, switchTo: true, subtitle: `Switch to tab · ${match.tab.host || match.tab.url}` });
    // A command you named ("clear all", "new note", "tutorial") is row one,
    // ahead of a tab whose title starts the same way and of the web.
    const lead = !url && !tool && classifyIntent(text) !== "question" ? leadingCommand(text, this.rankedCommands(text)) : null;
    if (lead) rows.splice(match?.by === "title" ? 0 : rows.length, 0, { ...this.commandRow(lead.command, lead), lead: true });
    if (url) {
      if (!match) {
        const row = { key: `nav:${url}`, icon: "globe", title: shortcut ? shortcutTitle(target) : text,
          subtitle: shortcut ? "Website shortcut" : url, url, action: "Open", browser: true, run: () => this.openURL(url) };
        rows.push(row);
        const generation = this.generation;
        this.pageIcon(url).then(src => {
          if (!src || generation !== this.generation || !this.isOpen) return;
          row.image = src;
          this.paint();
        });
      }
    }
    if (!url) rows.push(this.webRow(text));
    return rows;
  }

  /** The inline answer for `text` (a sum, a conversion, a time, a colour),
   * shown large; Return copies it and keeps it in the calculator's history. */
  toolRow(text, { ans = null, chained = false } = {}) {
    if (!Services.prefs.getBoolPref(PREFS.tools, true)) return null;
    const random = n => { const bytes = new Uint8Array(n); this.win.crypto.getRandomValues(bytes); return bytes; };
    const tool = nativeTool(text, { random, rates: this.cachedRates(), ans });
    if (!tool) return null;
    if (tool.pending) return { key: `tool:${tool.tool}`, kind: "tool", icon: "calc", tool, title: tool.title, subtitle: tool.detail, inline: true, run: () => {} };
    // A chained calculation is remembered with the number it continued from.
    const expression = (chained && ans !== null ? text.replace(/\bans\b/gi, String(ans)) : text).replace(/^=\s*/, "");
    return { key: `tool:${tool.tool}`, kind: "tool", icon: "calc", tool, title: tool.title, expression,
      subtitle: chained ? `${expression} =` : tool.detail, noteExpression: CALCULATING_TOOLS.has(tool.tool) || tool.tool === "format" ? expression : null,
      action: "Copy", inline: true, copyText: tool.copy, run: () => {
        this.copy(tool.copy, tool.secret ? "Copied" : `Copied ${tool.copy}`);
        if (!this.private && CALCULATING_TOOLS.has(tool.tool)) {
          CalculatorHistory.add({ expression, answer: tool.title, copy: tool.copy });
        }
      } };
  }

  /** "=" (⌘K → Calculator): the answer as you type, and your recent
   * calculations below it. */
  calculatorQuery(text) {
    const expression = text.replace(/^=\s*/, "");
    const sections = [];
    // "+ 5" or "ans × 2" continues from the last answer.
    const chain = this.private ? { expression, ans: null, chained: false } : chainExpression(expression, CalculatorHistory.list());
    const tool = expression ? this.toolRow(chain.expression, chain) : null;
    if (tool) sections.push({ id: "best", title: "Answer", items: [tool] });
    const needle = expression.toLowerCase();
    const history = this.private ? [] : CalculatorHistory.list()
      .filter(entry => !needle || entry.expression.toLowerCase().includes(needle) || entry.answer.toLowerCase().includes(needle))
      .filter(entry => entry.expression.toLowerCase() !== needle).slice(0, 8);
    if (history.length) {
      sections.push({ id: "recent", title: "Recent calculations", items: history.map(entry => ({
        key: `calc:${entry.expression}`, kind: "calculation", icon: "calc", title: entry.answer, subtitle: `${entry.expression} =`,
        noteExpression: entry.expression, action: "Copy", inline: true, copyText: entry.copy, run: () => this.copy(entry.copy, `Copied ${entry.copy}`) })) });
    }
    if (expression) this.loadRates(expression);
    this.view = { sections, text, frozen: false, calculator: true };
    this.paint();
  }

  contextActions() {
    if (this.context?.kind !== "selection" || this.private) return [];
    const text = this.context.text?.trim();
    if (!text) return [];
    const short = text.length > 60 ? `${text.slice(0, 57)}…` : text;
    return [
      { key: "sel:search", icon: "search", title: "Search the web", subtitle: short, action: "Search", browser: true, run: () => this.webSearch(text.slice(0, 300)) },
      { key: "sel:copy", icon: "copy", title: "Copy as plain text", subtitle: short, action: "Copy", inline: true, run: () => this.copy(text, "Copied") },
    ];
  }

  tabRows(text = "", { includeSelected = false } = {}) {
    // From a container tab, that container's tabs come first.
    const here = this.containerHere();
    const ctx = tab => Number(tab.getAttribute("usercontextid")) || 0;
    return [...this.win.gBrowser.tabs]
      .filter(tab => !tab.hasAttribute("zen-empty-tab") && (includeSelected || !tab.selected) && !tab.closing)
      .sort((a, b) => here ? Number(ctx(b) === here) - Number(ctx(a) === here) : 0)
      .map(tab => {
        const url = lazy.tabURL(tab) ?? tab.linkedBrowser?.currentURI?.spec ?? "";
        const group = tab.group?.label;
        const image = tab.image && /^(data|https?|page-icon|moz-remote-image|chrome|resource):/.test(tab.image) ? tab.image : null;
        let host = "";
        try { host = /^https?:/.test(url) ? new URL(url).host.replace(/^www\./, "") : ""; } catch {}
        return { key: `tab:${tab.linkedPanel ?? url}`, kind: "tab", icon: "tab", image, title: tab.label, url, group, host, selected: tab.selected, tab,
          inCurrentContainer: !!here && ctx(tab) === here,
          subtitle: [group ? `Tab in ${group}` : "Open tab", host].filter(Boolean).join(" · "), action: "Switch to tab", lastUsed: tab.lastAccessed,
          closeTab: () => this.win.gBrowser.removeTab(tab, { animate: false }),
          run: () => { this.win.gBrowser.selectedTab = tab; } };
      });
  }

  limaRows(text, target, response) {
    const wanted = target === "notes" ? "note" : target === "files" ? "file" : target === "apps" ? "app" : null;
    const notesOn = target === "notes" || sourceOn("notes");
    const results = response.results
      .filter(r => ["note", "app", "file"].includes(r.source) && !obsoleteCapability(r.action.payload?.id))
      .filter(r => !wanted || r.source === wanted)
      .filter(r => notesOn || r.source !== "note");
    // An activity record of opening a note or chat repeats that note or chat.
    const notes = new Set(results.filter(r => r.source === "note").map(r => r.action.payload?.id));
    // A native tool answer in Best Match already gives the result.
    const answered = this.set?.best.some(row => row.kind === "tool");
    return results
      .filter(r => r.source !== "context" || !notes.has(r.action.payload?.noteId))
      .filter(r => !answered || r.action.type !== "copyText")
      .map(r => {
        const command = r.action.type === "runCapability";
        const source = SOURCE[r.source] ?? { kind: "other", icon: "search" };
        return { key: command ? `cap:${r.action.payload?.id}` : `lima:${r.key}`, kind: command ? "command" : source.kind, icon: command ? "bolt" : source.icon, title: r.title,
          // Apps show their own icon, as in the Dock.
          image: r.action.type === "openApp" && r.action.payload?.path ? macIcon(r.action.payload.path) : undefined,
          subtitle: r.subtitle, score: r.score, learned: r.learned, nativeKey: r.key, command, why: r.matched === "meaning" ? "meaning" : null,
          url: r.action.type === "openNote" ? `about:lima?note=${encodeURIComponent(r.action.payload.id)}` : undefined,
          highlights: r.source === "note" ? text.match(/[\p{L}\p{N}]+/gu) : null,
          action: r.action.type === "openApp" ? "Launch" : command ? "Run" : r.action.type === "copyText" ? "Copy" : "Open",
          run: () => this.runLima(r) };
      });
  }

  /** Notes changed in a time range ("notes yesterday"), matching any words left. */
  async notesInRange({ text, since, until, label }) {
    const notes = await lazy.LimaBridge.request("notes.list").catch(() => []);
    const words = likeTerms(text);
    return notes.filter(note => !note.trashed && !note.archived && ms(note.modifiedAt) >= since && ms(note.modifiedAt) < until)
      .filter(note => words.every(word => `${note.title ?? ""} ${note.preview ?? note.excerpt ?? ""}`.toLowerCase().includes(word)))
      .slice(0, 8).map(note => {
        const url = `about:lima?note=${encodeURIComponent(note.id)}`;
        // Scored as a strong match: the time phrase was the question.
        return { key: `note:${note.id}`, kind: "note", icon: note.kind === "canvas" ? "canvas" : "note", title: note.title || "Untitled", url,
          subtitle: `Note · edited ${label.toLowerCase()}`, score: 900, lastUsed: ms(note.modifiedAt), action: "Open",
          run: () => lazy.LimaTabs.openOrFocus(this.win, url) };
      });
  }

  /** Lima's find pill on the current page, already searching for `text`. */
  async findInPage(text) {
    this.close();
    const { LimaFind } = ChromeUtils.importESModule("resource://lima/LimaFind.sys.mjs");
    await LimaFind.open(this.win, { query: text });
  }

  /** Files by name, from Spotlight on this Mac. */
  async fileRows(text) {
    if (this.private || text.length < 2) return [];
    const files = await lazy.LimaBridge.request("files.search", { query: text, limit: 20 }).catch(() => []);
    return files.map(file => ({
      key: `file:${file.path}`, kind: "file", icon: file.directory ? "folder" : "file", title: file.name, image: macIcon(file.path),
      subtitle: file.path.replace(Services.dirsvc.get("Home", Ci.nsIFile).path, "~"), action: file.directory ? "Show" : "Open",
      run: () => {
        const local = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
        local.initWithPath(file.path);
        if (file.directory) { local.reveal(); return; }
        const url = Services.io.newFileURI(local).spec;
        if (/\.(?:pdf|png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i.test(file.path)) {
          return lazy.LimaTabs.openOrFocus(this.win, url);
        }
        if (/\.(?:md|markdown)$/i.test(file.path)) return lazy.LimaTabs.openOrFocus(this.win, `view-source:${url}`);
        local.launch();
      },
    }));
  }

  async webRows(text, limit) {
    const engine = await this.selectedEngine();
    if (!engine?.supportsResponseType?.("application/x-suggestions+json")) return [];
    this.suggester?.stop();
    this.suggester = new lazy.SearchSuggestionController();
    const result = await this.suggester.fetch({ searchString: text, inPrivateBrowsing: this.private, engine,
      maxLocalResults: 0, maxRemoteResults: Math.max(limit + 2, 6) });
    return (result?.remote ?? []).filter(entry => entry.value && entry.value.toLowerCase() !== text.toLowerCase())
      .map(entry => ({ key: `sugg:${entry.value}`, kind: "suggestion", icon: "search", title: entry.value, parts: suggestionParts(text, entry.value),
        action: "Search", browser: true, run: () => this.webSearch(entry.value) }));
  }

  async historyRows(text, { bookmarksOnly = false, limit = 12, since = null, until = null, label = null } = {}) {
    if (this.private) return [];
    const db = await lazy.PlacesUtils.promiseDBConnection();
    // Every word must appear, in the title or the address, in any order
    // ("lima github" finds "GitHub - lima"). Gecko refuses a LIKE followed by
    // anything but a binding, so each pattern is one.
    const terms = likeTerms(text);
    const params = { lima: "about:lima%" };
    const where = terms.map((term, i) => {
      params[`p${i}`] = `%${term.replace(/[\\%_]/g, c => `\\${c}`)}%`;
      return `(h.title LIKE :p${i} ESCAPE '\\' OR h.url LIKE :p${i} ESCAPE '\\')`;
    });
    // A time in the query ("yesterday", "last week"): visits in that range, newest first.
    const timed = Number.isFinite(since) && Number.isFinite(until);
    if (timed) { params.since = since * 1000; params.until = until * 1000; }
    const rows = await db.executeCached(
      `SELECT h.url, h.title, h.frecency, ${timed ? "MAX(v.visit_date)" : "h.last_visit_date"} AS last_visit_date,
              (SELECT 1 FROM moz_bookmarks b WHERE b.fk = h.id LIMIT 1) AS bookmarked
         FROM moz_places h ${timed ? "JOIN moz_historyvisits v ON v.place_id = h.id AND v.visit_date >= :since AND v.visit_date < :until" : ""}
        WHERE h.hidden = 0 AND h.url NOT LIKE :lima ${where.map(clause => `AND ${clause}`).join(" ")}
          ${bookmarksOnly ? "AND EXISTS (SELECT 1 FROM moz_bookmarks b WHERE b.fk = h.id)" : ""}
        ${timed ? "GROUP BY h.id ORDER BY last_visit_date DESC" : "ORDER BY bookmarked DESC, h.frecency DESC"} LIMIT ${Math.max(1, Math.min(50, limit))}`, params);
    return rows.map(row => {
      const url = row.getResultByName("url");
      const bookmarked = !!row.getResultByName("bookmarked");
      let host = url;
      try { host = new URL(url).host.replace(/^www\./, ""); } catch {}
      return { key: `hist:${url}`, kind: bookmarked ? "bookmark" : "history", icon: bookmarked ? "bookmark" : "history",
        title: row.getResultByName("title") || url, url, subtitle: `${label ? `Visited ${label.toLowerCase()}` : bookmarked ? "Bookmark" : "Recent website"} · ${host}`, action: "Visit", browser: true,
        frecency: row.getResultByName("frecency"), lastUsed: (row.getResultByName("last_visit_date") ?? 0) / 1000,
        run: () => this.openURL(url) };
    });
  }

  /** History whose titles have words near the typed ones in meaning
   * ("automobile" finds "Car insurance quotes"), from the Mac's word model
   * in the runtime. Empty until it's ready, and for short queries. */
  async relatedHistoryRows(text, { limit = 4 } = {}) {
    if (this.private || text.trim().length < 3 || navigationURL(text)) return [];
    const words = await lazy.LimaBridge.request("search.related", { query: text }).catch(() => []);
    if (!Array.isArray(words) || !words.length) return [];
    const lists = await Promise.all(words.slice(0, 6).map(word => this.historyRows(word, { limit: 3 }).catch(() => [])));
    const typed = likeTerms(text);
    return fuseRanks(lists).map(({ item }) => item)
      .filter(item => !typed.every(term => `${item.title} ${item.url}`.toLowerCase().includes(term)))
      .slice(0, limit)
      // Ranked by meaning, below every row that matches what you typed.
      .map(item => ({ ...item, key: `meaning:${item.url}`, score: 300, why: "meaning", subtitle: item.subtitle.split(" · ").pop() }));
  }

  /** Empty query, at most eight rows: commands that fit the selection, then
   * recent destinations (Settings can turn them off) and your pinned and
   * recent commands together. With a scope and no text, that scope's
   * recent items. */
  async empty(target, generation) {
    const recent = target || Services.prefs.getBoolPref(PREFS.recent, true);
    if (!target) {
      // Commands first, so the panel never paints empty while notes load.
      this.set.limit = EMPTY_ROWS;
      this.emptyCommands([]);
    }
    this.set.loading = !this.private && recent;
    this.paint();
    if (this.private || !recent) { this.set.loading = false; this.paint(); return; }
    // Recent destinations come only from the places Settings lets Search look.
    const tabs = target === "tabs" || (!target && sourceOn("tabs"))
      ? this.tabRows().filter(tab => /^(https?:|about:lima\?)/.test(tab.url)).map(tab => ({ ...tab, when: tab.lastUsed })) : [];
    let rows = [];
    try {
      if (target === "tabs") rows = tabs;
      else if (target === "history" || target === "bookmarks") rows = (await this.historyRows("", { bookmarksOnly: target === "bookmarks", limit: 8 }))
        .map(row => ({ ...row, when: row.lastUsed || Date.now() - 1000 }));
      else if (target === "files" || target === "page" || target === "web" || target === "apps" || target === "mcp") rows = [];
      else {
        const notes = target === "notes" || sourceOn("notes") ? await lazy.LimaBridge.request("notes.list").catch(() => []) : [];
        const open = url => () => lazy.LimaTabs.openOrFocus(this.win, url);
        const noteRows = notes.filter(n => !n.trashed && !n.archived).map(n => {
          const url = `about:lima?note=${encodeURIComponent(n.id)}`;
          return { key: `note:${n.id}`, kind: "note", icon: n.kind === "canvas" ? "canvas" : "note", title: n.title || "Untitled", url, when: ms(n.modifiedAt),
            subtitle: "Note", action: "Open", run: open(url) };
        });
        rows = target === "notes" ? noteRows : [...tabs, ...noteRows];

      }
    } catch {}
    if (generation !== this.generation) return;
    this.set.loading = false;
    if (target) this.set.local = recentDestinations(rows, INITIAL_LIMIT);
    else this.emptyCommands(recentDestinations(rows, EMPTY_ROWS));
    this.paint();
  }

  /** The empty panel's rows: what fits the selection, then destinations and
   * commands together (commands.sys.mjs emptyRows). */
  emptyCommands(destinations) {
    const { suggested, recent } = emptyRows({ commands: this.commandList({ settings: false }), destinations, context: this.pctx,
      recent: this.private ? [] : lazy.LimaCommands.recent(), pinned: lazy.LimaCommands.pinned(), limit: EMPTY_ROWS - this.contextActions().length });
    const kinds = contextKinds(this.pctx);
    const heading = kinds.has("image") ? "For this image" : kinds.has("text") ? "For the selection" : "For the selected tabs";
    this.set.titles = [suggested.length ? heading : "Suggested", "Recent"];
    this.set.setBest([...this.contextActions(), ...suggested.map(command => this.commandRow(command, { contextual: true }))], 4);
    this.set.local = recent.map(entry => entry.command ? this.commandRow(entry.command) : entry.destination);
  }

  // MARK: Reading List

  /** @reading (⌘K → Open Reading List): pages saved for later, then pages
   * you're partway through. Opening one keeps it; → offers Mark as Read. */
  async readingQuery(text, generation) {
    this.set.titles = ["Reading List", "Continue reading"];
    this.set.loading = true;
    this.paint();
    const { list, started } = this.private ? { list: [], started: [] } : await lazy.LimaReading.readingRows(text).catch(() => ({ list: [], started: [] }));
    if (!this.private) await lazy.LimaContainerRules.loadReadLater().catch(() => null);
    if (generation !== this.generation) return;
    const host = url => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } };
    const read = fraction => Number.isFinite(fraction) && fraction >= 0.05 ? ` · ${Math.round(fraction * 100)}% read` : "";
    this.set.loading = false;
    this.set.best = list.slice(0, 30).map(item => ({ key: `read:${item.guid}`, kind: "bookmark", icon: "bookmark", title: item.title, url: item.url, browser: true,
      subtitle: `${host(item.url)}${read(item.fraction)}${item.offline ? " · saved for offline" : ""}`, action: "Open", reading: item,
      // No connection: the copy Read Later kept.
      run: () => { if (item.offline && !lazy.LimaReading.online()) { this.close(); lazy.LimaReading.open(this.win, item.url); }
        else this.openURL(item.url, null, { userContextId: lazy.LimaContainerRules.readLaterContainer(item.url) || this.containerHere() }); } }));
    this.set.local = started.map(item => ({ key: `started:${item.url}`, kind: "history", icon: "history", title: item.title, url: item.url, browser: true,
      subtitle: `${host(item.url)}${read(item.fraction)}`, action: "Open", run: () => this.openURL(item.url) }));
    if (!list.length && !started.length) {
      // Empty: offer to save the page you're on, the one useful thing ↩ can do.
      const tab = this.win.gBrowser?.selectedTab;
      const url = tab?.linkedBrowser?.currentURI?.spec ?? "";
      this.set.best = !text && !this.private && /^https?:/.test(url)
        ? [{ key: "read:save", icon: "bookmark", title: `Read “${tab.label || host(url)}” Later`, subtitle: "Your Reading List is empty. This saves the page and closes the tab.",
          action: "Read Later", inline: true, run: async () => {
            this.close();
            try { await lazy.LimaReading.readLater(this.win, tab); } catch (error) { console.error("[lima] read later", error); }
          } }]
        : [{ key: "read:empty", icon: "bookmark", title: text ? "Nothing in your Reading List matches" : "Your Reading List is empty",
          subtitle: "⌘K → Read Later, or right-click a page, saves it here and closes the tab", inline: true, info: true, run: () => {} }];
    }
    this.paint();
  }

  // MARK: Undo history

  /** @undo ("undo" in Lima Search): the last 20 things Lima did, newest
   * first, each with its own Undo: toasts' actions (LimaUndoHistory) and
   * what connected apps changed in notes and canvases (their activity log). */
  async undoQuery(text, generation) {
    this.set.titles = ["Undo history"];
    this.set.loading = true;
    this.paint();
    const own = lazy.LimaUndoHistory.list({ isPrivate: this.private });
    const apps = this.private ? [] : await lazy.LimaBridge.request("mcp.access.activity", { kind: "create", since: Date.now() - 7 * 86_400_000 })
      .then(list => (Array.isArray(list) ? list : []).filter(entry => entry.result === "done" && (entry.canUndo || entry.undoneAt)))
      .catch(() => []);
    if (generation !== this.generation) return;
    const needle = text.toLowerCase();
    const rows = [
      ...own.map(entry => ({ key: `undo:${entry.id}`, title: entry.title, detail: entry.detail, at: entry.at, done: entry.done,
        undo: () => lazy.LimaUndoHistory.undo(entry.id) })),
      ...apps.map(entry => ({ key: `undo:mcp:${entry.id}`, title: entry.detail || `${entry.tool.replace(/_/g, " ")} ${entry.target}`.trim(),
        detail: "By a connected app", at: entry.at, done: !!entry.undoneAt,
        undo: () => lazy.LimaBridge.request("mcp.access.undo", { id: entry.id }) })),
    ].filter(row => !needle || `${row.title} ${row.detail}`.toLowerCase().includes(needle))
      .sort((a, b) => b.at - a.at).slice(0, lazy.LimaUndoHistory.LIMIT);
    this.set.loading = false;
    this.set.limit = lazy.LimaUndoHistory.LIMIT;
    this.set.expand();
    this.set.setBest([]);
    this.set.local = rows.map(row => ({ key: row.key, kind: "undo", icon: row.done ? "check" : "undo", title: row.title,
      subtitle: [row.done ? "Undone" : null, row.detail || null].filter(Boolean).join(" · "), when: row.at,
      action: row.done ? "Undone" : "Undo", info: row.done, inline: true, run: async () => {
        if (row.done) return;
        try {
          await row.undo();
          this.flash(`Undone: ${row.title}`);
        } catch (error) { this.setStatus("bad", "Couldn't undo", friendlyError(error)); }
        this.query();
      } }));
    if (!rows.length) {
      this.set.local = [{ key: "undo:empty", icon: "undo", title: text ? "Nothing in the undo history matches" : "Nothing to undo yet",
        subtitle: "Clear All, Cleanup, moves and changes connected apps make show here, each with Undo", inline: true, info: true, run: () => {} }];
    }
    this.paint();
  }

  // MARK: Clipboard

  /** @clipboard (⌃⌘V): what you copied, newest first, pinned on top. */
  async clipboardQuery(text, generation) {
    const kinds = [[null, "All"], ["text", "Text"], ["link", "Links"], ["image", "Images"], ["code", "Code"]];
    this.scopeHint.hidden = false;
    this.scopeHint.replaceChildren(...kinds.map(([kind, label]) => el(this.doc, "button", { type: "button", class: "lima-s-hint-scope",
      "aria-pressed": String((this.clipKind ?? null) === kind), onmousedown: event => event.preventDefault(),
      onclick: () => { this.clipKind = kind; this.selectedKey = null; this.query(); } }, label)),
    el(this.doc, "span", { class: "lima-s-hint-key" }, el(this.doc, "kbd", { text: "→" }), " Pin, plain text, delete"));
    this.set.titles = ["Clipboard"];
    this.set.loading = true;
    this.paint();
    let entries = [];
    let enabled = true;
    try {
      const settings = await lazy.LimaBridge.request("clipboard.settings", {});
      enabled = settings?.enabled === true;
      if (enabled) entries = await lazy.LimaBridge.request("clipboard.list", { query: text, ...(this.clipKind ? { kind: this.clipKind } : {}), limit: 60 });
    } catch {}
    if (generation !== this.generation) return;
    this.set.loading = false;
    if (!enabled) {
      this.set.setBest([{ key: "clip:enable", icon: "copy", title: "Turn on clipboard history", subtitle: "Keeps what you copy on this Mac, encrypted, for 7 days. Passwords are never kept.",
        action: "Open settings", run: () => lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=integrations&section=search") }]);
      this.paint();
      return;
    }
    const icon = { text: "paragraph", link: "link", image: "image", file: "file", color: "web", code: "terminal" };
    this.set.setBest(entries.map(entry => {
      const first = entry.text.split("\n").find(line => line.trim())?.trim() ?? entry.text;
      return { key: `clip:${entry.id}`, kind: "clip", clip: entry, icon: icon[entry.kind] ?? "copy",
        image: entry.kind === "image" && entry.image ? `data:image/png;base64,${entry.image}` : undefined,
        title: entry.kind === "image" ? "Image" : first.length > 120 ? `${first.slice(0, 117)}…` : first,
        subtitle: [entry.pinned ? "Pinned" : null, entry.app || null, ago(entry.at)].filter(Boolean).join(" · "),
        swatch: entry.kind === "color" ? entry.text.trim() : undefined, copyText: entry.kind === "image" ? undefined : entry.text,
        action: this.summoned ? "Paste" : "Copy", run: () => this.useClip(entry) };
    }));
    if (!entries.length) this.set.setBest([]);
    this.paint();
  }

  /** ↩ on a clipboard item: pasted into the app you came from (⌃⌘V), or
   * copied (inside Lima). */
  async useClip(entry, { plain = false } = {}) {
    if (this.summoned) {
      const result = await lazy.LimaBridge.request("clipboard.paste", { id: entry.id, plain });
      if (!result?.pasted) this.notify("Copied. Press ⌘V to paste it.");
      return;
    }
    await lazy.LimaBridge.request("clipboard.copy", { id: entry.id, plain });
    this.notify(plain ? "Copied as plain text" : "Copied");
  }

  clipActions(item) {
    const entry = item.clip;
    return [
      { key: "act:paste", icon: "copy", title: this.summoned ? "Paste" : "Copy", action: "Use", run: () => this.useClip(entry) },
      entry.kind !== "image" ? { key: "act:plain", icon: "paragraph", title: this.summoned ? "Paste as plain text" : "Copy as plain text", action: "Use", run: () => this.useClip(entry, { plain: true }) } : null,
      { key: "act:pin", icon: "star", title: entry.pinned ? "Unpin" : "Pin", action: entry.pinned ? "Unpin" : "Pin", inline: true,
        run: async () => { await lazy.LimaBridge.request("clipboard.pin", { id: entry.id, pinned: !entry.pinned }); this.actionsFor = null; this.query(); } },
      entry.kind !== "image" && lazy.transformsFor(entry.text).length ? { key: "act:transform", icon: "paragraph",
        title: this.summoned ? "Paste as…" : "Copy as…", action: "Choose", run: () => this.transformClip(item) } : null,
      entry.kind !== "image" ? { key: "act:note", icon: "note", title: "Save to note", action: "Save", run: async () => {
        const note = await lazy.LimaBridge.request("notes.create", { title: entry.text.split("\n")[0].slice(0, 60) || "Clipboard", markdown: entry.kind === "code" ? `\`\`\`\n${entry.text}\n\`\`\`` : entry.text });
        lazy.LimaTabs.openOrFocus(this.win, `about:lima?note=${encodeURIComponent(note.id)}`);
      } } : null,
      // The formatter's tools that suit what you copied (JSON, a link, CSV…).
      ...(entry.kind !== "image" && entry.text ? lazy.suggestedCommands(entry.text, 3) : []).map(id => lazy.LimaCommands.get(id)).filter(Boolean).map(command => ({
        key: `act:fmt:${command.id}`, icon: command.icon, title: command.title, action: "Run", inline: true,
        run: () => { this.actionsFor = null; this.pctx = { url: null, text: entry.text }; return this.runCommand(command); } })),
      { key: "act:delete", icon: "trash", title: "Delete from history", action: "Delete", inline: true,
        run: async () => { await lazy.LimaBridge.request("clipboard.delete", { id: entry.id }); this.actionsFor = null; this.query(); } },
    ].filter(Boolean);
  }

  /** Copy as…: the clip transformed (case, lines, JSON, links, encodings),
   * each with a preview of the result. Copies it; summoned from another
   * app, it's ready to paste with ⌘V. */
  transformClip(item) {
    const doc = this.doc;
    const actions = lazy.transformsFor(item.clip.text).map(transform => ({
      key: `act:t:${transform.id}`, icon: "paragraph", title: transform.title, subtitle: transform.text.replace(/\s+/g, " ").slice(0, 90),
      action: "Copy", run: () => {
        Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(transform.text);
        this.notify(this.summoned ? "Copied. Press ⌘V to paste it." : `Copied: ${transform.title}`);
      },
    }));
    this.actionsFor = { item, actions };
    this.selectedKey = actions[0]?.key;
    this.results.replaceChildren(el(doc, "div", { class: "lima-s-section" }, actions.map((action, index) => this.row(action, index))));
    this.items = actions;
    this.markSelection();
    this.paintFoot();
  }

  /** Space on an empty query: the selected item in full. */
  previewClip(item) {
    const doc = this.doc;
    const entry = item.clip;
    const body = entry.kind === "image" && entry.image ? el(doc, "img", { class: "lima-s-clip-image", src: `data:image/png;base64,${entry.image}`, alt: "Copied image" })
      : el(doc, "pre", { class: "lima-s-clip-text", text: entry.text.slice(0, 20000) });
    this.actionsFor = { item, actions: this.clipActions(item) };
    this.selectedKey = this.actionsFor.actions[0].key;
    this.results.replaceChildren(el(doc, "div", { class: "lima-s-clip-preview" }, body),
      el(doc, "div", { class: "lima-s-section" }, this.actionsFor.actions.map((action, index) => this.row(action, index))));
    this.items = this.actionsFor.actions;
    this.markSelection();
    this.paintFoot();
  }

  // MARK: Commands

  /** What run() receives: the window, the context commands rank by, and helpers. */
  commandContext() {
    return { win: this.win, context: this.pctx ?? null, isPrivate: this.private, rates: this.cachedRates(),
      close: () => this.close({ restoreFocus: false }),
      openSearch: (target, text = "") => this.win.setTimeout(() => LimaSearchPanel.open(this.win, text, { target }), 0) };
  }

  /** Settings as rows Lima Search can rank. */
  settingCommands() {
    // Settings rank below commands that match as well: "tab" finds tab
    // actions first, "tab previews" still finds its switch.
    return SETTINGS.map(setting => ({ ...setting, id: `setting:${setting.id}`, group: "Settings", contexts: [], setting, weight: -25, run: () => {} }));
  }

  /** Registered commands plus settings (settings only while typing). */
  commandList({ settings = true, mcpOnly = false } = {}) {
    const ctx = this.commandContext();
    const commands = lazy.LimaCommands.list(ctx).filter(command => !mcpOnly || command.mcp || command.id === "mcp");
    return settings && !mcpOnly ? [...commands, ...this.settingCommands()] : commands;
  }

  settingValue(setting) {
    const prefs = Services.prefs;
    // Firefox's and Zen's settings say their preference's type (browser-settings.sys.mjs).
    if (setting.prefType) return readBrowserSetting(prefs, setting);
    if (setting.type === "bool") return prefs.getBoolPref(setting.pref, setting.default);
    if (typeof setting.default === "number") return prefs.getIntPref(setting.pref, setting.default);
    return prefs.getStringPref(setting.pref, setting.default);
  }

  writeSetting(setting, value) {
    if (setting.prefType) { writeBrowserSetting(Services.prefs, setting, value); return; }
    if (setting.type === "bool") Services.prefs.setBoolPref(setting.pref, value === true);
    else if (typeof setting.default === "number") {
      const number = Math.round(Number(value));
      if (!Number.isFinite(number)) throw new Error("Enter a number.");
      Services.prefs.setIntPref(setting.pref, Math.max(setting.min ?? number, Math.min(setting.max ?? number, number)));
    } else Services.prefs.setStringPref(setting.pref, String(value));
  }

  commandRow(command, { score = 1, alias = null, contextual = false } = {}) {
    if (command.setting) {
      const setting = command.setting;
      const value = this.settingValue(setting);
      return { key: `set:${setting.id}`, kind: "setting", icon: "sliders", title: setting.title, subtitle: setting.description, setting,
        toggle: setting.type === "bool" ? value : undefined, valueLabel: setting.type === "bool" ? null : settingLabel(setting, value),
        action: setting.type === "bool" ? (value ? "Turn Off" : "Turn On") : "Change", inline: true, relevance: score, run: () => this.runSetting(setting) };
    }
    const description = command.description ?? "";
    return { key: command.id.startsWith("mcp:") ? command.id : `cmd:${command.id}`, kind: "command", icon: command.icon ?? "bolt",
      title: command.title, suffix: command.suffix, subtitle: alias && !description.toLowerCase().includes(alias) ? `“${alias}” · ${description}` : description,
      shortcut: command.shortcut || null, cmd: command, contextual, relevance: Math.min(100, score + (contextual ? 12 : 0)),
      action: command.form && !command.quick ? "Open" : "Run", command: true, inline: true, run: () => this.runCommand(command) };
  }

  /** Every command and setting for `text`, best first: the selection,
   * pins, recent use and what you chose before add weight. Worked out once
   * per query (Best Match and the list share it). */
  rankedCommands(text) {
    if (this.ranked?.text === text) return this.ranked.rows;
    const rows = rankCommands(text, { commands: this.commandList(), context: this.pctx, threshold: 45,
      recent: this.private ? [] : lazy.LimaCommands.recent(), pinned: lazy.LimaCommands.pinned(), learned: this.learnedCommands(text) });
    this.ranked = { text, rows };
    return rows;
  }

  /** Commands, settings and this site's settings ("meet camera") as rows
   * that rank with tabs, history and notes in one list. */
  commandRows(text) {
    if (!text) return [];
    const rows = this.rankedCommands(text).slice(0, 8).map(entry => this.commandRow(entry.command, entry));
    const site = lazy.LimaSiteSettings.commands(this.win, text, { onLater: () => {
      if (this.isOpen && !this.view && !this.expanded && !this.set?.frozen && this.text() === text) this.query();
    } }).map(command => ({ ...this.commandRow(command), kind: "setting", valueLabel: command.valueLabel ?? null, relevance: 90 }));
    return [...site, ...rows];
  }

  /** ">" (and @mcp): every command, ranked; pinned, recent and fitting ones
   * first when nothing is typed. */
  commandsQuery(text, { mcpOnly = false } = {}) {
    const commands = this.commandList({ settings: !!text, mcpOnly });
    const recent = this.private ? [] : lazy.LimaCommands.recent();
    const pinned = lazy.LimaCommands.pinned();
    let sections;
    if (!text) {
      sections = emptySections({ commands, context: this.pctx, recent, pinned }).map(section => ({ ...section,
        items: section.items.map(command => this.commandRow(command, { contextual: section.id === "context" })) }));
    } else {
      const rows = rankCommands(text, { commands, context: this.pctx, recent, pinned, learned: this.learnedCommands(text, { mcpOnly }) })
        .map(entry => this.commandRow(entry.command, entry));
      sections = rows.length ? [{ id: "commands", title: "Commands", items: rows }] : [];
      // "meet camera", "site settings": that site's permissions, first.
      if (!mcpOnly) {
        const site = lazy.LimaSiteSettings.commands(this.win, text, { onLater: () => {
          if (this.isOpen && this.view && !this.expanded && this.text() === text) this.commandsQuery(text, { mcpOnly });
        } }).map(command => ({ ...this.commandRow(command), valueLabel: command.valueLabel ?? null }));
        if (site.length) sections.unshift({ id: "site", title: "Site settings", items: site });
      }
    }
    if (mcpOnly && !text && !commands.some(command => command.mcp)) {
      sections = [{ id: "commands", title: "Connections", items: commands.map(command => ({ ...this.commandRow(command),
        subtitle: "Connect GitHub, Linear, Notion and other apps to use their tools here" })) }];
    }
    // Once the selection moved, rows keep their places: new ones append.
    if (this.view?.frozen && this.view.text === text) {
      const fresh = new Map(sections.flatMap(section => section.items).map(item => [item.key, item]));
      const kept = this.view.sections.map(section => ({ ...section, items: section.items.filter(item => fresh.has(item.key)).map(item => fresh.get(item.key)) }));
      const shown = new Set(kept.flatMap(section => section.items.map(item => item.key)));
      const added = [...fresh.values()].filter(item => !shown.has(item.key));
      if (added.length) {
        if (kept.length) kept.at(-1).items.push(...added);
        else kept.push({ id: "commands", title: "Commands", items: added });
      }
      sections = kept.filter(section => section.items.length);
    }
    this.view = { sections, text, frozen: this.view?.frozen && this.view.text === text, mcpOnly };
    this.paint();
  }

  /** Ranks again when commands change (an MCP catalog arrives). */
  watchCommands() {
    if (this.unwatchCommands) return;
    this.unwatchCommands = lazy.LimaCommands.onChange(() => {
      this.win.clearTimeout(this.commandsTimer);
      this.ranked = null;
      this.commandsTimer = this.win.setTimeout(() => {
        if (this.isOpen && this.view && !this.view.calculator && !this.expanded) this.commandsQuery(this.text(), { mcpOnly: this.view.mcpOnly });
      }, 40);
    });
    this.win.addEventListener("unload", () => this.unwatchCommands(), { once: true });
  }

  /** The selection, the image under the pointer and the selected tabs, for
   * ranking commands. Arrives a moment after the panel opens. */
  async gatherContext(generation) {
    const gBrowser = this.win.gBrowser;
    const tab = gBrowser.selectedTab;
    const url = gBrowser.selectedBrowser?.currentURI?.spec ?? "";
    const group = tab.group && !tab.group.isZenFolder && !tab.group.hasAttribute?.("split-view-group") ? tab.group.label : null;
    const base = { url, tabs: gBrowser.selectedTabs?.length ?? 1, group };
    this.pctx = base;
    if (base.tabs > 1 || group) {
      this.paintContextChip();
      this.contextArrived();
    }
    const notes = /^about:lima(?:$|[?#])/.test(url);
    if (!/^https?:/.test(url) && !notes) return;
    const actor = gBrowser.selectedBrowser.browsingContext?.currentWindowGlobal?.getActor(notes ? "Lima" : "LimaPage");
    const page = await Promise.race([actor?.sendQuery("palette:context").catch(() => null), new Promise(resolve => this.win.setTimeout(resolve, 200))]);
    if (generation !== this.openGeneration || !this.isOpen || !page) return;
    this.pctx = { ...base, text: this.private ? "" : page.text ?? "", image: page.image ?? null };
    this.paintContextChip();
    // Only a selection or an image changes what fits; a plain page adds nothing.
    if (this.pctx.text?.trim() || this.pctx.image) this.contextArrived();
  }

  /** The context changed what fits: rank again, unless you've started
   * choosing (the rows you see stay put). */
  contextArrived() {
    this.ranked = null;
    if (!this.isOpen || this.expanded || this.actionsFor) return;
    if (this.view && !this.view.calculator) this.commandsQuery(this.text(), { mcpOnly: this.view.mcpOnly });
    else if (!this.view && !this.set?.frozen) this.query();
  }

  /** Names the context commands rank by, with one-click removal. A chip
   * for a page (setContext) wins: it's what was asked for. */
  paintContextChip() {
    const doc = this.doc;
    const context = this.pctx;
    if (this.context) return;
    const text = context?.text?.trim();
    const what = context?.image ? ["image", "Image under the pointer", decodeURIComponent(context.image.split("/").pop()?.split("?")[0] || context.image)]
      : text ? ["paragraph", "Selected text", text.length > 60 ? `${text.slice(0, 57)}…` : text]
        : (context?.tabs ?? 1) > 1 ? ["tab", "Selected tabs", `${context.tabs} tabs`] : null;
    this.contextChip.hidden = !what;
    if (!what) { this.contextChip.replaceChildren(); return; }
    this.contextChip.replaceChildren(glyph(doc, what[0]), el(doc, "span", { text: what[1] }), el(doc, "strong", { text: what[2] }),
      el(doc, "button", { class: "lima-s-chip-remove", title: "Don't use", "aria-label": `Don't use the ${what[1].toLowerCase()}`,
        onmousedown: event => event.preventDefault(),
        onclick: () => { this.pctx = { url: this.pctx?.url }; this.ranked = null; this.paintContextChip(); this.input.focus(); this.query(); } }, "×"));
  }

  /** Runs a command: asks first when it needs confirmation, opens its form
   * when it needs input, otherwise runs it. */
  async runCommand(command, { values = null } = {}) {
    if (!values) this.commandQuery = this.text() || null;
    if (command.confirm && this.confirming?.id !== command.id) {
      const question = command.confirm(this.commandContext());
      if (!question) return this.flash("Nothing to do");
      this.confirming = command;
      this.setStatus("ask", question, "Press ↩ again to confirm.",
        this.button("Confirm", () => this.runCommand(command), true), this.button("Cancel", () => { this.confirming = null; this.clearStatus(); this.input.focus(); }));
      return;
    }
    this.confirming = null;
    this.clearStatus();
    if (command.form && !values) {
      const schema = await this.schemaFor(command);
      if (schema && Object.keys(schema.properties ?? {}).length) {
        if (!command.quick) return this.openForm(command, schema);
        values = { ...defaultValues(schema), ...pruneValues(command.defaults?.(this.commandContext()) ?? {}) };
      }
    }
    return this.execute(command, values ?? pruneValues(command.defaults?.(this.commandContext()) ?? {}));
  }

  async schemaFor(command) {
    return typeof command.form === "function" ? await command.form(this.commandContext()) : command.form;
  }

  keyFor(command) { return command.id.startsWith("mcp:") ? command.id : `cmd:${command.id}`; }

  /** The form, expanded in place under its row, defaults filled. */
  openForm(command, schema, values = null, key = this.keyFor(command)) {
    const doc = this.doc;
    const ctx = this.commandContext();
    const pickFile = command.pickFile ? () => command.pickFile(ctx) : field => this.pickFile(field);
    const form = buildSchemaForm(doc, schema, { values: values ?? pruneValues(command.defaults?.(ctx) ?? {}), pickFile, idPrefix: "lima-s-form" });
    const message = el(doc, "div", { class: "lima-s-inline-status", role: "status", hidden: true });
    const node = el(doc, "div", { class: "lima-s-inline", role: "group", "aria-label": command.title }, form.node, message);
    node.addEventListener("keydown", event => this.onFormKey(event));
    this.view && (this.view.frozen = true);
    this.set?.freeze?.();
    this.expanded = { key, command, schema, form, node, message };
    this.selectedKey = key;
    this.paint();
    form.focus();
    this.paintFoot();
  }

  onFormKey(event) {
    const expanded = this.expanded;
    if (!expanded) return;
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.isComposing) {
      if (event.target.localName === "button" || event.target.localName === "summary") return;
      event.preventDefault();
      event.stopPropagation();
      if (expanded.form && event.metaKey) return this.openFull(expanded.command, expanded.form.read());
      if (expanded.form) this.submitForm();
    } else if (event.key === "c" && event.metaKey && expanded.result && !this.doc.getSelection?.()?.toString()) {
      event.preventDefault();
      this.copyResult();
    }
  }

  async submitForm() {
    const { form, command, setting } = this.expanded ?? {};
    if (!form || this.running) return;
    if (!form.check()) return;
    const values = form.read();
    if (setting) {
      try { this.writeSetting(setting, values.value); } catch (error) { return this.inlineError(error); }
      this.collapse();
      this.flash(`${setting.title}: ${settingLabel(setting, this.settingValue(setting))}`);
      return;
    }
    return this.execute(command, values);
  }

  /** ⌘↩: the full panel or tool, with what's been entered so far. */
  openFull(command, values = {}) {
    const ctx = this.commandContext();
    if (command.setting) {
      this.close({ restoreFocus: false });
      return lazy.LimaTabs.openOrFocus(this.win, `about:lima?view=integrations&section=${command.setting.section}&setting=${encodeURIComponent(command.setting.id)}`);
    }
    if (!command.openFull) return command.form ? this.runCommand(command) : null;
    this.close({ restoreFocus: false });
    return command.openFull(ctx, values);
  }

  inlineError(error) {
    if (this.expanded?.message) {
      this.expanded.message.hidden = false;
      this.expanded.message.dataset.tone = "bad";
      this.expanded.message.textContent = friendlyError(error);
    } else this.setStatus("bad", "Command failed", friendlyError(error));
  }

  /** What you chose after typing `text` before (on-device learning, when
   * it's on): boosts for that text, or {} while they're on their way (the
   * list ranks again when they arrive, if they change anything). */
  learnedCommands(text, { mcpOnly = false } = {}) {
    if (this.private || !text || !lazy.LimaLearning.enabled()) return {};
    if (this.commandLearning?.text === text) return this.commandLearning.boosts;
    this.commandLearning = { text, boosts: {} };
    lazy.LimaLearning.commandBoosts(this.win, text).then(boosts => {
      if (this.commandLearning?.text !== text) return;
      this.commandLearning.boosts = boosts;
      if (!Object.keys(boosts).length || !this.isOpen || this.expanded || this.text() !== text) return;
      this.ranked = null;
      if (this.view && (this.target === "commands" || this.target === "mcp")) this.commandsQuery(text, { mcpOnly });
      else if (!this.view && !this.set?.frozen) this.query();
    });
    return {};
  }

  /** Runs `command` with `values` and shows what came back. */
  async execute(command, values) {
    if (this.running) return;
    this.running = true;
    const ctx = this.commandContext();
    const key = this.keyFor(command);
    if (this.expanded?.message) { this.expanded.message.hidden = false; delete this.expanded.message.dataset.tone; this.expanded.message.textContent = "Running…"; }
    else this.spinner.hidden = false;
    let result;
    try {
      result = await lazy.LimaHangWatch.track(command.id, () => command.run(ctx, values ?? {}), { win: this.win });
      // Teach Lima listens for the commands you run (LimaAutomations).
      if (!this.private) Services.obs.notifyObservers(this.win, "lima-command-ran", command.id);
      if (!this.private && !command.mcp && !command.transient) {
        lazy.LimaCommands.remember(command.id);
        // What you typed for it teaches ⌘K's ranking (on-device learning, when on).
        if (this.commandQuery) lazy.LimaLearning.choseCommand(this.win, this.commandQuery, command);
      }
    } catch (error) {
      dump(`[lima] command ${command.id} failed: ${error?.message ?? error}\n`);
      this.running = false;
      this.spinner.hidden = true;
      if (!this.isOpen) return this.notify(friendlyError(error), "bad");
      return this.inlineError(error);
    }
    this.running = false;
    this.spinner.hidden = true;
    if (result?.keepOpen) return result;
    if (!result || result.notice) {
      if (this.isOpen) this.close({ restoreFocus: false });
      if (result?.notice) this.notify(result.notice, "ok", result.undo);
      return result;
    }
    this.showResult(command, result, values, key);
    return result;
  }

  /** A result in place of the form: text, a table or an image, with Copy,
   * Save to Notebook and (when it can be undone) Undo. */
  showResult(command, result, values, key) {
    const doc = this.doc;
    if (!this.isOpen) { this.applyTheme(); this.scrim.hidden = false; }
    const copyText = result.copyText ?? result.text ?? (result.table ? [result.table.columns, ...result.table.rows].map(row => row.join("\t")).join("\n") : null);
    let body;
    if (result.image) body = el(doc, "img", { class: "lima-s-result-image", src: result.image, alt: result.title ?? "Result" });
    else if (result.tree !== undefined) body = el(doc, "div", { class: "lima-s-result-tree", tabindex: "0" }, jsonTree(doc, result.tree));
    else if (result.diff) {
      body = el(doc, "pre", { class: "lima-s-result-text code lima-s-result-diff", tabindex: "0" }, result.diff.slice(0, 5000).map(line =>
        el(doc, "span", { class: `lima-s-diff-${line.op}`, text: `${line.op === "add" ? "+" : line.op === "remove" ? "−" : " "} ${line.text}\n` })));
    } else if (result.table) {
      const rows = result.table.rows.slice(0, 2000).map(row => el(doc, "tr", { "data-search": row.join(" ").toLowerCase() }, row.map(cell => el(doc, "td", { text: cell }))));
      const table = el(doc, "div", { class: "lima-s-result-table" }, el(doc, "table", {},
        el(doc, "thead", {}, el(doc, "tr", {}, result.table.columns.map(column => el(doc, "th", { text: column })))),
        el(doc, "tbody", {}, rows)));
      // A long table (a CSV file, regex matches) gets a filter.
      body = result.table.rows.length > 8 ? el(doc, "div", { class: "lima-s-result-filtered" },
        el(doc, "input", { type: "search", class: "lima-s-result-filter", placeholder: `Filter ${result.table.rows.length.toLocaleString()} rows`, "aria-label": "Filter rows",
          oninput: event => { const needle = event.target.value.trim().toLowerCase(); for (const row of rows) row.hidden = !!needle && !row.dataset.search.includes(needle); } }),
        table) : table;
    } else body = el(doc, "pre", { class: `lima-s-result-text${result.code ? " code" : ""}`, tabindex: "0", text: String(result.text ?? "").slice(0, 100000) });
    const message = el(doc, "div", { class: "lima-s-inline-status", role: "status", hidden: true });
    const actions = el(doc, "div", { class: "lima-s-result-actions" },
      copyText ? this.button("Copy", () => this.copyResult(), true) : null,
      result.notebook === false || this.private ? null : this.button("Save to Notebook", async () => {
        try {
          const markdown = result.image ? `![${result.title ?? command.title}](${result.image})` : result.table
            ? [`| ${result.table.columns.join(" | ")} |`, `| ${result.table.columns.map(() => "---").join(" | ")} |`,
              ...result.table.rows.map(row => `| ${row.map(cell => String(cell).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`)].join("\n")
            : result.code ? `\`\`\`\n${result.text}\n\`\`\`` : String(result.text);
          await lazy.LimaCommands.saveToNotebook(this.win, `${command.title}${command.suffix ? ` · ${command.suffix}` : ""}`, markdown);
          this.flash("Saved to Notebook");
        } catch (error) { this.inlineError(error); }
      }),
      ...(result.actions ?? []).map(([label, run]) => this.button(label, () => { try { run(); } catch (error) { this.inlineError(error); } })),
      result.undo ? this.button("Undo", async () => {
        try { await result.undo(); this.collapse(); this.flash("Undone"); } catch (error) { this.inlineError(error); }
      }) : null,
      command.form ? this.button("Options", async () => this.openForm(command, await this.schemaFor(command), values, key)) : null);
    const node = el(doc, "div", { class: "lima-s-inline lima-s-result", role: "group", "aria-label": `${command.title} result` },
      result.title ? el(doc, "div", { class: "lima-s-result-title", text: result.title }) : null, body, actions, message);
    node.addEventListener("keydown", event => this.onFormKey(event));
    if (this.view) this.view.frozen = true;
    else this.set?.freeze();
    this.expanded = { key, command, result, node, message, copyText };
    this.selectedKey = key;
    this.paint();
    (actions.querySelector("button") ?? body).focus();
    this.paintFoot();
  }

  copyResult() {
    const text = this.expanded?.copyText;
    if (!text) return;
    this.copy(text, this.expanded.result?.secret ? "Copied" : "Copied");
  }

  /** Folds the form or result back into its row. */
  collapse() {
    if (!this.expanded) return;
    this.expanded = null;
    this.paint();
    this.input.focus();
    this.paintFoot();
  }

  /** A setting's row: switches flip in place; choices and numbers open a
   * one-field form. */
  runSetting(setting) {
    if (setting.type === "bool") {
      const value = !this.settingValue(setting);
      this.writeSetting(setting, value);
      if (this.view) this.view.sections = this.view.sections.map(section => ({ ...section,
        items: section.items.map(item => item.key === `set:${setting.id}` ? this.commandRow({ setting }) : item) }));
      if (this.set) for (const list of [this.set.best, this.set.local, this.set.pool]) {
        for (let index = 0; index < list.length; index++) if (list[index].key === `set:${setting.id}`) list[index] = { ...list[index], ...this.commandRow({ setting }) };
      }
      this.paint();
      this.flash(`${setting.title} ${value ? "on" : "off"}`);
      return;
    }
    const schema = settingSchema(setting);
    this.openForm({ id: `setting:${setting.id}`, title: setting.title, setting }, schema, { value: this.settingValue(setting) }, `set:${setting.id}`);
    this.expanded.setting = setting;
  }

  pickFile(field) {
    const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    picker.init(this.win.browsingContext, `Choose ${field.label.toLowerCase()}`, Ci.nsIFilePicker.modeOpen);
    return new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null)));
  }

  /** Currency rates (European Central Bank, per euro), at most a day old.
   * Fetched only when a query reads as money, never in private windows,
   * and only while search suggestions may use the network. */
  cachedRates() {
    try {
      const saved = JSON.parse(Services.prefs.getStringPref(PREFS.rates, "null"));
      return saved?.rates ? saved : null;
    } catch { return null; }
  }

  loadRates(text) {
    const saved = this.cachedRates();
    if (this.private || this.ratesLoading || !looksLikeCurrency(text) || !Services.prefs.getBoolPref(PREFS.suggest, true)) return;
    if (saved && Date.now() - (saved.fetchedAt ?? 0) < 12 * 3600_000) return;
    this.ratesLoading = this.win.fetch("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", { credentials: "omit", cache: "no-cache" })
      .then(response => response.ok ? response.text() : Promise.reject(new Error(response.status)))
      .then(xml => {
        const rates = Object.fromEntries([...xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)].map(([, code, rate]) => [code, Number(rate)]));
        if (!Object.keys(rates).length) return;
        Services.prefs.setStringPref(PREFS.rates, JSON.stringify({ date: xml.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1] ?? null, rates, fetchedAt: Date.now() }));
        if (this.isOpen && this.text() === text && !this.set?.frozen) this.query();
      }).catch(() => {}).finally(() => { this.ratesLoading = null; });
  }

  /** A short confirmation after Search has closed, with Undo when given. */
  notify(message, tone = "ok", undo = null) {
    import("resource://lima/LimaSidebar.sys.mjs").then(({ showSidebarNotice }) => showSidebarNotice(this.win, { title: message, tone,
      actions: undo ? [["Undo", () => Promise.resolve(undo()).catch(() => {})]] : [] })).catch(() => {});
  }

  // MARK: Actions

  /** Opens a web address: in a new tab, this tab, the workspace Search was
   * opened from, or the background (⌘⇧↩). */
  openURL(url, postData = null, { userContextId = null } = {}) {
    if (!/^https?:\/\//i.test(url)) throw new Error("Lima only opens web addresses from Search.");
    // From a container tab, pages open in that container; a Read Later page
    // in the one it was saved from (LimaContainerRules).
    const container = userContextId ?? this.containerHere();
    const background = !!this.background;
    this.background = false;
    const where = this.overrideWhere ?? this.mode;
    this.overrideWhere = null;
    const current = this.win.gBrowser.selectedTab;
    if (where === "mini") return lazy.LimaMini.open(url, container ? { userContextId: container } : undefined);
    if (where === "glance" && !postData && this.win.gZenGlanceManager?.openGlance) {
      // Glance over the page, growing from the middle of it.
      const rect = this.win.gBrowser.selectedBrowser.getBoundingClientRect();
      return this.win.gZenGlanceManager.openGlance({ url, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 3, width: 0, height: 0 });
    }
    if (where === "split") {
      const page = this.win.gBrowser.addTrustedTab(url, { postData, inBackground: true, ...container ? { userContextId: container } : {} });
      const split = this.win.gZenViewSplitter;
      try { if (split?.canSplit !== false && split?.splitTabs?.([current, page], "vsep", 1)) return page; } catch {}
      this.win.gBrowser.selectedTab = page;
      return page;
    }
    // A container's New Tab is a blank tab in its folder: the page opens in
    // it, so it runs in the container (LimaContainers).
    const blankInContainer = Number(current.getAttribute("usercontextid")) > 0 && current.linkedBrowser?.currentURI?.spec === "about:blank";
    const sameContainer = container === (Number(current.getAttribute("usercontextid")) || 0);
    if (where === "here" && !background && sameContainer && (blankInContainer || !current.pinned && !current.hasAttribute("zen-essential"))) {
      return this.win.openTrustedLinkIn(url, "current", { postData });
    }
    return this.win.openTrustedLinkIn(url, "tab", { postData, inBackground: background, ...container ? { userContextId: container } : {} });

  }

  async webSearch(text) {
    const engine = await this.selectedEngine();
    const submission = engine?.getSubmission(text);
    if (!submission?.uri) throw new Error("Choose a default search engine in Settings.");
    this.openURL(submission.uri.spec, submission.postData);
  }

  async runLima(result) {
    const p = result.action.payload ?? {};
    const q = encodeURIComponent;
    switch (result.action.type) {
      case "openNote": return lazy.LimaTabs.openOrFocus(this.win, `about:lima?note=${q(p.id)}`);
      case "openReport": return lazy.LimaTabs.openOrFocus(this.win, `about:lima?view=context&report=${q(p.id)}`);
      case "openContext": return lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=activity");
      case "openApp": return lazy.LimaBridge.request("system.openApp", { path: p.path });
      case "copyText": return clipboard().copyString(p.text ?? result.title);
    }
    return null;
  }

  copy(text, message = "Copied") {
    clipboard().copyString(text);
    this.flash(message);
  }

  flash(message) {
    this.setStatus("ok", message);
    this.win.clearTimeout(this.flashTimer);
    this.flashTimer = this.win.setTimeout(() => { if (this.status.dataset.tone === "ok") this.clearStatus(); }, 1600);
  }

  /** One activation per gesture. Inline actions keep the panel; everything
   * else closes first and hands focus to the destination. */
  async activate(item) {
    if (this.running) return;
    const query = this.text();
    if (item.inline) {
      try { await item.run(); } catch (error) { this.fail(item, error); }
      return;
    }
    this.running = true;
    this.close({ restoreFocus: false });
    try {
      await item.run();
      if (query && !this.private && item.learningKey) {
        lazy.LimaBridge.request("search.select", { key: item.nativeKey ?? `local:${item.learningKey}`, query, title: String(item.title ?? "").slice(0, 120) }).catch(() => {});
      }
      if (!this.isOpen) try { this.win.gBrowser.selectedBrowser.focus(); } catch {}
    } catch (error) {
      dump(`[lima] search action failed: ${error?.message ?? error}\n`);
      this.fail(item, error);
    } finally {
      this.running = false;
    }
  }

  /** The rest of the results, appended below what's shown (scrolling to
   * the end, or arrowing past the last row). */
  showMore() {
    if (this.view || !this.set || this.set.expanded || !this.set.layout().hidden) return false;
    this.set.freeze();
    this.set.expand();
    this.paint();
    return true;
  }

  /** → on a row: what else it can do, in place of the results. */
  rowActions(item) {
    const doc = this.doc;
    const actions = [];
    const where = (label, icon, value, background = false) => ({ key: `act:${label}`, icon, title: label, action: "Open", run: () => {
      this.overrideWhere = value; this.background = background; return item.run();
    } });
    if (item.clip) actions.push(...this.clipActions(item));
    if (item.reading?.offline) actions.push({ key: "act:offline", icon: "paragraph", title: "Read Saved Copy", action: "Open", inline: true,
      run: () => { this.close(); lazy.LimaTabs.openOrFocus(this.win, lazy.LimaReading.offlineURL(item.reading.url)); } });
    if (item.reading) actions.push({ key: "act:read", icon: "check", title: "Mark as Read", action: "Remove", inline: true,
      run: async () => { await lazy.LimaReading.markRead(item.reading.guid); this.actionsFor = null; this.flash("Marked as read"); this.query(); } });
    else if (item.browser) {
      actions.push(where("Open in a new tab", "plus", "new"), where("Open in this tab", "tab", "here"), where("Open in Glance", "web", "glance"),
        where("Open in split view", "split", "split"), where("Open in the background", "tab", "new", true));
      if (!this.private) actions.push(where("Open in Mini Lima", "web", "mini"));
    } else if (item.kind === "tab") {
      actions.push({ key: "act:switch", icon: "tab", title: "Switch to tab", action: "Switch", run: item.run });
      actions.push({ key: "act:close", icon: "close", title: "Close tab", action: "Close", inline: true, run: () => { this.actionsFor = null; this.closeTab(item); } });
    } else if (item.cmd || item.setting) {
      const command = item.cmd ?? { id: `setting:${item.setting.id}`, setting: item.setting };
      actions.push({ key: "act:run", icon: item.icon, title: item.setting ? item.action : `Run ${item.title}`, action: item.action, inline: true, run: () => { this.actionsFor = null; this.paint(); return item.run(); } });
      if (item.cmd?.openFull || item.setting) actions.push({ key: "act:full", icon: "sliders", title: item.setting ? "Open in Settings" : "Open the Full Tool", action: "Open", inline: true, run: () => this.openFull(command) });
      if (item.cmd) {
        const pinned = lazy.LimaCommands.isPinned(item.cmd.id);
        actions.push({ key: "act:pin", icon: "star", title: pinned ? "Unpin" : "Pin to the Top", action: pinned ? "Unpin" : "Pin", inline: true,
          run: () => { lazy.LimaCommands.setPinned(item.cmd.id, !pinned); this.actionsFor = null; this.flash(pinned ? "Unpinned" : "Pinned"); this.query(); } });
      }
    } else if (!item.ai) actions.push({ key: "act:open", icon: item.icon ?? "search", title: item.action ?? "Open", action: item.action ?? "Open", run: item.run, inline: item.inline });
    // A calculation goes to the Notebook with its expression, so you can see how you got there.
    if (item.kind === "tool" && item.expression && !item.tool?.secret && !this.private && CALCULATING_TOOLS.has(item.tool?.tool)) {
      actions.push({ key: "act:note", icon: "note", title: "Save to Notebook", action: "Save", run: async () => {
        this.actionsFor = null;
        await lazy.LimaCommands.saveToNotebook(this.win, `${item.expression} = ${item.title}`.slice(0, 80),
          `\`${item.expression.replace(/`/g, "")}\` = **${item.title}**${item.subtitle ? `\n\n${item.subtitle}` : ""}`);
      } });
    }
    const copyable = item.copyText ?? item.url;
    if (copyable) actions.push({ key: "act:copy", icon: "copy", title: item.url ? "Copy link" : "Copy", action: "Copy", inline: true, run: () => this.copy(copyable, item.url ? "Link copied" : "Copied") });
    // A calculation or a converted value, kept with what produced it.
    if ((item.kind === "tool" || item.kind === "calculation") && !this.private && !item.tool?.secret && item.noteExpression) {
      actions.push({ key: "act:note", icon: "note", title: "Save to note", action: "Save", inline: true, run: async () => {
        try {
          await lazy.LimaCommands.saveToNotebook(this.win, item.noteExpression.slice(0, 80), `${item.tool?.mono ? `\`${item.title}\`` : item.title}\n\n${item.noteExpression} = ${item.title}`);
          this.actionsFor = null; this.flash("Saved to Notebook");
        } catch (error) { this.setStatus("bad", "Couldn't save", friendlyError(error)); }
      } });
    }
    if (actions.length < 2) return false;
    this.actionsFor = { item, actions };
    this.selectedKey = actions[0].key;
    this.results.replaceChildren(el(doc, "div", { class: "lima-s-section" },
      el(doc, "div", { class: "lima-s-group", role: "presentation" }, el(doc, "span", { text: item.title })),
      actions.map((action, index) => this.row(action, index))));
    this.items = actions;
    this.markSelection();
    this.paintFoot();
    return true;
  }

  // MARK: Inline status

  clearStatus() {
    this.status.hidden = true;
    this.status.replaceChildren();
    delete this.status.dataset.tone;
  }

  setStatus(tone, title, detail = "", ...actions) {
    const doc = this.doc;
    this.status.dataset.tone = tone;
    this.status.replaceChildren(el(doc, "div", { class: "lima-s-status-copy" }, el(doc, "strong", { text: title }), detail ? el(doc, "span", { text: detail }) : null),
      actions.filter(Boolean).length ? el(doc, "div", { class: "lima-s-status-actions" }, ...actions) : null);
    this.status.hidden = false;
  }

  button(label, onclick, primary = false) {
    return el(this.doc, "button", { type: "button", class: primary ? "lima-s-button primary" : "lima-s-button", onclick, onmousedown: event => event.preventDefault() }, label);
  }

  /** Reopens the panel if needed and explains the failure next to the query. */
  fail(item, error) {
    if (!this.isOpen) {
      const query = this.input.value;
      this.applyTheme();
      this.scrim.hidden = false;
      this.input.value = query;
      this.query();
    }
    this.setStatus("bad", item.command ? "Command failed" : "Couldn't complete this action.", friendlyError(error),
      this.button("Retry", () => { this.clearStatus(); this.activate(item); }, true),
      item.command ? this.button("View details", () => { this.close(); lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=activity&tab=commands"); }) : null);
    this.input.focus();
  }

  // MARK: View

  /* Typing starts each query with only the first rows; tabs, notes, history
   * and web suggestions follow over the next few hundred milliseconds. So
   * the list doesn't collapse and regrow on every keystroke, it only grows
   * while you type, shrinks once you pause (and its sources have settled),
   * and every change in the panel's height eases instead of jumping. The
   * top edge stays put: the panel grows downward. */
  holdHeight() {
    this.typedAt = this.win.performance.now();
    const height = this.results.getBoundingClientRect().height;
    const held = parseFloat(this.results.style.minHeight) || 0;
    if (height > held) this.results.style.minHeight = `${height}px`;
    this.win.clearTimeout(this.holdTimer);
    this.holdTimer = this.win.setTimeout(() => { if (!this.pending) this.releaseHeight(); else this.holdTimer = this.win.setTimeout(() => this.releaseHeight(), 600); }, 420);
  }

  releaseHeight() {
    this.win.clearTimeout(this.holdTimer);
    if (!this.results.style.minHeight) return;
    this.resize(() => this.results.style.removeProperty("min-height"));
  }

  /** Runs `change`, then eases the panel from its old height to the new one. */
  resize(change) {
    const before = this.panel.getBoundingClientRect().height;
    change();
    const after = this.panel.getBoundingClientRect().height;
    if (!this.isOpen || Math.abs(before - after) < 2 || this.win.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    this.heightAnimation?.cancel();
    this.heightAnimation = this.panel.animate([{ height: `${before}px` }, { height: `${after}px` }],
      { duration: Math.min(220, 120 + Math.abs(before - after) / 3), easing: SETTLE });
  }

  paint() {
    if (this.actionsFor) return;
    this.resize(() => this.paintRows());
  }

  row(item, index) {
    const doc = this.doc;
    const selected = item.key === this.selectedKey;
    const kind = item.kind ?? item.key.split(":")[0];
    const title = el(doc, "span", { class: "lima-s-title" });
    if (item.parts) for (const part of item.parts) title.append(part.strong ? el(doc, "strong", { text: part.text }) : part.text);
    // Why a place matched: your words, marked in its name.
    else if (WORD_KINDS.has(kind) && item.why !== "meaning") title.append(...[this.highlight(String(item.title ?? ""), this.words(), { starts: true })].flat());
    else title.textContent = item.title;
    const tool = item.tool;
    const swatch = tool?.swatch ?? item.swatch;
    const icon = swatch ? el(doc, "span", { class: "lima-s-swatch" })
      : item.image ? picture(doc, item.image, item.icon) : glyph(doc, item.icon ?? "search");
    if (swatch) icon.style.background = swatch;
    if (item.suffix) title.append(el(doc, "span", { class: "lima-s-suffix", text: ` · ${item.suffix}` }));
    const expanded = this.expanded?.key === item.key;
    // An open tab's picture, while its row is highlighted.
    const thumb = selected && kind === "tab" && item.tab ? this.thumbnail(item) : null;
    const trailing = item.toggle !== undefined
      ? el(doc, "span", { class: "lima-s-switch", "data-on": String(!!item.toggle), "aria-hidden": "true" })
      : item.valueLabel ? el(doc, "span", { class: "lima-s-value", text: item.valueLabel })
        : item.shortcut ? keycaps(doc, item.shortcut)
          : selected && !expanded ? el(doc, "span", { class: "lima-s-action", "aria-hidden": "true" }, el(doc, "kbd", { text: "↩" }), ` ${item.action ?? "Open"}`)
            : (item.when ?? item.lastUsed) && item.kind !== "tab" ? el(doc, "span", { class: "lima-s-when", text: ago(item.when ?? item.lastUsed) }) : null;
    // A favicon or app icon says what the place is; a small badge says what kind of result it is.
    const badge = item.image && TYPE_BADGE[kind] ? el(doc, "span", { class: "lima-s-type" }, glyph(doc, TYPE_BADGE[kind])) : null;
    return el(doc, "div", { id: `lima-s-option-${index}`, class: `lima-s-row${tool ? " lima-s-tool" : ""}${thumb ? " lima-s-has-thumb" : ""}`,
      role: "option", "aria-selected": String(selected), "data-key": item.key, "data-kind": kind,
      "aria-expanded": item.cmd?.form || (item.setting && item.toggle === undefined) ? String(expanded) : null,
      "aria-checked": item.toggle !== undefined ? String(!!item.toggle) : null,
      onmousemove: () => { if (this.selectedKey !== item.key) this.select(item.key); },
      onmousedown: event => { event.preventDefault(); this.activate(item); } },
      el(doc, "span", { class: "lima-s-icon", "data-kind": kind, title: KIND_NAME[kind] ?? null }, icon, badge),
      el(doc, "span", { class: "lima-s-text" }, title,
        item.why === "meaning" ? el(doc, "span", { class: "lima-s-why", title: "Found by what your words mean, on this Mac", text: "by meaning" }) : null,
        item.subtitle ? el(doc, "span", { class: "lima-s-sub" }, this.highlight(item.subtitle, item.highlights)) : null),
      thumb,
      trailing,
      item.closeTab ? el(doc, "button", { type: "button", class: "lima-s-close", title: "Close tab (⌘⌫)", "aria-label": `Close ${item.title}`,
        onmousedown: event => { event.preventDefault(); event.stopPropagation(); this.closeTab(item); } }, "×") : null);
  }

  paintRows() {
    const doc = this.doc;
    const text = this.text();
    const { sections, headings, hidden, reserve } = this.view
      ? { sections: this.view.sections, headings: this.view.sections.length > 1, hidden: 0, reserve: 0 } : this.set.layout();
    this.hidden = hidden;
    this.items = sections.flatMap(section => section.items);
    if (!this.items.some(item => item.key === this.selectedKey)) this.selectedKey = this.items[0]?.key ?? null;

    const nodes = [];
    let index = 0;
    for (const section of sections) {
      const label = `lima-s-group-${section.id}`;
      const showHeading = headings || (section.id === "best" && this.set?.titles && section.items.length);
      nodes.push(el(doc, "div", { role: "group", "aria-labelledby": showHeading ? label : null, "aria-label": showHeading ? null : section.title, class: "lima-s-section", "data-section": section.id },
        showHeading ? el(doc, "div", { id: label, class: "lima-s-group", role: "presentation", text: section.title }) : null,
        section.items.flatMap(item => {
          const row = this.row(item, index++);
          return this.expanded?.key === item.key ? [row, this.expanded.node] : [row];
        })));
    }
    // Space kept for suggestions still loading, so they don't push rows.
    if (reserve && text) {
      const space = el(doc, "div", { class: "lima-s-reserve", "aria-hidden": "true" });
      space.style.height = `${reserve * 36}px`;
      nodes.push(space);
    }
    if (!this.items.length && !(this.set?.loading && !this.view)) {
      const hint = this.view?.calculator ? "Type a calculation, like 15% of 80 or 5 km to mi"
        : this.target === "commands" && text ? "No commands or settings match" : text ? "No matches"
        : this.target ? `Type to search ${scopeLabel(this.target).toLowerCase()}` : EMPTY_HINT;
      nodes.push(el(doc, "div", { class: "lima-s-empty", text: hint }));
    }
    this.results.replaceChildren(...nodes);
    this.markSelection();
    this.paintFoot();
    this.announce(text);
  }

  markSelection() {
    const selectedIndex = this.items.findIndex(item => item.key === this.selectedKey);
    this.input.setAttribute("aria-expanded", String(this.items.length > 0));
    if (selectedIndex >= 0) this.input.setAttribute("aria-activedescendant", `lima-s-option-${selectedIndex}`);
    else this.input.removeAttribute("aria-activedescendant");
    this.results.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    // Speculative loading: the highlighted result's site is connected to
    // ahead of Return (an open tab needs nothing).
    const item = this.items[selectedIndex];
    if (item?.url && item.kind !== "tab" && !item.switchTo) lazy.preconnect(this.win, item.url);
  }

  /** The footer names only what the current state and selection can do. */
  paintFoot() {
    const doc = this.doc;
    const hint = (key, label) => el(doc, "span", {}, el(doc, "kbd", { text: key }), ` ${label}`);
    const item = this.items.find(entry => entry.key === this.selectedKey);
    const parts = [];
    const text = this.text();
    if (this.expanded?.form) {
      parts.push(hint("↩", "Run"));
      if (this.expanded.command.openFull || this.expanded.setting) parts.push(hint("⌘↩", this.expanded.setting ? "Open in Settings" : "Open full tool"));
      parts.push(hint("⇥", "Next field"), hint("esc", "Cancel"));
    } else if (this.expanded?.result) {
      parts.push(hint("⌘C", "Copy"), hint("esc", "Done"));
    } else if (this.actionsFor) {
      parts.push(hint("↑↓", "Navigate"), hint("↩", item?.action ?? "Choose"), hint("esc", "Back"));
    } else {
      // A page: where else it can open, in place of the general keys.
      const page = this.opensPage(item);
      if (this.items.length > 1 && !page) parts.push(hint("↑↓", "Navigate"));
      // A row that only says something (an empty list) offers no ↩.
      if (item && !item.info) parts.push(hint("↩", item.action ?? "Open"));
      if (page) parts.push(hint("⌘↩", "Glance"), hint("⇧↩", "Split"), hint("⌥↩", "New tab"));
      else if (item?.cmd?.openFull) parts.push(hint("⌘↩", "Full tool"));
      if (item?.closeTab) parts.push(hint("⌘⌫", "Close tab"));
      if (!this.view) parts.push(hint("⇥", "Scope"));
      if (item && (item.browser || item.kind === "tab" || item.cmd || item.setting)) parts.push(hint("→", "More"));
      if (!page) parts.push(hint("esc", "Close"));
      if (this.hidden) parts.push(el(doc, "span", { class: "lima-s-more-hint" }, `${this.hidden} more ↓`));
    }
    this.foot.replaceChildren(...parts);
  }

  /** The words typed, for marking them in results. */
  words() {
    const text = this.text();
    if (this.wordsFor?.text !== text) this.wordsFor = { text, words: text.match(/[\p{L}\p{N}]{2,}/gu) ?? [] };
    return this.wordsFor.words;
  }

  /** A small picture of an open tab: Firefox's tab-preview capture for a
   * loaded tab, the picture Lima kept for an unloaded one. Kept for a
   * minute; never in private windows or for pages Rewind won't picture. */
  thumbnail(item) {
    const tab = item.tab;
    const url = lazy.tabURL(tab) ?? "";
    if (this.private || !/^https?:/.test(url) || !lazy.thumbnailAllowed(url)) return null;
    const cached = this.thumbs?.get(tab);
    const node = el(this.doc, "span", { class: "lima-s-thumb", "aria-hidden": "true" });
    if (cached?.url === url && Date.now() - cached.at < 60_000) {
      if (!cached.picture) return null;
      // Rows are drawn afresh each time, so the one picture moves to the new row.
      node.append(cached.picture);
      return node;
    }
    this.thumbs ??= new WeakMap();
    const entry = { url, at: Date.now(), picture: null };
    this.thumbs.set(tab, entry);
    (async () => {
      if (tab.hasAttribute("pending")) {
        const data = await lazy.cachedPicture(this.win, tab);
        if (data) entry.picture = el(this.doc, "img", { src: data, alt: "" });
      } else {
        const canvas = this.doc.createElementNS(HTML, "canvas");
        canvas.width = 192;
        canvas.height = 120;
        if (await lazy.PageThumbs.captureTabPreviewThumbnail(tab.linkedBrowser, canvas)) entry.picture = canvas;
      }
    })().catch(() => {}).finally(() => {
      if (entry.picture && this.isOpen && this.selectedKey === item.key && !this.actionsFor) this.paint();
    });
    return null;
  }

  highlight(subtitle, words, { starts = false } = {}) {
    if (!words?.length) return subtitle;
    const escaped = words.slice(0, 20).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    // `starts`: only where a word begins (a name), not inside one.
    const pattern = new RegExp(`${starts ? "(?<![\\p{L}\\p{N}])" : ""}(${escaped.join("|")})`, "giu");
    return subtitle.split(pattern).map((part, index) =>
      index % 2 ? el(this.doc, "mark", { text: part }) : part);
  }

  /** One polite announcement after results settle, not one per source. */
  announce(text) {
    this.win.clearTimeout(this.announceTimer);
    this.announceTimer = this.win.setTimeout(() => {
      if (!this.isOpen) return;
      const count = this.items.length;
      this.live.textContent = text ? `${count} result${count === 1 ? "" : "s"}` : count ? `${count} recent` : EMPTY_HINT;
    }, 450);
  }

  /** A row that opens a web page: a site, a search, history or an open tab. */
  opensPage(item) {
    return !!item && !item.info && (item.browser || (item.kind === "tab" && /^https?:/.test(item.url ?? "")));
  }

  /** `item` opened somewhere else: "new", "glance" or "split". An open tab
   * opens its address there (⌥↩ "even for a page that's already open"). */
  openElsewhere(item, where) {
    this.overrideWhere = where;
    if (item.kind === "tab") this.activate({ ...item, browser: true, run: () => this.openURL(item.url) });
    else this.activate(item);
  }

  /** Closes a tab from its row and keeps the panel and selection near it. */
  closeTab(item) {
    const index = this.items.findIndex(entry => entry.key === item.key);
    try { item.closeTab(); } catch {}
    this.set.pool = this.set.pool.filter(entry => entry.key !== item.key);
    this.set.local = this.set.local.filter(entry => entry.key !== item.key);
    this.set.best = this.set.best.filter(entry => entry.key !== item.key);
    if (this.set.frozen) this.set.frozen = this.set.frozen.filter(key => key !== item.key);
    this.selectedKey = this.items[index + 1]?.key ?? this.items[index - 1]?.key ?? null;
    this.paint();
    this.input.focus();
  }

  select(key) {
    if (this.view) this.view.frozen = true;
    else if (!this.actionsFor) this.set.freeze();
    this.selectedKey = key;
    if (this.actionsFor) {
      for (const node of this.results.querySelectorAll("[role=option]")) node.setAttribute("aria-selected", String(node.dataset.key === key));
      this.paintRowActions();
      return;
    }
    this.paint();
  }

  /** Updates the trailing action label on the actions list. */
  paintRowActions() {
    const { item, actions } = this.actionsFor;
    this.results.replaceChildren(el(this.doc, "div", { class: "lima-s-section" },
      el(this.doc, "div", { class: "lima-s-group", role: "presentation" }, el(this.doc, "span", { text: item.title })),
      actions.map((action, index) => this.row(action, index))));
    this.markSelection();
    this.paintFoot();
  }

  onKey(event) {
    const index = this.items.findIndex(item => item.key === this.selectedKey);
    const item = this.items[index];
    const input = this.input;
    const caretAtStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const caretAtEnd = input.selectionStart === input.selectionEnd && input.selectionStart === input.value.length;
    const text = this.text();
    if (event.key === "Escape") {
      event.preventDefault();
      // Close what's expanded first, then Search.
      if (this.expanded) this.collapse();
      else if (this.actionsFor) { this.actionsFor = null; this.paint(); }
      else if (this.confirming) { this.confirming = null; this.clearStatus(); }
      else this.close();
    } else if (event.key === "Backspace" && !event.metaKey && caretAtStart && this.target) {
      event.preventDefault();
      this.setTarget(null);
    } else if (event.key === "Backspace" && event.metaKey && item?.closeTab && caretAtEnd) {
      event.preventDefault();
      this.closeTab(item);
    } else if (event.key === "c" && event.metaKey && !event.altKey && input.selectionStart === input.selectionEnd
               && (event.shiftKey ? item?.url : item?.copyText ?? item?.url ?? (item?.kind === "suggestion" ? item.title : null))) {
      // ⌘C with nothing selected in the field copies the selected result;
      // ⌘⇧C copies its link.
      event.preventDefault();
      const value = event.shiftKey ? item.url : item.copyText ?? item.url ?? item.title;
      this.copy(value, value === item.url ? "Link copied" : "Copied");
    } else if (event.key === "Tab" && this.expanded && !event.shiftKey) {
      // Into the expanded form or result.
      event.preventDefault();
      if (this.expanded.form) this.expanded.form.focus();
      else this.expanded.node.querySelector("button, pre")?.focus();
    } else if (event.key === "Tab" && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      if (this.scopeMatches?.length) { this.completeScope(this.scopeMatches[event.shiftKey ? this.scopeMatches.length - 1 : 0]); return; }
      this.cycleTarget(event.shiftKey);
    } else if (event.key === "ArrowRight" && !event.altKey && !event.metaKey && !this.actionsFor && caretAtEnd && item) {
      if (this.rowActions(item)) event.preventDefault();
    } else if (event.key === "ArrowLeft" && this.actionsFor) {
      event.preventDefault();
      this.actionsFor = null;
      this.paint();
    } else if (event.key === "Enter" && event.metaKey && !event.shiftKey && (item?.cmd || item?.setting)) {
      // ⌘↩ on a command: its full panel or tool.
      event.preventDefault();
      this.openFull(item.cmd ?? { id: `setting:${item.setting.id}`, setting: item.setting });
    } else if (event.key === "Enter" && event.metaKey !== event.shiftKey && !event.altKey && this.opensPage(item)) {
      // ⌘↩ opens a page in Glance, ⇧↩ in split view beside this one.
      event.preventDefault();
      this.openElsewhere(item, event.metaKey ? "glance" : "split");
    } else if (event.key === "Enter" && event.metaKey && event.shiftKey) {
      // ⌘⇧↩ opens a browser result in the background.
      event.preventDefault();
      if (item?.browser) { this.background = true; this.activate(item); }
    } else if (event.key === " " && item?.clip && !input.value && !this.actionsFor) {
      event.preventDefault();
      this.previewClip(item);
    } else if (event.key === "ArrowDown" || (event.key === "n" && event.ctrlKey)) {
      event.preventDefault();
      if (this.expanded) this.collapse();
      if (index === this.items.length - 1 && this.showMore()) {
        const next = this.items[index + 1]?.key;
        if (next) this.select(next);
        return;
      }
      const next = this.items[Math.min(this.items.length - 1, index + 1)]?.key;
      if (next) this.select(next);
    } else if (event.key === "ArrowUp" || (event.key === "p" && event.ctrlKey)) {
      event.preventDefault();
      if (this.expanded) this.collapse();
      const previous = this.items[Math.max(0, index - 1)]?.key;
      if (previous) this.select(previous);
    } else if (event.key === "Enter" && event.altKey && !event.metaKey && this.opensPage(item)) {
      // ⌥↩ opens a new tab, even for a page that's already open.
      event.preventDefault();
      this.openElsewhere(item, "new");
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (this.confirming) { this.runCommand(this.confirming); return; }
      // The row's form is open: Return moves into it.
      if (this.expanded?.key === item?.key && this.expanded.form) { this.expanded.form.focus(); return; }
      if (item) this.activate(item);
    }
  }
}

const SUMMONS = new Set(["ui.clipboardOpen", "ui.extractOpen", "ui.searchOpen"]);

/** The window a global shortcut lands in: the front main window, else any. */
function summonWindow() {
  const usable = other => other && !other.closed && !other.document.documentElement.hasAttribute("lima-mini") && !lazy.PrivateBrowsingUtils.isWindowPrivate(other);
  const front = Services.wm.getMostRecentWindow("navigator:browser");
  return usable(front) ? front : [...Services.wm.getEnumerator("navigator:browser")].find(usable);
}

/** ⌘K → Scan Text on Screen, the sidebar's More menu and ⇧⌘2 anywhere:
 * you drag over part of the screen and Lima reads the text there, on this
 * Mac. The first time, it explains Screen Recording before macOS asks. */
export async function scanScreenText(win) {
  const toast = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
  const permission = await lazy.LimaBridge.request("capture.permission").catch(() => ({ screen: true }));
  if (!permission?.screen) {
    const choice = await new Promise(resolve => {
      const card = toast.showToast(win, { tone: "ask", title: "Let Lima see your screen",
        detail: "To read text from other apps, macOS needs Screen Recording for Lima. Turn it on in System Settings, then quit and reopen Lima. What you scan stays on this Mac.",
        duration: 30000,
        actions: [["Open System Settings", () => resolve("settings")], ["Scan Anyway", () => resolve("scan")]] });
      if (!card) resolve("scan");
      card?.querySelector(".lima-toast-actions button")?.classList.add("lima-toast-primary");
      card?.querySelector(".lima-toast-close")?.addEventListener("click", () => resolve(null));
    });
    if (choice === "settings") {
      // macOS shows its own prompt the first time; after that, the pane.
      const asked = await lazy.LimaBridge.request("capture.requestPermission").catch(() => null);
      if (!asked?.screen) lazy.LimaBridge.request("system.openSettings", { pane: "screen" }).catch(() => {});
      return null;
    }
    if (choice !== "scan") return null;
  }
  let record;
  try { record = await lazy.LimaBridge.request("capture.take", { mode: "region" }); }
  catch { return null; } // You pressed Esc instead of choosing an area.
  const pointer = Number.isFinite(record.pointerX) ? { x: record.pointerX, y: record.pointerY } : null;
  return showScan(win, record.id, { pointer });
}

/** What a scan read, in a small floating card near where you dragged: the
 * text (editable), and Copy, Search, Save to Notebook and Translate. The
 * card closes as soon as you choose any of them, or after 10 seconds; a thin
 * lime line along its foot shows the time left and stops while the pointer
 * (or focus) is on it. Esc closes it too. */
export async function showScan(win, id, { pointer = null } = {}) {
  const toast = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
  const doc = win.document;
  const node = (tag, props = {}, ...children) => {
    const element = doc.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "text") element.textContent = value;
      else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
      else element.setAttribute(key, value);
    }
    element.append(...children.filter(Boolean));
    return element;
  };
  doc.getElementById("lima-scan-card")?.limaClose?.();
  const body = node("div", { class: "lima-scan-body" });
  const card = node("div", { id: "lima-scan-card", class: "lima-scan-card", role: "dialog", "aria-label": "Scanned text" },
    body, node("button", { type: "button", class: "lima-scan-close", title: "Close", "aria-label": "Close", onclick: () => close() }));
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    card.limaClock?.cancel?.();
    doc.removeEventListener("keydown", onKey, true);
    const away = card.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(4px) scale(.98)" }],
      { duration: win.matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 140, easing: "ease-in" });
    away.finished.catch(() => {}).finally(() => card.remove());
  }
  card.limaClose = close;
  const onKey = event => { if (event.key === "Escape" && !closed) { event.preventDefault(); event.stopPropagation(); close(); } };
  doc.addEventListener("keydown", onKey, true);
  const place = () => {
    const where = scanCardPlace(pointer, { screenX: win.mozInnerScreenX, screenY: win.mozInnerScreenY, width: win.innerWidth, height: win.innerHeight },
      { width: card.offsetWidth || 340, height: card.offsetHeight || 220 });
    card.style.left = `${where.left}px`;
    card.style.top = `${where.top}px`;
  };
  const show = (...children) => { body.replaceChildren(...children); place(); };
  (doc.getElementById("browser") ?? doc.documentElement).append(card);
  show(node("strong", { text: "Reading…" }));
  card.animate([{ opacity: 0, transform: "translateY(4px) scale(.98)" }, { opacity: 1, transform: "none" }],
    { duration: win.matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 160, easing: "cubic-bezier(.2, .7, .3, 1)" });
  // Every action closes the card; the timer starts once there's something to read.
  const start = () => toast.timeLine(win, card, toast.TOAST_MS, close);
  const act = run => async () => { close(); try { await run(); } catch (error) { toast.showToast(win, { title: friendlyError(error), tone: "bad" }); } };
  let result;
  try { result = await lazy.LimaBridge.request("capture.extract", { id }); }
  catch (error) { show(node("strong", { text: "Couldn't read that" }), node("span", { text: friendlyError(error) })); start(); return null; }
  if (closed) return result;
  const text = (result?.text ?? "").trim();
  if (!text) {
    const permission = await lazy.LimaBridge.request("capture.permission").catch(() => ({ screen: true }));
    show(node("strong", { text: "No text found" }),
      node("span", { text: permission?.screen ? "Try a larger area, or one with clearer text." : "macOS showed Lima only the desktop. Turn on Screen Recording for Lima in System Settings, then quit and reopen Lima." }),
      permission?.screen ? null : node("div", { class: "lima-scan-actions" }, node("button", { type: "button", class: "primary",
        onclick: act(() => lazy.LimaBridge.request("system.openSettings", { pane: "screen" })) }, "Open System Settings")));
    start();
    return result;
  }
  const area = node("textarea", { class: "lima-scan-text", rows: String(Math.min(6, Math.max(2, text.split("\n").length))), "aria-label": "Scanned text", spellcheck: "false" });
  area.value = text;
  const words = () => area.value.trim();
  const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const actions = node("div", { class: "lima-scan-actions" },
    node("button", { type: "button", class: "primary", onclick: act(() => {
      clipboard().copyString(area.value);
      toast.showToast(win, { title: "Copied" });
    }) }, "Copy"),
    node("button", { type: "button", onclick: act(() => LimaSearchPanel.open(win, words().replace(/\s+/g, " ").slice(0, 300))) }, "Search"),
    isPrivate ? null : node("button", { type: "button", onclick: act(async () => {
      const { saveToNotebook } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
      await saveToNotebook(win, words().split("\n")[0].slice(0, 60) || "Scanned text", area.value);
    }) }, "Save to Notebook"),
    node("button", { type: "button", onclick: act(() => translateText(win, words())) }, "Translate"),
    node("button", { type: "button", class: "lima-scan-more", title: "Tables, links, QR codes and numbers", onclick: act(() => openExtraction(win, id)) }, "More…"));
  const lines = result.lines?.length ?? text.split("\n").length;
  show(node("strong", { text: `Scanned ${lines} line${lines === 1 ? "" : "s"}` }), area, actions);
  start();
  return result;
}

/** Firefox's own translation, on this Mac (about:translations), for text
 * Scan Text read. Nothing goes to a cloud service. */
function translateText(win, text) {
  const target = (Services.locale.appLocaleAsBCP47 || "en").split("-")[0];
  const url = `about:translations#src=detect&trg=${encodeURIComponent(target)}&text=${encodeURIComponent(text.slice(0, 5000))}`;
  const tab = win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  win.gBrowser.selectedTab = tab;
}

/** What a capture says, in Glance over the current page. */
function openExtraction(win, id) {
  const url = `about:lima?view=extract&capture=${encodeURIComponent(id)}`;
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  const glance = win.gZenGlanceManager;
  if (glance?.openGlance) {
    const rect = win.gBrowser.selectedBrowser.getBoundingClientRect();
    glance.openGlance({ url, triggeringPrincipal: system, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, width: 0, height: 0 });
  } else lazy.LimaTabs.openOrFocus(win, url);
}

const panels = new WeakMap();

export const LimaSearchPanel = {
  TARGETS,

  open(win, initial = "", options = {}) {
    // Never over the lock screen (LimaAppLock), at startup or otherwise.
    if (win.document.documentElement.hasAttribute("lima-locked")) return;
    if (!panels.has(win)) panels.set(win, new Panel(win));
    panels.get(win).open(initial, options);
  },

  /** ⌘K (LimaShortcuts): Lima Search, the same panel as ⌘T, or closes it. */
  toggle(win) {
    const panel = panels.get(win);
    if (panel?.isOpen) panel.close();
    else this.open(win);
  },

  /** Timings from the last open and query, for tests and benchmarks. */
  metrics(win) { return { ...(panels.get(win)?.metrics ?? {}) }; },

  /** The window's panel, for tests (settings_controls.py). */
  panelFor(win) { return panels.get(win) ?? null; },

  /** ⌘L and clicks on Zen's address field: Lima Search with the current
   * address selected, opening pages in this tab. */
  openAddress(win) {
    const url = win.gBrowser.selectedBrowser?.currentURI?.spec ?? "";
    this.open(win, /^https?:/i.test(url) ? url : "", { mode: "here" });
  },

  installAddressBar(win) {
    if (win.limaAddressBar) return;
    win.limaAddressBar = true;
    const enabled = usesLimaSearch;
    const original = win.openLocation?.bind(win);
    // Override: ⌘L opens Lima Search, one surface for ⌘T, ⌘K, ⌘L and ⌘Space (decided 2026-12-04);
    // Settings → Browsing → Advanced gives ⌘L back to Zen's address field.
    win.openLocation = (...args) => {
      if (!enabled()) return original?.(...args);
      LimaSearchPanel.openAddress(win);
      return undefined;
    };
    // A click on the address itself opens Lima Search too. The buttons in
    // the field (site controls, translation, reader view) keep their clicks,
    // and Firefox focusing the field on its own (a blank tab) is left alone.
    const urlbar = win.document.getElementById("urlbar");
    const take = event => {
      if (!enabled() || event.button > 0 || !event.target.closest?.(".urlbar-input-box, #urlbar-input")) return;
      event.preventDefault();
      event.stopPropagation();
      LimaSearchPanel.openAddress(win);
    };
    urlbar?.addEventListener("mousedown", take, true);
  },

  /** A global shortcut you pressed (the runtime's `ui.*Open` events). */
  summon(win, { event, data } = {}) {
    lazy.LimaFocusGuard.permit();
    win.focus();
    if (event === "ui.extractOpen") {
      if (typeof data?.id === "string") showScan(win, data.id, { pointer: data.pointer ?? null });
      return "scan";
    }
    // From another app, Escape goes back there.
    const summoned = !data?.limaFront;
    if (event === "ui.searchOpen") LimaSearchPanel.open(win, "", { summoned });
    else LimaSearchPanel.open(win, "", { target: "clipboard", summoned });
    return event === "ui.searchOpen" ? "search" : "clipboard";
  },

  /** ⌘T and Zen's "New Tab" become Lima Search. Pressing ⌘T again while it
   * is open keeps the query and focuses the input. ⌘K, ⌘L and ⌘Space open
   * the same panel. */
  install(win) {
    // Lima 6.1's opt-ins for ⌘T and ⌘L are the default now.
    for (const old of ["lima.search.replaceAddressBar", "lima.search.replaceNewTab"]) Services.prefs.clearUserPref(old);
    this.installAddressBar(win);
    CalculatorHistory.watchHistoryClears();
    // Build the panel and load the command list while the window is idle,
    // so the first ⌘T or ⌘K shows within the 50 ms budget.
    win.requestIdleCallback?.(() => {
      if (win.closed) return;
      if (!panels.has(win)) panels.set(win, new Panel(win));
      lazy.LimaCommands.list({ win, isPrivate: lazy.PrivateBrowsingUtils.isWindowPrivate(win) });
    }, { timeout: 4000 });
    // Browsing Rewind in the History menu, after Firefox's recently closed
    // tabs and windows. ⇧⌘H no longer opens Firefox's History sidebar (LimaShortcuts).
    if (!win.limaRewindMenu && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      win.limaRewindMenu = true;
      const doc = win.document;
      const history = doc.getElementById("historyMenuPopup") ?? doc.getElementById("goPopup");
      if (history && !doc.getElementById("lima-history-rewind")) {
        const item = doc.createXULElement("menuitem");
        item.id = "lima-history-rewind";
        item.setAttribute("label", "Browsing Rewind…");
        item.addEventListener("command", () => lazy.LimaTabs.openOrFocus(win, "about:lima?view=rewind"));
        const anchor = doc.getElementById("historyUndoWindowMenu") ?? doc.getElementById("historyUndoMenu");
        if (anchor?.parentNode === history) anchor.after(item);
        else history.append(item);
      }
    }
    // Lima's global shortcuts (the runtime's shortcut helper), handled in
    // the front Lima window: ⌘Space opens Lima Search, ⌃⌘V clipboard
    // history and ⇧⌘2 reads text from the screen. You pressed a Lima
    // shortcut, so its window may come forward (LimaFocusGuard).
    if (!win.limaClipboardListener && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      win.limaClipboardListener = true;
      const off = lazy.LimaBridge.onEvent(message => {
        if (SUMMONS.has(message.event) && summonWindow() === win) LimaSearchPanel.summon(win, message);
      });
      win.addEventListener("unload", off, { once: true });
    }
    const ui = win.gZenUIManager;
    if (!ui?.handleNewTab || ui.limaWrapped) return;
    const original = ui.handleNewTab.bind(ui);
    // Override: ⌘T and Zen's New Tab open Lima Search, and a page you choose opens in a new tab
    // (one surface, decided 2026-12-04); Settings → Browsing → Advanced gives ⌘T back to Zen.
    ui.handleNewTab = (...args) => {
      const [werePassedURL, searchClipboard, where, forceUpstream, closeToken] = args;
      if (!werePassedURL && !searchClipboard && where === "tab" && !forceUpstream && !closeToken && usesLimaSearch()) {
        LimaSearchPanel.open(win);
        return true;
      }
      return original(...args);
    };
    ui.limaWrapped = true;
  },
};
