import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
/* Lima Universal Search (docs/spec/universal-search.md). ⌘T, ⌘L, Zen's New
 * Tab and ＋ → New Tab open one floating surface over the current page: an
 * input, results grouped as Best match · In Lima · Web & AI · Search
 * suggestions, and a footer that names only what the selection can do. The
 * page underneath is never resized, and the window's top edge never moves.
 *
 * One input, four states that follow from what you type and choose: idle
 * (recent items), searching, commands (`>` or ⌘K) and an AI answer (⌥↩).
 * Scopes are inline tokens (`@tabs`, `@notes`…, Tab cycles them).
 *
 * Best Match is decided synchronously from the query (a native tool answer,
 * the address or the tab already showing it, a strongly matching tab,
 * otherwise "Search the web"), so Enter is predictable. Slower sources run in
 * parallel, each with its own deadline; once the selection moves the visible
 * rows are frozen (see ui/search-ranking.sys.mjs).
 *
 * AI is only ever offered, never run because you typed: ⌥↩ answers in place
 * (Quick Ask: no tools, no page or file access unless the context chip says
 * so), ⌘↩ assigns the request to an agent through the Companion. Commands run
 * once per invocation: the result tab reads the stored result by execution
 * ID. Failures stay in the panel with the query. */

import {
  INITIAL_LIMIT, ResultSet, SCOPES, TARGETS, WEB_LIMIT, aiIntent, aiSuggestion, matchScore, navigationURL, normalizeURL,
  parseQuery, partialScopes, recentDestinations, scopeLabel, suggestionParts,
} from "resource://lima/ui/search-ranking.sys.mjs";
import { nativeTool } from "resource://lima/ui/search-tools.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaMini: "resource://lima/LimaMini.sys.mjs",
  LimaRecipes: "resource://lima/LimaRecipes.sys.mjs",
  LimaTeach: "resource://lima/LimaTeach.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  LimaWorkspaces: "resource://lima/LimaWorkspaces.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  SearchSuggestionController: "moz-src:///toolkit/components/search/SearchSuggestionController.sys.mjs",
  preserveFolderDisclosure: "resource://lima/LimaFolderDisclosure.sys.mjs",
  toggleDictation: "resource://lima/LimaSidebar.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const SOURCE = {
  note: { kind: "note", icon: "note" }, conversation: { kind: "chat", icon: "chat" }, report: { kind: "other", icon: "context" },
  terminal: { kind: "other", icon: "terminal" }, context: { kind: "other", icon: "activity" }, ai: { kind: "other", icon: "spark" },
  app: { kind: "app", icon: "app" }, tool: { kind: "command", icon: "bolt" }, file: { kind: "file", icon: "file" },
};
const SCOPE_ICON = { tabs: "tab", notes: "note", files: "file", workspace: "workspace", history: "history", bookmarks: "bookmark", clipboard: "copy",
  web: "globe", page: "web", commands: "bolt", ask: "spark" };
// What Search may look in by default (Settings → Search → Universal Search).
export const PREFS = {
  source: name => `lima.search.sources.${name}`,
  tools: "lima.search.tools", recent: "lima.search.recent", webSuggestions: "lima.search.webSuggestions",
  dimming: "lima.search.dimming", suggest: "browser.search.suggest.enabled",
};
export const SOURCE_DEFAULTS = { tabs: true, history: true, notes: true, workspaces: true, files: false };
const sourceOn = name => Services.prefs.getBoolPref(PREFS.source(name), SOURCE_DEFAULTS[name]);
const clipboard = () => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper);

// Settings pages that commands open (ids from ui/views.js).
const SETTINGS = [
  ["general", "Appearance & tabs settings", "theme dark light tabs passwords"],
  ["search", "Search settings", "universal search suggestions engine address bar dimming sources"],
  ["sidebar", "Sidebar settings", "dock shortcuts music"],
  ["personal", "Personal Memory settings", "profile memory location"],
  ["agents", "AI provider settings", "claude codex opencode model sign in"],
  ["writing", "Writing tools settings", "grammar"],
  ["connections", "Integrations settings", "gmail calendar github messages spotify"],
  ["privacy", "Privacy settings", "privacy legal data"],
  ["data", "Data & permissions settings", "backup mcp storage export"],
  ["updates", "Update settings", "version update release"],
];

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
const EMPTY_HINT = "Type to search · > for commands · ? to ask Lima · @ for a scope";
const MORE = "more";
/** A workspace's main chat, or its overview when it has none. */
const workspaceURL = ({ id, conversationID }) => conversationID ? `about:lima?chat=${encodeURIComponent(conversationID)}` : `about:lima?workspace=${encodeURIComponent(id)}`;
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

/** A small, safe Markdown subset for Quick Ask answers: paragraphs, lists,
 * headings, `code`, code blocks, **bold** and *italic*. Text only, never
 * HTML from the answer. */
function markdown(doc, source) {
  const root = el(doc, "div", { class: "lima-s-md" });
  const inline = (parent, text) => {
    for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g)) {
      if (!part) continue;
      if (part.startsWith("`")) parent.append(el(doc, "code", { text: part.slice(1, -1) }));
      else if (part.startsWith("**")) parent.append(el(doc, "strong", { text: part.slice(2, -2) }));
      else if (part.startsWith("*") && part.length > 2) parent.append(el(doc, "em", { text: part.slice(1, -1) }));
      else parent.append(part);
    }
  };
  const lines = String(source ?? "").replace(/\r/g, "").split("\n");
  let list = null, paragraph = null, code = null;
  for (const line of lines) {
    if (code) {
      if (/^```/.test(line)) { code = null; continue; }
      code.textContent += (code.textContent ? "\n" : "") + line;
      continue;
    }
    if (/^```/.test(line)) { list = paragraph = null; code = el(doc, "pre"); root.append(code); continue; }
    const item = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/);
    if (item) {
      paragraph = null;
      const tag = item[1] ? "ol" : "ul";
      if (!list || list.localName !== tag) { list = el(doc, tag); root.append(list); }
      const li = el(doc, "li");
      inline(li, item[2]);
      list.append(li);
      continue;
    }
    list = null;
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) { paragraph = null; const h = el(doc, "p", { class: "lima-s-md-h" }); inline(h, heading[1]); root.append(h); continue; }
    if (!line.trim()) { paragraph = null; continue; }
    if (!paragraph) { paragraph = el(doc, "p"); root.append(paragraph); } else paragraph.append(el(doc, "br"));
    inline(paragraph, line);
  }
  return root;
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
      placeholder: "Search, open, or ask Lima", autocomplete: "off", spellcheck: "false" });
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
    // What a Quick Ask shares beyond the question (a page or a selection).
    this.contextChip = el(doc, "div", { id: "lima-search-context", hidden: true });
    this.results = el(doc, "div", { id: "lima-search-results", role: "listbox", "aria-label": "Results" });
    this.status = el(doc, "div", { id: "lima-search-status", role: "status", hidden: true });
    this.live = el(doc, "div", { id: "lima-search-live", class: "lima-s-visually-hidden", "aria-live": "polite" });
    // Scopes the user started typing ("@no" → @notes); Tab completes.
    this.scopeHint = el(doc, "div", { id: "lima-search-scope-hint", hidden: true });
    this.foot = el(doc, "div", { id: "lima-search-foot", "aria-hidden": "true" });
    this.panel = el(doc, "div", { id: "lima-search", role: "dialog", "aria-label": "Lima Search" },
      el(doc, "div", { id: "lima-search-field" }, this.mark, this.scope, this.input, this.spinner, this.where),
      this.scopeHint, this.contextChip, this.status, this.results, this.live, this.foot);
    this.scrim = el(doc, "div", { id: "lima-search-scrim", hidden: true, onpointerdown: event => { if (event.target === this.scrim) this.close(); } }, this.panel);
    doc.documentElement.append(this.scrim);

    this.input.addEventListener("input", () => {
      this.answering = null;
      this.actionsFor = null;
      this.selectedKey = null;
      this.clearStatus();
      this.takeScope();
      this.query();
    });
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
   * The chip says exactly what Quick Ask will share. Opening again while
   * open keeps the query and returns focus to the input. */
  open(initial = "", { context = null, ask = null, mode = "new", target = null, summoned = false } = {}) {
    if (this.isOpen && !initial && !context && !ask && !target) {
      this.input.focus();
      return;
    }
    const started = this.win.performance.now();
    this.workspace = this.workspaceContext();
    this.setMode(mode === "here" ? "here" : this.workspace && mode === "new" ? "workspace" : "new");
    this.selectedEngine().then(async engine => {
      this.engineName = engine?.name;
      this.engineIcon = await Promise.resolve(engine?.getIconURL?.(16)).catch(() => null) || null;
      if (this.isOpen && !this.answering && this.set) {
        for (const item of [...this.set.best, ...this.set.ai]) if (item.key === "web") { item.subtitle = this.webSubtitle(); item.image = this.engineIcon; }
        this.paint();
      }
    }).catch(() => {});
    this.applyTheme();
    this.previousFocus = this.doc.activeElement;
    this.scrim.hidden = false;
    this.target = target && this.allowed(target) ? target : null;
    this.summoned = summoned;
    this.clipKind = null;
    this.pendingCommand = null;
    this.confirming = null;
    this.followUp = null;
    this.actionsFor = null;
    this.input.value = initial;
    this.selectedKey = null;
    this.answering = null;
    this.running = false;
    this.clearStatus();
    this.setContext(context);
    this.paintScope();
    this.takeScope();
    this.input.focus();
    this.input.select();
    if (ask) this.quickAsk(ask);
    else this.query();
    this.metrics.open = this.win.performance.now() - started;
  }

  /** The Lima workspace the current tab belongs to, if any. */
  workspaceContext() {
    if (this.private) return null;
    try {
      const tab = this.win.gBrowser.selectedTab;
      const id = lazy.LimaWorkspaces.workspaceForTab(tab);
      if (!id) return null;
      const folder = lazy.LimaWorkspaces.folderFor(id, "folder", this.win);
      return { id, name: folder?.label || "this workspace" };
    } catch { return null; }
  }

  setMode(mode) {
    this.mode = ["here", "workspace"].includes(mode) ? mode : "new";
    const doc = this.doc;
    this.where.hidden = false;
    this.where.dataset.mode = this.mode;
    const label = this.mode === "here" ? "This tab" : this.mode === "workspace" ? `In ${this.workspace?.name ?? "workspace"}` : "New tab";
    this.where.replaceChildren(glyph(doc, this.mode === "here" ? "tab" : this.mode === "workspace" ? "workspace" : "plus"), el(doc, "span", { text: label }));
    this.where.setAttribute("aria-label", `Pages open: ${label}. Click to change`);
    this.input.placeholder = this.mode === "here" ? "Edit the address, search, or ask Lima"
      : this.mode === "workspace" ? `Search ${this.workspace?.name ?? "this workspace"} and everything else`
      : this.private ? "Search the web or enter an address" : "Search, open, or ask Lima";
  }

  cycleMode() {
    const modes = ["new", "here", ...(this.workspace ? ["workspace"] : [])];
    this.setMode(modes[(modes.indexOf(this.mode) + 1) % modes.length]);
    this.paintFoot();
  }

  // MARK: Scopes

  /** Moves a typed scope (`@tabs `, a leading `>` or `?`) into the token. */
  takeScope() {
    const value = this.input.value;
    const lead = value.match(/^\s*([>?])\s*/);
    const word = value.match(/(^|\s)@([a-z]+)\s/i);
    let target = null, rest = value;
    if (lead && !this.target) { target = lead[1] === ">" ? "commands" : "ask"; rest = value.slice(lead[0].length); }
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
    if (this.private) return ["tabs", "web", "page", "commands"].includes(target);
    return true;
  }

  applyTarget(target) {
    this.target = target;
    this.pendingCommand = null;
    this.confirming = null;
    if (target !== "ask") this.followUp = null;
    if (target !== "page" && this.context?.kind === "page" && this.context.auto) this.setContext(null);
    this.paintScope();
  }

  /** Searches one scope (or all). Keeps the typed query. */
  setTarget(target) {
    if (!this.allowed(target)) return;
    this.applyTarget(target);
    this.selectedKey = null;
    this.answering = null;
    this.actionsFor = null;
    this.clearStatus();
    this.input.focus();
    this.query();
  }

  cycleTarget(backward) {
    const order = SCOPES.map(scope => scope.id).filter(id => id !== "ask" && this.allowed(id));
    const index = Math.max(0, order.indexOf(this.target));
    this.setTarget(order[(index + (backward ? order.length - 1 : 1)) % order.length]);
  }

  paintScope() {
    const doc = this.doc;
    const command = this.pendingCommand;
    const label = command ? command.title : this.target ? scopeLabel(this.target) : "";
    this.scope.hidden = !label;
    this.scope.dataset.target = this.target ?? "";
    this.scope.replaceChildren(...(label ? [glyph(doc, command ? command.icon ?? "bolt" : SCOPE_ICON[this.target] ?? "search"), el(doc, "span", { text: label })] : []));
    this.scope.setAttribute("aria-label", label ? `Searching ${label}. Remove to search everything` : "");
    if (command) this.input.placeholder = command.input?.placeholder ?? "Details";
    else if (this.target === "commands") this.input.placeholder = "Search commands…";
    else if (this.target === "ask") this.input.placeholder = this.followUp ? "Ask a follow-up…" : "Ask Lima anything…";
    else if (this.target) this.input.placeholder = `Search ${scopeLabel(this.target).toLowerCase()}…`;
    else this.setMode(this.mode);
  }

  paintScopeHint() {
    const partial = this.target ? [] : partialScopes(this.input.value).filter(id => this.allowed(id));
    this.scopeMatches = partial;
    this.scopeHint.hidden = !partial.length;
    this.scopeHint.replaceChildren(...partial.map(id => el(this.doc, "button", { type: "button", class: "lima-s-hint-scope",
      onmousedown: event => event.preventDefault(), onclick: () => this.completeScope(id) },
    glyph(this.doc, SCOPE_ICON[id] ?? "search"), `@${id === "workspace" ? "workspaces" : id}`)),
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

  /** The question as sent, with only the context the chip names, and the
   * previous exchange for a follow-up. */
  prompt(text) {
    const context = this.context;
    let asked = text;
    if (this.followUp) asked = `Earlier question: ${this.followUp.question}\nYour answer: ${this.followUp.answer.slice(0, 6000)}\n\nFollow-up: ${text}`;
    if (!context) return asked;
    const page = `Page: ${context.title || "(untitled)"}\nURL: ${context.url}`;
    if (context.kind === "selection") return `${page}\n\nSelected text:\n"""\n${context.text.slice(0, 12000)}\n"""\n\n${asked}`;
    return `${page}\n\n${asked}`;
  }

  close({ restoreFocus = true } = {}) {
    if (!this.isOpen) return;
    this.scrim.hidden = true;
    this.win.clearTimeout(this.holdTimer);
    this.results.style.removeProperty("min-height");
    this.generation++;
    this.answering = null;
    this.actionsFor = null;
    this.pendingCommand = null;
    this.confirming = null;
    this.spinner.hidden = true;
    this.input.setAttribute("aria-expanded", "false");
    this.setContext(null);
    this.suggester?.stop();
    // Opened with ⌘⇧V from another app: Escape goes back there.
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

    if (this.pendingCommand) return this.commandInput(text, generation);
    if (target === "commands") {
      this.set.setBest([]);
      local(this.commandRows(text, { all: true }));
      run(() => this.capabilityRows(text, { all: true }).then(local));
      this.paint();
      return;
    }
    if (target === "clipboard") return this.clipboardQuery(text, generation);
    if (target === "ask") {
      this.set.setBest(text ? [this.askRow(text, { primary: true })] : []);
      if (text && !this.private) this.set.setAI([this.delegateRow(text)]);
      this.set.titles = ["Ask Lima"];
      this.paint();
      return;
    }
    if (!text) {
      this.set.titles = ["Suggested", "Recent"];
      if (!target) this.set.setBest(this.contextActions());
      this.empty(target, generation);
      return;
    }
    this.set.setBest(this.bestRows(text, target));
    if (!target) this.set.setAI(this.aiRows(text));
    if ((!target && sourceOn("tabs")) || target === "tabs") local(this.tabRows(text).filter(row => !this.set.best.some(best => best.key === row.key)));
    if (!target) local(this.commandRows(text));
    if (!this.private && (!target || target === "notes") && (target || sourceOn("notes"))) run(async () => {
      const response = await lazy.LimaBridge.request("search.query", { query: text, limit: 18, ...(target === "notes" ? { source: "note" } : {}) });
      if (generation !== this.generation) return;
      this.set.learning = response.learning ?? {};
      local(this.limaRows(text, target, response));
    });
    if (target === "files" || (!target && sourceOn("files"))) run(() => this.fileRows(text).then(local), 2500);
    if (target === "workspace" || (!target && sourceOn("workspaces"))) run(() => this.workspaceRows(text).then(local));
    if (target === "history" || target === "bookmarks" || (!target && sourceOn("history"))) run(() => this.historyRows(text, { bookmarksOnly: target === "bookmarks", limit: target ? 30 : 12 }).then(local));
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

  webRow(text, { inAI = false } = {}) {
    return { key: "web", icon: "search", image: this.engineIcon, title: inAI ? `Search the web for “${text}”` : text, subtitle: this.webSubtitle(),
      action: "Search", run: () => this.webSearch(text), browser: true, url: null };
  }

  askRow(text, { primary = false } = {}) {
    return { key: "ask", kind: "ai", icon: "spark", title: primary ? text : "Ask Lima",
      subtitle: this.context ? `Quick answer about ${this.context.kind === "selection" ? "the selected text" : "this page"}` : "Quick answer, without leaving search",
      action: "Ask", shortcut: primary ? null : "⌥↩", inline: true, ai: true, run: () => this.quickAsk(text) };
  }

  delegateRow(text) {
    return { key: "delegate", kind: "ai", icon: "workspace", title: "Assign to an agent", subtitle: "Research, browse or use tools in a workspace",
      action: "Assign", shortcut: "⌘↩", ai: true, run: () => this.assign(text) };
  }

  /** Synchronous, so row one never changes while sources load. */
  bestRows(text, target) {
    // A scope (Notes, Files, Tabs, Workspaces…) shows only its own results.
    if (target && !["page", "web"].includes(target)) return [];
    if (target === "page") {
      const rows = [{ key: "find", icon: "search", title: text, subtitle: "Find on this page", action: "Find", run: () => this.findInPage(text) }];
      if (this.context && !this.private) rows.push(this.askRow(text));
      return rows;
    }
    if (target === "web") return [this.webRow(text)];
    const rows = [];
    // A deterministic answer (2100 / 2, 5 km to mi) is the best match.
    if (Services.prefs.getBoolPref(PREFS.tools, true)) {
      const random = n => { const bytes = new Uint8Array(n); this.win.crypto.getRandomValues(bytes); return bytes; };
      const tool = nativeTool(text, { random });
      if (tool) rows.push({ key: `tool:${tool.tool}`, kind: "tool", icon: "calc", tool, title: tool.title, subtitle: tool.detail,
        action: "Copy", inline: true, copyText: tool.copy, run: () => this.copy(tool.copy, tool.secret ? "Copied" : `Copied ${tool.copy}`) });
    }
    const url = navigationURL(text);
    const tabs = this.tabRows(text, { includeSelected: true });
    if (url) {
      // The address is already open: switch to it instead of a duplicate.
      const open = tabs.find(tab => normalizeURL(tab.url) === normalizeURL(url));
      if (open) rows.push({ ...open, subtitle: `Open tab · ${open.host || url}` });
      else {
        const row = { key: `nav:${url}`, icon: "globe", title: text, subtitle: url, url, action: "Open", browser: true, run: () => this.openURL(url) };
        rows.push(row);
        const generation = this.generation;
        this.pageIcon(url).then(src => {
          if (!src || generation !== this.generation || !this.isOpen) return;
          row.image = src;
          this.paint();
        });
      }
    } else if (!rows.length && sourceOn("tabs")) {
      // A strongly matching open tab beats a duplicate search, unless the
      // query reads as a question or a sentence (obvious web or AI intent).
      const words = text.split(/\s+/).length;
      const intent = aiIntent(text);
      if (words <= 2 && Math.max(intent.ask, intent.task) < 0.5) {
        const strong = tabs.filter(tab => !tab.selected && matchScore(text, tab.title, tab.url) >= 80)
          .sort((a, b) => matchScore(text, b.title, b.url) - matchScore(text, a.title, a.url) || (b.lastUsed ?? 0) - (a.lastUsed ?? 0))[0];
        if (strong) rows.push(strong);
      }
    }
    if (this.context && !this.private) rows.push(this.askRow(text));
    if (!rows.some(row => row.kind === "tab") && !rows.some(row => row.key.startsWith("nav:"))) rows.push(this.webRow(text));
    if (this.private || this.context || url) return rows;
    if (aiSuggestion(text) === "ask" && rows.length < 3) rows.push(this.askRow(text));
    return rows;
  }

  /** Web & AI: whichever of web search, Ask Lima and Assign to an agent
   * Best Match doesn't already offer. */
  aiRows(text) {
    const rows = [];
    if (!this.set.best.some(row => row.key === "web") && !navigationURL(text)) rows.push(this.webRow(text, { inAI: true }));
    if (this.private) return rows;
    if (!this.set.best.some(row => row.key === "ask")) rows.push(this.askRow(text));
    const intent = aiIntent(text);
    if (intent.task >= 0.4 || text.split(/\s+/).length >= 4 || aiSuggestion(text) === "delegate") rows.push(this.delegateRow(text));
    return rows;
  }

  /** Empty query with a selection: actions on it. */
  contextActions() {
    if (this.context?.kind !== "selection" || this.private) return [];
    const text = this.context.text?.trim();
    if (!text) return [];
    const short = text.length > 60 ? `${text.slice(0, 57)}…` : text;
    return [
      { key: "sel:explain", kind: "ai", icon: "spark", title: "Explain", subtitle: short, action: "Ask", inline: true, run: () => this.quickAsk("Explain the selected text simply.") },
      { key: "sel:translate", kind: "ai", icon: "globe", title: "Translate to English", subtitle: short, action: "Ask", inline: true, run: () => this.quickAsk("Translate the selected text to English. Reply with only the translation.") },
      { key: "sel:search", icon: "search", title: "Search the web", subtitle: short, action: "Search", browser: true, run: () => this.webSearch(text.slice(0, 300)) },
      { key: "sel:copy", icon: "copy", title: "Copy as plain text", subtitle: short, action: "Copy", inline: true, run: () => this.copy(text, "Copied") },
    ];
  }

  tabRows(text = "", { includeSelected = false } = {}) {
    const active = this.win.gZenWorkspaces?.activeWorkspace;
    return [...this.win.gBrowser.tabs]
      .filter(tab => !tab.hasAttribute("zen-empty-tab") && (includeSelected || !tab.selected) && !tab.closing)
      .map(tab => {
        const url = lazy.tabURL(tab) ?? tab.linkedBrowser?.currentURI?.spec ?? "";
        const group = tab.group?.label;
        const image = tab.image && /^(data|https?|page-icon|moz-remote-image|chrome|resource):/.test(tab.image) ? tab.image : null;
        let host = "";
        try { host = /^https?:/.test(url) ? new URL(url).host.replace(/^www\./, "") : ""; } catch {}
        const inWorkspace = !!this.workspace && !!tab.closest?.(`zen-folder[lima-workspace="${this.workspace.id}"]`);
        return { key: `tab:${tab.linkedPanel ?? url}`, kind: "tab", icon: "tab", image, title: tab.label, url, group, host, selected: tab.selected,
          subtitle: [group ? `Tab in ${group}` : "Open tab", host].filter(Boolean).join(" · "), action: "Switch to tab", lastUsed: tab.lastAccessed,
          inCurrentWorkspace: inWorkspace || (!this.workspace && !!active && tab.getAttribute("zen-workspace-id") === active),
          closeTab: () => this.win.gBrowser.removeTab(tab, { animate: false }),
          run: () => { this.win.gBrowser.selectedTab = tab; } };
      });
  }

  limaRows(text, target, response) {
    const wanted = target === "notes" ? "note" : target === "files" ? "file" : null;
    const notesOn = target === "notes" || sourceOn("notes");
    const results = response.results
      .filter(r => !["web", "tab"].includes(r.source) && !["agentAsk", "quickAsk", "webSearch", "navigate", "switchTab"].includes(r.action.type))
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
          subtitle: r.subtitle, score: r.score, learned: r.learned, nativeKey: r.key, command,
          url: r.action.type === "openNote" ? `about:lima?note=${encodeURIComponent(r.action.payload.id)}` :
            r.action.type === "openConversation" ? `about:lima?chat=${encodeURIComponent(r.action.payload.id)}` : undefined,
          highlights: r.source === "note" ? text.match(/[\p{L}\p{N}]+/gu) : null,
          action: r.action.type === "openApp" ? "Launch" : command ? "Run" : r.action.type === "copyText" ? "Copy" : "Open",
          run: () => this.runLima(r) };
      });
  }

  /** Firefox's find bar on the current page, already searching for `text`. */
  async findInPage(text) {
    this.close();
    const findbar = await this.win.gBrowser.getFindBar();
    findbar.open();
    findbar._findField.value = text;
    findbar._find?.(text);
    findbar._findField.focus();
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

  async workspaceRows() {
    if (this.private) return [];
    const workspaces = await lazy.LimaBridge.request("workspace.list");
    return workspaces.filter(workspace => !workspace.parentID).map(workspace => ({
      key: `workspace:${workspace.id}`, kind: "workspace", icon: "workspace", title: workspace.name, subtitle: "AI workspace",
      inCurrentWorkspace: workspace.id === this.workspace?.id,
      action: "Open", run: () => lazy.LimaTabs.openOrFocus(this.win, workspaceURL(workspace)),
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

  async historyRows(text, { bookmarksOnly = false, limit = 12 } = {}) {
    if (this.private) return [];
    const db = await lazy.PlacesUtils.promiseDBConnection();
    const like = `%${text.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    const rows = await db.executeCached(
      `SELECT h.url, h.title, h.frecency, h.last_visit_date, (SELECT 1 FROM moz_bookmarks b WHERE b.fk = h.id LIMIT 1) AS bookmarked
         FROM moz_places h
        WHERE h.hidden = 0 AND h.url NOT LIKE 'about:lima%' AND (h.title LIKE :like ESCAPE '\\' OR h.url LIKE :like ESCAPE '\\')
          ${bookmarksOnly ? "AND EXISTS (SELECT 1 FROM moz_bookmarks b WHERE b.fk = h.id)" : ""}
        ORDER BY bookmarked DESC, h.frecency DESC LIMIT ${Math.max(1, Math.min(50, limit))}`, { like });
    return rows.map(row => {
      const url = row.getResultByName("url");
      const bookmarked = !!row.getResultByName("bookmarked");
      let host = url;
      try { host = new URL(url).host.replace(/^www\./, ""); } catch {}
      return { key: `hist:${url}`, kind: bookmarked ? "bookmark" : "history", icon: bookmarked ? "bookmark" : "history",
        title: row.getResultByName("title") || url, url, subtitle: `${bookmarked ? "Bookmark" : "Recent website"} · ${host}`, action: "Visit", browser: true,
        frecency: row.getResultByName("frecency"), lastUsed: (row.getResultByName("last_visit_date") ?? 0) / 1000,
        run: () => this.openURL(url) };
    });
  }

  /** Empty query: up to four recent destinations (Settings can turn them
   * off). With a scope and no text, that scope's recent items. */
  async empty(target, generation) {
    const recent = target || Services.prefs.getBoolPref(PREFS.recent, true);
    this.set.loading = !this.private && recent;
    this.paint();
    if (this.private || !recent) return;
    const tabs = this.tabRows().filter(tab => /^(https?:|about:lima\?)/.test(tab.url)).map(tab => ({ ...tab, when: tab.lastUsed }));
    let rows = [];
    try {
      if (target === "tabs") rows = tabs;
      else if (target === "history" || target === "bookmarks") rows = (await this.historyRows("", { bookmarksOnly: target === "bookmarks", limit: 8 }))
        .map(row => ({ ...row, when: row.lastUsed || Date.now() - 1000 }));
      else if (target === "files" || target === "page" || target === "web") rows = [];
      else {
        const [notes, chats, workspaces] = await Promise.all([
          lazy.LimaBridge.request("notes.list").catch(() => []),
          lazy.LimaBridge.request("chat.list").catch(() => []),
          lazy.LimaBridge.request("workspace.list").catch(() => []),
        ]);
        const chatsByID = new Map(chats.map(chat => [chat.id, chat]));
        const open = url => () => lazy.LimaTabs.openOrFocus(this.win, url);
        const workspaceRows = workspaces.filter(w => !w.parentID).map(w => {
          const chat = chatsByID.get(w.conversationID);
          const url = workspaceURL(w);
          return { key: `workspace:${w.id}`, kind: "workspace", icon: "workspace", title: w.name, url, when: ms(chat?.updatedAt ?? w.createdAt),
            unfinished: !!chat?.running, subtitle: chat?.running ? "AI workspace · agent working" : "AI workspace", action: "Open", run: open(url) };
        });
        const inWorkspace = new Set(workspaces.map(w => w.conversationID));
        const noteRows = notes.filter(n => !n.trashed && !n.archived).map(n => {
          const url = `about:lima?note=${encodeURIComponent(n.id)}`;
          return { key: `note:${n.id}`, kind: "note", icon: n.kind === "canvas" ? "canvas" : "note", title: n.title || "Untitled", url, when: ms(n.modifiedAt),
            subtitle: "Note", action: "Open", run: open(url) };
        });
        const chatRows = chats.filter(c => !inWorkspace.has(c.id)).map(c => {
          const url = `about:lima?chat=${encodeURIComponent(c.id)}`;
          return { key: `chat:${c.id}`, kind: "chat", icon: "chat", title: c.title, url, when: ms(c.updatedAt), unfinished: !!c.running,
            subtitle: c.running ? "AI chat · working" : "AI chat", action: "Open", run: open(url) };
        });
        rows = target === "notes" ? noteRows : target === "workspace" ? workspaceRows : [...workspaceRows, ...tabs, ...noteRows, ...chatRows];
      }
    } catch {}
    if (generation !== this.generation || this.answering) return;
    this.set.loading = false;
    this.set.local = recentDestinations(rows, target ? INITIAL_LIMIT : undefined);
    this.paint();
  }

  // MARK: Clipboard

  /** @clipboard (⌘⇧V): what you copied, newest first, pinned on top. */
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

  /** ↩ on a clipboard item: pasted into the app you came from (⌘⇧V), or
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
      entry.kind !== "image" ? { key: "act:note", icon: "note", title: "Save to note", action: "Save", run: async () => {
        const note = await lazy.LimaBridge.request("notes.create", { title: entry.text.split("\n")[0].slice(0, 60) || "Clipboard", markdown: entry.kind === "code" ? `\`\`\`\n${entry.text}\n\`\`\`` : entry.text });
        lazy.LimaTabs.openOrFocus(this.win, `about:lima?note=${encodeURIComponent(note.id)}`);
      } } : null,
      { key: "act:delete", icon: "trash", title: "Delete from history", action: "Delete", inline: true,
        run: async () => { await lazy.LimaBridge.request("clipboard.delete", { id: entry.id }); this.actionsFor = null; this.query(); } },
    ].filter(Boolean);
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

  /** Lima's own commands, with natural-language aliases. */
  builtinCommands() {
    const open = url => () => lazy.LimaTabs.openOrFocus(this.win, url);
    const theme = value => () => {
      Services.prefs.setStringPref("lima.theme", value);
      return { notice: value === "system" ? "Matching macOS" : `${value === "dark" ? "Dark" : "Light"} appearance` };
    };
    const commands = [
      { id: "note", title: "Create note", icon: "note", aliases: ["new note", "write a note", "notebook"], run: async () => {
        const note = await lazy.LimaBridge.request("notes.create", { title: "Untitled", markdown: "" });
        lazy.LimaTabs.openOrFocus(this.win, `about:lima?note=${encodeURIComponent(note.id)}`);
      } },
      { id: "workspace", title: "Create AI workspace", icon: "workspace", aliases: ["new workspace", "new agent", "start a project"], capability: "workspace.new" },
      { id: "chat", title: "New AI chat", icon: "chat", aliases: ["chat", "talk to claude", "codex", "opencode"], run: open("about:lima?chat=new") },
      { id: "companion", title: "Ask the Companion", icon: "spark", aliases: ["pip", "delegate", "hand off"], run: () => this.win.dispatchEvent(new this.win.CustomEvent("LimaAssistantOpen", { detail: {} })) },
      { id: "mini", title: "Open Mini Lima", icon: "web", aliases: ["mini window", "quick view", "small window", "floating window"], run: () => lazy.LimaMini.open() },
      { id: "private", title: "Open private window", icon: "key", aliases: ["incognito", "private browsing", "new private window"], private: true, run: () => this.win.OpenBrowserWindow({ private: true }) },
      { id: "reopen", title: "Reopen closed tab", icon: "undo", aliases: ["undo close tab", "restore tab", "bring back tab"], private: true, run: () => this.win.undoCloseTab() },
      { id: "close-others", title: "Close other tabs", icon: "close", aliases: ["clean up tabs", "close all tabs", "declutter"], private: true,
        confirm: () => {
          const count = this.otherTabs().length;
          return count ? `Close ${count} other tab${count === 1 ? "" : "s"} in this space? Pinned tabs and workspaces stay.` : null;
        },
        run: () => { const tabs = this.otherTabs(); this.win.gBrowser.removeTabs(tabs, { animate: false }); return { notice: `Closed ${tabs.length} tab${tabs.length === 1 ? "" : "s"}` }; } },
      { id: "mute", title: "Mute sound", icon: "mute", aliases: ["mute", "silence", "turn off audio", "quiet", "shh"], capability: "audio.volume", input: "mute" },
      { id: "output", title: "Change audio output", icon: "audio", aliases: ["speakers", "headphones", "airpods", "sound output", "audio device"], capability: "audio.output" },
      { id: "volume", title: "Set volume", icon: "volume", aliases: ["volume", "louder", "quieter", "turn it up", "turn it down"], capability: "audio.volume" },
      { id: "playpause", title: "Play or pause music", icon: "play", aliases: ["play", "pause", "music", "resume", "stop music"], capability: "media.playpause" },
      { id: "next", title: "Next track", icon: "next", aliases: ["skip", "next song"], capability: "media.next" },
      { id: "clipboard", title: "Clipboard history", icon: "copy", aliases: ["paste", "copied", "clipboard", "pasteboard"], run: () => {
        this.win.setTimeout(() => LimaSearchPanel.open(this.win, "", { target: "clipboard" }), 0);
      } },
      { id: "extract", title: "Extract text from screen", icon: "paragraph", aliases: ["ocr", "copy text from screen", "read screen", "scan qr", "qr code", "screenshot text"], run: async () => {
        const record = await lazy.LimaBridge.request("capture.take", { mode: "region" });
        openExtraction(this.win, record.id);
      } },
      { id: "teach", title: "Teach Lima a task", icon: "spark", aliases: ["record", "automate", "automation", "macro", "teach", "repeat this"], run: () => lazy.LimaTeach.start(this.win) },
      { id: "automations", title: "Your automations", icon: "bolt", aliases: ["automations", "recorded tasks", "macros"], run: () => lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=automations") },
      { id: "briefing", title: "Daily briefing", icon: "calendar", aliases: ["briefing", "my day", "good morning", "what's next", "agenda"], run: () => lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=briefing") },
      { id: "tools", title: "Lima tools", icon: "app", aliases: ["tools", "features", "what can lima do", "autonomous", "help"], run: () => lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=tools") },
      { id: "rewind", title: "Browsing Rewind", icon: "history", aliases: ["recently closed", "closed tabs", "reopen", "restore tabs", "history timeline"], run: () => lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=rewind") },
      { id: "cleanup", title: "Clean up tabs", icon: "check", aliases: ["organize tabs", "tidy tabs", "declutter", "duplicate tabs", "too many tabs"], run: () => lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=cleanup") },
      { id: "recipe", title: "Import recipe from this page", icon: "note", aliases: ["save recipe", "recipe", "cooking"], run: async () => {
        const result = await lazy.LimaRecipes.importFrom(this.win);
        if (result?.error) return { notice: result.error };
        return null;
      } },
      { id: "research", title: "New research board", icon: "canvas", aliases: ["research", "compare options", "research board"], capability: "research.new" },
      { id: "dictation", title: "Start dictation", icon: "mic", aliases: ["dictate", "voice", "transcribe", "speak"], run: () => lazy.toggleDictation(this.win) },
      { id: "schedules", title: "View scheduled tasks", icon: "calendar", aliases: ["schedules", "automations", "recurring", "cron"], run: open("about:lima?view=schedules") },
      { id: "downloads", title: "Show downloads", icon: "download", aliases: ["downloads", "downloaded files"], private: true, run: () => lazy.LimaTabs.openOrFocus(this.win, "about:downloads") },
      { id: "dark", title: "Use dark appearance", icon: "moon", aliases: ["dark mode", "night mode", "theme dark"], run: theme("dark") },
      { id: "light", title: "Use light appearance", icon: "moon", aliases: ["light mode", "day mode", "theme light"], run: theme("light") },
      { id: "system", title: "Match macOS appearance", icon: "moon", aliases: ["auto theme", "system theme"], run: theme("system") },
      { id: "settings", title: "Open settings", icon: "sliders", aliases: ["preferences", "settings", "options"], run: open("about:lima?view=integrations") },
      ...SETTINGS.map(([section, title, words]) => ({ id: `settings:${section}`, title, icon: "sliders", aliases: words.split(" "), settings: true,
        run: open(`about:lima?view=integrations&section=${section}`) })),
    ];
    return this.private ? commands.filter(command => command.private) : commands;
  }

  otherTabs() {
    const gBrowser = this.win.gBrowser;
    return [...gBrowser.visibleTabs].filter(tab => tab !== gBrowser.selectedTab && !tab.pinned && !tab.hasAttribute("zen-essential")
      && !tab.hasAttribute("zen-empty-tab") && !tab.group && !tab.closing);
  }

  /** How well `text` names a command: its title or any alias. */
  commandScore(text, command) {
    if (!text) return 1;
    const scores = [command.title, ...(command.aliases ?? [])].map(name => matchScore(text, name));
    return Math.max(...scores);
  }

  commandRow(command, score) {
    const onSettings = /^about:(lima\?view=integrations|preferences|settings)/.test(this.win.gBrowser.currentURI?.spec ?? "");
    return { key: `cmd:${command.id}`, kind: "command", icon: command.icon ?? "bolt", title: command.title,
      subtitle: command.settings ? "Settings" : "Command", action: "Run", command: true, matched: score,
      inline: !!command.confirm || !!command.capability,
      // Opened over Settings, settings pages rank higher.
      inCurrentWorkspace: !!command.settings && onSettings,
      run: () => this.runCommand(command) };
  }

  /** Built-in commands matching `text` (all of them for an empty query in
   * the command scope). In All, only strong matches show. */
  commandRows(text, { all = false } = {}) {
    const rows = [];
    for (const command of this.builtinCommands()) {
      const score = this.commandScore(text, command);
      if (!(all ? score > 0 : score >= 62)) continue;
      const row = this.commandRow(command, score);
      // The ranker scores titles; a match through an alias ("mute",
      // "silence") ranks as strongly, through the row's own score.
      const alias = text && score > matchScore(text, command.title) ? command.aliases.find(name => matchScore(text, name) === score) : null;
      if (alias) Object.assign(row, { score: score * 14, subtitle: matchScore(text, command.title) ? row.subtitle : `${row.subtitle} · “${alias}”` });
      if (!text) row.score = 600;
      rows.push(row);
    }
    return rows;
  }

  /** Lima's capabilities (screenshots, generators, apps…) for the command
   * scope; in All they arrive through search.query. */
  async capabilityRows(text) {
    if (this.private) return [];
    const builtins = new Set(this.builtinCommands().map(command => command.capability).filter(Boolean));
    const manifest = await this.manifest();
    return manifest.filter(item => item.surfaces?.search !== false && !builtins.has(item.id)).map(item => {
      const score = text ? Math.max(matchScore(text, item.title), ...item.keywords.map(word => matchScore(text, word))) : 1;
      if (!score) return null;
      return { key: `cap:${item.id}`, kind: "command", icon: item.icon || "bolt", title: item.title, subtitle: item.summary, action: "Run", command: true,
        inline: true, score: text ? 700 + score : 500, run: () => this.runCommand({ id: item.id, title: item.title, icon: item.icon, capability: item.id }) };
    }).filter(Boolean);
  }

  /** Runs a command. One that needs details asks for them in place; one
   * that can't be undone asks first. */
  async runCommand(command) {
    if (command.confirm && this.confirming !== command.id) {
      const question = command.confirm();
      if (!question) return this.flash("Nothing to close");
      this.confirming = command.id;
      this.setStatus("ask", question, "Press ↩ again to confirm.",
        this.button("Confirm", () => this.runCommand(command), true), this.button("Cancel", () => { this.confirming = null; this.clearStatus(); this.input.focus(); }));
      return;
    }
    this.confirming = null;
    if (command.capability) {
      const capability = (await this.manifest()).find(item => item.id === command.capability);
      const input = command.input ?? "";
      if (capability?.input && !input) return this.askForInput({ ...command, input: capability.input, title: capability.title || command.title });
      return this.runCapability(command.capability, input);
    }
    this.close({ restoreFocus: false });
    const result = await command.run();
    if (result?.notice) this.notify(result.notice);
    return result;
  }

  /** A command that needs details: the token becomes the command, the
   * input asks for its details, and Enter runs it. */
  askForInput(command) {
    this.pendingCommand = command;
    this.target = "commands";
    this.input.value = "";
    this.paintScope();
    this.selectedKey = null;
    this.clearStatus();
    this.input.focus();
    this.query();
  }

  async commandInput(text, generation) {
    const command = this.pendingCommand;
    this.set.titles = [command.title];
    const run = input => ({ key: `run:${input}`, kind: "command", icon: command.icon ?? "bolt", title: input || `Run ${command.title}`,
      subtitle: input ? command.title : command.input?.required ? command.input.placeholder : "Without details", action: "Run", inline: true, command: true,
      run: () => this.runCapability(command.capability ?? command.id, input) });
    if ((command.capability ?? command.id) === "audio.output") {
      // Devices to choose from, filtered as you type.
      this.set.setBest([]);
      this.set.loading = true;
      this.paint();
      const devices = await lazy.LimaBridge.request("audio.outputs").catch(() => []);
      if (generation !== this.generation) return;
      this.set.loading = false;
      this.set.setBest(devices.filter(device => !text || matchScore(text, device.name) > 0).slice(0, 8).map(device => ({
        ...run(device.name), key: `device:${device.id ?? device.name}`, icon: "audio", subtitle: device.isDefault || device.default ? "Current output" : "Audio output" })));
      this.paint();
      return;
    }
    this.set.setBest(text || !command.input?.required ? [run(text)] : []);
    this.paint();
  }

  async runCapability(id, input = "") {
    const q = encodeURIComponent;
    this.setStatus("busy", "Running command…");
    const executionId = Services.uuid.generateUUID().toString().slice(1, -1);
    const result = await lazy.LimaBridge.request("capabilities.run", { id, input, executionId });
    this.pendingCommand = null;
    if (result?.type === "open") { this.close({ restoreFocus: false }); return lazy.LimaTabs.openOrFocus(this.win, result.url); }
    if (result?.type === "notice") { this.close(); this.notify(result.message); return result; }
    if (result?.type === "text") {
      // A short answer (a password, a format) stays in Search with Copy.
      this.setStatus("ok", result.text.length > 240 ? `${result.text.slice(0, 237)}…` : result.text, "",
        this.button("Copy", () => this.copy(result.text, "Copied"), true));
      return result;
    }
    // Other results open their result tab, which reads this execution;
    // opening or refreshing it never runs the command again.
    this.close({ restoreFocus: false });
    return lazy.LimaTabs.openOrFocus(this.win, `about:lima?run=${q(id)}&execution=${q(executionId)}${input ? `&input=${q(input)}` : ""}`);
  }

  /** A short confirmation after Search has closed. */
  notify(message) {
    import("resource://lima/LimaSidebar.sys.mjs").then(({ showSidebarNotice }) => showSidebarNotice(this.win, { title: message, tone: "ok" })).catch(() => {});
  }

  // MARK: Actions

  /** Opens a web address: in a new tab, this tab, the workspace Search was
   * opened from, or the background (⌘⇧↩). */
  openURL(url, postData = null) {
    if (!/^https?:\/\//i.test(url)) throw new Error("Lima only opens web addresses from Search.");
    const background = !!this.background;
    this.background = false;
    const where = this.overrideWhere ?? this.mode;
    this.overrideWhere = null;
    const current = this.win.gBrowser.selectedTab;
    if (where === "mini") return lazy.LimaMini.open(url);
    if (where === "here" && !background && !current.pinned && !current.hasAttribute("zen-essential")) {
      return this.win.openTrustedLinkIn(url, "current", { postData });
    }
    // A new tab; from a workspace, it joins that workspace's Tabs folder.
    let opened = null;
    const take = event => { opened = event.target; };
    this.win.gBrowser.tabContainer.addEventListener("TabOpen", take, { once: true });
    try { this.win.openTrustedLinkIn(url, "tab", { postData, inBackground: background }); }
    finally { this.win.gBrowser.tabContainer.removeEventListener("TabOpen", take); }
    if (opened && where === "workspace" && this.workspace) {
      const folder = lazy.LimaWorkspaces.folderFor(this.workspace.id, "tabs", this.win) ?? lazy.LimaWorkspaces.folderFor(this.workspace.id, "folder", this.win);
      if (folder) try { lazy.preserveFolderDisclosure(folder, () => folder.addTabs([opened])); } catch {}
    }
    return opened;
  }

  async webSearch(text) {
    const engine = await this.selectedEngine();
    const submission = engine?.getSubmission(text);
    if (!submission?.uri) throw new Error("Choose a default search engine in Settings.");
    this.openURL(submission.uri.spec, submission.postData);
  }

  /** Continue in AI Chat: a new chat tab with the question. */
  ask(text = this.prompt(this.text())) {
    if (this.private) return;
    this.close({ restoreFocus: false });
    lazy.LimaTabs.openOrFocus(this.win, text ? `about:lima?chat=new&prompt=${encodeURIComponent(text)}` : "about:lima?chat=new");
  }

  /** ⌘↩ Assign to an agent: the Companion takes the request (it decides
   * whether an existing workspace fits or a new one is needed) and starts
   * on it right away. */
  assign(text = this.text()) {
    if (this.private || !text) return;
    const request = this.context ? `${text}\n\n${this.context.kind === "selection" ? `Selected text from ${this.context.url}:\n"""\n${this.context.text.slice(0, 8000)}\n"""` : `Page: ${this.context.title}\n${this.context.url}`}` : text;
    this.close({ restoreFocus: false });
    this.win.dispatchEvent(new this.win.CustomEvent("LimaAssistantOpen", { detail: { draft: request, send: true } }));
  }

  async runLima(result) {
    const p = result.action.payload ?? {};
    const q = encodeURIComponent;
    switch (result.action.type) {
      case "openNote": return lazy.LimaTabs.openOrFocus(this.win, `about:lima?note=${q(p.id)}`);
      case "openConversation": return lazy.LimaTabs.openOrFocus(this.win, `about:lima?chat=${q(p.id)}`);
      case "openReport": return lazy.LimaTabs.openOrFocus(this.win, `about:lima?view=context&report=${q(p.id)}`);
      case "openContext": return lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=activity");
      case "openApp": return lazy.LimaBridge.request("system.openApp", { path: p.path });
      case "copyText": return clipboard().copyString(p.text ?? result.title);
      case "runCapability": return this.runCommand({ id: p.id, title: result.title, capability: p.id });
    }
    return null;
  }

  manifest() {
    this.capabilities ??= lazy.LimaBridge.request("capabilities.list").catch(() => { this.capabilities = null; return []; });
    return this.capabilities;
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
    if (item.key === MORE) return this.showMore();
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
        lazy.LimaBridge.request("search.select", { key: item.nativeKey ?? `local:${item.learningKey}`, query }).catch(() => {});
      }
      if (!this.isOpen) try { this.win.gBrowser.selectedBrowser.focus(); } catch {}
    } catch (error) {
      dump(`[lima] search action failed: ${error?.message ?? error}\n`);
      this.fail(item, error);
    } finally {
      this.running = false;
    }
  }

  showMore() {
    const index = this.items.findIndex(item => item.key === MORE);
    this.set.expand();
    this.paint();
    this.selectedKey = this.items[Math.max(0, index)]?.key ?? this.selectedKey;
    this.paint();
  }

  /** → on a row: what else it can do, in place of the results. */
  rowActions(item) {
    const doc = this.doc;
    const actions = [];
    const where = (label, icon, value, background = false) => ({ key: `act:${label}`, icon, title: label, action: "Open", run: () => {
      this.overrideWhere = value; this.background = background; return item.run();
    } });
    if (item.clip) actions.push(...this.clipActions(item));
    else if (item.browser) {
      actions.push(where("Open in a new tab", "plus", "new"), where("Open in this tab", "tab", "here"), where("Open in the background", "tab", "new", true));
      if (this.workspace) actions.push(where(`Open in ${this.workspace.name}`, "workspace", "workspace"));
      if (!this.private) actions.push(where("Open in Mini Lima", "web", "mini"));
    } else if (item.kind === "tab") {
      actions.push({ key: "act:switch", icon: "tab", title: "Switch to tab", action: "Switch", run: item.run });
      actions.push({ key: "act:close", icon: "close", title: "Close tab", action: "Close", inline: true, run: () => { this.actionsFor = null; this.closeTab(item); } });
    } else if (!item.ai && item.key !== MORE) actions.push({ key: "act:open", icon: item.icon ?? "search", title: item.action ?? "Open", action: item.action ?? "Open", run: item.run, inline: item.inline });
    const copyable = item.copyText ?? item.url;
    if (copyable) actions.push({ key: "act:copy", icon: "copy", title: item.url ? "Copy link" : "Copy", action: "Copy", inline: true, run: () => this.copy(copyable, item.url ? "Link copied" : "Copied") });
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

  // MARK: Inline status, Quick Ask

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

  /** Streams a Quick Ask answer in place of the results. Escape returns to
   * them; closing ignores the rest of the stream. */
  async quickAsk(text) {
    if (this.private || !text) return;
    const doc = this.doc;
    const generation = ++this.generation;
    const requestId = Services.uuid.generateUUID().toString().slice(1, -1);
    const provider = Services.prefs.getStringPref("lima.agent.provider", "claude");
    const model = Services.prefs.getStringPref(`lima.agent.model.${provider}`, "default");
    const asked = this.prompt(text);
    this.answering = { text, requestId };
    this.actionsFor = null;
    this.items = [];
    this.input.removeAttribute("aria-activedescendant");
    this.spinner.hidden = false;
    const answer = el(doc, "div", { class: "lima-s-answer-text", "aria-live": "polite", tabindex: "0" });
    const actions = el(doc, "div", { class: "lima-s-answer-actions", hidden: true });
    const meta = el(doc, "span", { class: "lima-s-answer-meta", text: "Lima is answering…" });
    this.clearStatus();
    this.resize(() => this.results.replaceChildren(el(doc, "div", { class: "lima-s-answer", role: "region", "aria-label": "Lima's answer" },
      el(doc, "div", { class: "lima-s-answer-head" }, glyph(doc, "spark"), el(doc, "span", { class: "lima-s-answer-question", text: text })),
      answer, el(doc, "div", { class: "lima-s-answer-foot" }, meta, actions),
      el(doc, "p", { class: "lima-s-disclaimer", text: "Quick answers don't browse or use tools. AI can make mistakes." }))));
    this.paintFoot();
    let streamed = "";
    const current = () => generation === this.generation && this.answering?.requestId === requestId;
    const show = value => answer.replaceChildren(markdown(doc, value));
    const off = lazy.LimaBridge.onEvent(message => {
      if (message.event !== "quickAsk.delta" || message.data?.requestId !== requestId || !current()) return;
      streamed += message.data.text;
      show(streamed);
    });
    const done = (final, ...buttons) => {
      off();
      if (!current()) return;
      this.spinner.hidden = true;
      if (final !== undefined) show(final);
      actions.replaceChildren(...buttons.filter(Boolean));
      actions.hidden = false;
    };
    const chat = () => this.button("Continue in AI Chat", () => this.ask(asked));
    const agent = () => this.button("Assign to an agent", () => this.assign(text));
    try {
      const result = await lazy.LimaBridge.request("quickAsk", { requestId, prompt: asked, provider, ...(model !== "default" ? { model } : {}) });
      if (result?.error) {
        meta.textContent = "Couldn't get an answer.";
        answer.textContent = friendlyError(result.error.message || "The AI provider didn't answer.");
        answer.dataset.tone = "bad";
        done(undefined, this.button("Retry", () => this.quickAsk(text), true), chat(),
          this.button("Open settings", () => { this.close(); lazy.LimaTabs.openOrFocus(this.win, "about:lima?view=integrations&section=agents"); }));
        return;
      }
      meta.textContent = this.context ? "Quick answer · shared what the chip shows" : "Quick answer · no page or file access";
      const final = result?.text ?? streamed;
      this.answering.answer = final;
      done(final, this.button("Copy", () => { clipboard().copyString(final); meta.textContent = "Copied"; }, true),
        this.button("Ask a follow-up", () => this.startFollowUp(text, final)), chat(), agent());
    } catch (error) {
      meta.textContent = "Couldn't get an answer.";
      answer.textContent = friendlyError(error);
      answer.dataset.tone = "bad";
      done(undefined, this.button("Retry", () => this.quickAsk(text), true), chat(), agent());
    }
  }

  startFollowUp(question, answer) {
    this.followUp = { question, answer };
    this.answering = null;
    this.input.value = "";
    this.applyTarget("ask");
    this.input.focus();
    this.query();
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
    if (this.answering || this.actionsFor) return;
    this.resize(() => this.paintRows());
  }

  row(item, index) {
    const doc = this.doc;
    const selected = item.key === this.selectedKey;
    const kind = item.kind ?? item.key.split(":")[0];
    const title = el(doc, "span", { class: "lima-s-title" });
    if (item.parts) for (const part of item.parts) title.append(part.strong ? el(doc, "strong", { text: part.text }) : part.text);
    else title.textContent = item.title;
    const tool = item.tool;
    const swatch = tool?.swatch ?? item.swatch;
    const icon = swatch ? el(doc, "span", { class: "lima-s-swatch" })
      : item.image ? picture(doc, item.image, item.icon) : glyph(doc, item.icon ?? "search");
    if (swatch) icon.style.background = swatch;
    const trailing = selected
      ? el(doc, "span", { class: "lima-s-action", "aria-hidden": "true" }, el(doc, "kbd", { text: "↩" }), ` ${item.action ?? "Open"}`)
      : item.shortcut ? el(doc, "span", { class: "lima-s-shortcut", "aria-hidden": "true" }, el(doc, "kbd", { text: item.shortcut }))
        : (item.when ?? item.lastUsed) && item.kind !== "tab" ? el(doc, "span", { class: "lima-s-when", text: ago(item.when ?? item.lastUsed) }) : null;
    return el(doc, "div", { id: `lima-s-option-${index}`, class: `lima-s-row${item.key === MORE ? " lima-s-more" : ""}${tool ? " lima-s-tool" : ""}`,
      role: "option", "aria-selected": String(selected), "data-key": item.key, "data-kind": kind,
      onmousemove: () => { if (this.selectedKey !== item.key) this.select(item.key); },
      onmousedown: event => { event.preventDefault(); this.activate(item); } },
      el(doc, "span", { class: "lima-s-icon", "data-kind": kind }, icon),
      el(doc, "span", { class: "lima-s-text" }, title,
        item.subtitle ? el(doc, "span", { class: "lima-s-sub" }, this.highlight(item.subtitle, item.highlights)) : null),
      trailing,
      item.closeTab ? el(doc, "button", { type: "button", class: "lima-s-close", title: "Close tab (⌘⌫)", "aria-label": `Close ${item.title}`,
        onmousedown: event => { event.preventDefault(); event.stopPropagation(); this.closeTab(item); } }, "×") : null);
  }

  paintRows() {
    const doc = this.doc;
    const text = this.text();
    const { sections, headings, hidden, reserve } = this.set.layout();
    this.items = sections.flatMap(section => section.items);
    if (hidden) this.items.push({ key: MORE, icon: "chevron", title: `Show ${hidden} more result${hidden === 1 ? "" : "s"}`, action: "Show" });
    if (!this.items.some(item => item.key === this.selectedKey)) this.selectedKey = this.items[0]?.key ?? null;

    const nodes = [];
    let index = 0;
    for (const section of sections) {
      const label = `lima-s-group-${section.id}`;
      const showHeading = headings || (section.id === "best" && this.set.titles && section.items.length);
      nodes.push(el(doc, "div", { role: "group", "aria-labelledby": showHeading ? label : null, "aria-label": showHeading ? null : section.title, class: "lima-s-section", "data-section": section.id },
        showHeading ? el(doc, "div", { id: label, class: "lima-s-group", role: "presentation", text: section.title }) : null,
        section.items.map(item => this.row(item, index++))));
    }
    if (hidden) nodes.push(this.row(this.items.at(-1), index));
    // Space kept for suggestions still loading, so they don't push rows.
    if (reserve && text) {
      const space = el(doc, "div", { class: "lima-s-reserve", "aria-hidden": "true" });
      space.style.height = `${reserve * 36}px`;
      nodes.push(space);
    }
    if (!this.items.length && !this.set.loading) {
      const hint = this.pendingCommand ? (this.pendingCommand.input?.placeholder ?? "Type the details")
        : this.target === "ask" ? "Type a question, then press ↩" : text ? "No matches" : this.target ? `Type to search ${scopeLabel(this.target).toLowerCase()}` : EMPTY_HINT;
      nodes.push(el(doc, "div", { class: "lima-s-empty", text: hint }));
    }
    if (this.workspace && !this.target && !text) nodes.unshift(el(doc, "div", { class: "lima-s-context-hint" }, glyph(doc, "workspace"),
      el(doc, "span", { text: `Searching ${this.workspace.name} first` })));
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
  }

  /** The footer names only what the current state and selection can do. */
  paintFoot() {
    const doc = this.doc;
    const hint = (key, label) => el(doc, "span", {}, el(doc, "kbd", { text: key }), ` ${label}`);
    const item = this.items.find(entry => entry.key === this.selectedKey);
    const parts = [];
    const text = this.text();
    if (this.answering) {
      if (this.answering.answer !== undefined) parts.push(hint("⌘↩", "Assign to agent"));
      parts.push(hint("esc", "Back to results"));
    } else if (this.actionsFor) {
      parts.push(hint("↑↓", "Navigate"), hint("↩", item?.action ?? "Choose"), hint("esc", "Back"));
    } else if (item?.ai || this.target === "ask") {
      parts.push(hint("↩", item?.action ?? "Ask"));
      if (text && !this.private) parts.push(hint("⌥↩", "Quick answer"), hint("⌘↩", "Assign to agent"));
      parts.push(hint("esc", "Close"));
    } else {
      if (this.items.length > 1) parts.push(hint("↑↓", "Navigate"));
      if (item) parts.push(hint("↩", item.action ?? "Open"));
      if (item?.closeTab) parts.push(hint("⌘⌫", "Close tab"));
      if (!this.pendingCommand) parts.push(hint("⇥", "Scope"));
      if (item && (item.browser || item.kind === "tab")) parts.push(hint("→", "More"));
      parts.push(hint("esc", "Close"));
    }
    this.foot.replaceChildren(...parts);
  }

  highlight(subtitle, words) {
    if (!words?.length) return subtitle;
    const escaped = words.slice(0, 20).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const pattern = new RegExp(`(${escaped.join("|")})`, "giu");
    return subtitle.split(pattern).map((part, index) =>
      index % 2 ? el(this.doc, "mark", { text: part }) : part);
  }

  /** One polite announcement after results settle, not one per source. */
  announce(text) {
    this.win.clearTimeout(this.announceTimer);
    this.announceTimer = this.win.setTimeout(() => {
      if (!this.isOpen || this.answering) return;
      const count = this.items.filter(item => item.key !== MORE).length;
      this.live.textContent = text ? `${count} result${count === 1 ? "" : "s"}` : count ? `${count} recent` : EMPTY_HINT;
    }, 450);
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
    if (!this.actionsFor) this.set.freeze();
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
      if (this.actionsFor) { this.actionsFor = null; this.paint(); }
      else if (this.confirming) { this.confirming = null; this.clearStatus(); }
      else if (this.answering) { this.answering = null; this.generation++; this.spinner.hidden = true; this.query(); }
      else if (this.pendingCommand) { this.pendingCommand = null; this.paintScope(); this.query(); }
      else this.close();
    } else if (event.key === "k" && event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      this.setTarget(this.target === "commands" ? null : "commands");
    } else if (event.key === "Backspace" && !event.metaKey && caretAtStart && (this.target || this.pendingCommand)) {
      event.preventDefault();
      if (this.pendingCommand) { this.pendingCommand = null; this.paintScope(); this.query(); }
      else this.setTarget(null);
    } else if (event.key === "Backspace" && event.metaKey && !this.answering && item?.closeTab && caretAtEnd) {
      event.preventDefault();
      this.closeTab(item);
    } else if (event.key === "c" && event.metaKey && !event.altKey && !this.answering && input.selectionStart === input.selectionEnd
               && (event.shiftKey ? item?.url : item?.copyText ?? item?.url ?? (item?.kind === "suggestion" ? item.title : null))) {
      // ⌘C with nothing selected in the field copies the selected result;
      // ⌘⇧C copies its link.
      event.preventDefault();
      const value = event.shiftKey ? item.url : item.copyText ?? item.url ?? item.title;
      this.copy(value, value === item.url ? "Link copied" : "Copied");
    } else if (event.key === "Tab" && !event.altKey && !event.metaKey && !event.ctrlKey && !this.answering && !this.pendingCommand) {
      event.preventDefault();
      if (this.scopeMatches?.length) { this.completeScope(this.scopeMatches[event.shiftKey ? this.scopeMatches.length - 1 : 0]); return; }
      this.cycleTarget(event.shiftKey);
    } else if (event.key === "ArrowRight" && !event.altKey && !event.metaKey && !this.answering && !this.actionsFor && caretAtEnd && item) {
      if (this.rowActions(item)) event.preventDefault();
    } else if (event.key === "ArrowLeft" && this.actionsFor) {
      event.preventDefault();
      this.actionsFor = null;
      this.paint();
    } else if (event.key === "Enter" && event.metaKey && event.shiftKey) {
      // ⌘⇧↩ opens a browser result in the background.
      event.preventDefault();
      if (item?.browser) { this.background = true; this.activate(item); }
    } else if (event.key === "Enter" && event.metaKey) {
      event.preventDefault();
      const question = this.answering?.text ?? text;
      if (question) this.assign(question);
    } else if (event.key === "Enter" && event.altKey) {
      event.preventDefault();
      if (text) this.quickAsk(text);
    } else if (this.answering && event.key === "Enter") {
      event.preventDefault();
    } else if (this.answering) {
      // Typing a new query leaves the answer; arrows stay in the text field.
    } else if (event.key === " " && item?.clip && !input.value && !this.actionsFor) {
      event.preventDefault();
      this.previewClip(item);
    } else if (event.key === "ArrowDown" || (event.key === "n" && event.ctrlKey)) {
      event.preventDefault();
      const next = this.items[Math.min(this.items.length - 1, index + 1)]?.key;
      if (next) this.select(next);
    } else if (event.key === "ArrowUp" || (event.key === "p" && event.ctrlKey)) {
      event.preventDefault();
      const previous = this.items[Math.max(0, index - 1)]?.key;
      if (previous) this.select(previous);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (this.confirming) {
        const command = this.builtinCommands().find(entry => entry.id === this.confirming);
        if (command) { this.runCommand(command); return; }
      }
      if (item) this.activate(item);
    }
  }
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
    if (!panels.has(win)) panels.set(win, new Panel(win));
    panels.get(win).open(initial, options);
  },

  toggle(win) {
    const panel = panels.get(win);
    if (panel?.isOpen) panel.close();
    else this.open(win);
  },

  /** Timings from the last open and query, for tests and benchmarks. */
  metrics(win) { return { ...(panels.get(win)?.metrics ?? {}) }; },

  /** Lima Search as the address bar: ⌘L and clicks on Zen's URL bar open it
   * with the current address selected, opening pages in this tab. */
  openAddress(win) {
    const url = win.gBrowser.selectedBrowser?.currentURI?.spec ?? "";
    this.open(win, /^https?:/i.test(url) ? url : "", { mode: "here" });
  },

  installAddressBar(win) {
    if (win.limaAddressBar || !Services.prefs.getBoolPref("lima.search.replaceAddressBar", true)) return;
    win.limaAddressBar = true;
    const original = win.openLocation?.bind(win);
    win.openLocation = (...args) => {
      if (!Services.prefs.getBoolPref("lima.search.replaceAddressBar", true)) return original?.(...args);
      LimaSearchPanel.openAddress(win);
      return undefined;
    };
    const urlbar = win.document.getElementById("urlbar");
    const take = event => {
      if (!Services.prefs.getBoolPref("lima.search.replaceAddressBar", true) || event.button > 0) return;
      event.preventDefault();
      event.stopPropagation();
      LimaSearchPanel.openAddress(win);
    };
    urlbar?.addEventListener("mousedown", take, true);
    // Anything else that focuses the address bar (Tab, extensions) lands in Search.
    win.gURLBar?.inputField?.addEventListener("focus", () => {
      if (!Services.prefs.getBoolPref("lima.search.replaceAddressBar", true)) return;
      win.gURLBar.blur();
      LimaSearchPanel.openAddress(win);
    });
  },

  /** ⌘T and Zen's "New Tab" become Lima Search. Pressing ⌘T again while it
   * is open keeps the query and focuses the input. */
  install(win) {
    this.installAddressBar(win);
    // The Daily Briefing, when it's ready: one quiet notice, never a tab.
    if (!win.limaBriefingListener && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      win.limaBriefingListener = true;
      const off = lazy.LimaBridge.onEvent(message => {
        if (message.event !== "briefing.ready" || Services.wm.getMostRecentWindow("navigator:browser") !== win) return;
        const count = message.data?.count ?? 0;
        import("resource://lima/LimaSidebar.sys.mjs").then(({ showSidebarNotice }) => showSidebarNotice(win, {
          title: "Your briefing is ready", detail: count ? `${count} item${count === 1 ? "" : "s"}` : "Nothing needs you today", tone: "ok",
          actions: [["Open", () => lazy.LimaTabs.openOrFocus(win, "about:lima?view=briefing")]],
        })).catch(() => {});
      });
      win.addEventListener("unload", off, { once: true });
    }
    // ⌘⇧H: Browsing Rewind. History menu: the same.
    if (!win.limaRewindKey && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      win.limaRewindKey = true;
      win.addEventListener("keydown", event => {
        if (event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey && event.code === "KeyH") {
          event.preventDefault();
          event.stopPropagation();
          lazy.LimaTabs.openOrFocus(win, "about:lima?view=rewind");
        }
      }, true);
      const history = win.document.getElementById("goPopup") ?? win.document.getElementById("historyMenuPopup");
      if (history && !win.document.getElementById("lima-history-rewind")) {
        const item = win.document.createXULElement("menuitem");
        item.id = "lima-history-rewind";
        item.setAttribute("label", "Browsing Rewind");
        item.setAttribute("key", "");
        item.setAttribute("acceltext", "⇧⌘H");
        item.addEventListener("command", () => lazy.LimaTabs.openOrFocus(win, "about:lima?view=rewind"));
        history.prepend(item, win.document.createXULElement("menuseparator"));
      }
    }
    // ⌘⇧V anywhere (the runtime's shortcut helper): clipboard history in the
    // front Lima window.
    if (!win.limaClipboardListener && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      win.limaClipboardListener = true;
      const off = lazy.LimaBridge.onEvent(message => {
        if (message.event !== "ui.clipboardOpen" && message.event !== "ui.extractOpen") return;
        const front = Services.wm.getMostRecentWindow("navigator:browser");
        const main = front && !front.document.documentElement.hasAttribute("lima-mini") && !lazy.PrivateBrowsingUtils.isWindowPrivate(front) ? front
          : [...Services.wm.getEnumerator("navigator:browser")].find(other => !other.document.documentElement.hasAttribute("lima-mini") && !lazy.PrivateBrowsingUtils.isWindowPrivate(other));
        if (main !== win) return;
        win.focus();
        if (message.event === "ui.extractOpen") { if (typeof message.data?.id === "string") openExtraction(win, message.data.id); return; }
        LimaSearchPanel.open(win, "", { target: "clipboard", summoned: true });
      });
      win.addEventListener("unload", off, { once: true });
    }
    const ui = win.gZenUIManager;
    if (!ui?.handleNewTab || ui.limaWrapped) return;
    const original = ui.handleNewTab.bind(ui);
    ui.handleNewTab = (werePassedURL, searchClipboard, where) => {
      if (!werePassedURL && !searchClipboard && where === "tab" && Services.prefs.getBoolPref("lima.search.replaceNewTab", true)) {
        LimaSearchPanel.open(win);
        return true;
      }
      return original(werePassedURL, searchClipboard, where);
    };
    ui.limaWrapped = true;
  },
};
