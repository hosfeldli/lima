/* Find (⌘F) inside one frame: the find pill (LimaFind) asks, this answers.
 *
 * Three kinds of document, one set of messages:
 *   - a web page (or a Lima page, or a converted document in Lima's viewer):
 *     its rendered text, matched with ui/find-match.sys.mjs; every match
 *     softly highlighted and the current one strongly (CSS Custom
 *     Highlights, so the page's own markup is never touched);
 *   - a PDF in Firefox's viewer: pdf.js's own find controller, driven by
 *     the same events Firefox's find bar sends it;
 *   - a note: the editor's find plugin (ui/note-find.js), which also
 *     replaces.
 *
 * Nothing is kept once the pill closes, and nothing is sent anywhere but
 * the pill in this window. */
import { compileQuery, findMatches, joinSegments, locate, MATCH_LIMIT, sentenceAround, snippet } from "resource://lima/ui/find-match.sys.mjs";

// Not rendered as text, or text you'd edit rather than read.
const SKIP = new Set(["script", "style", "noscript", "template", "head", "textarea", "input", "select", "iframe", "frame", "object",
  "embed", "canvas", "video", "audio", "title", "meta", "link"]);
const BLOCK = "address, article, aside, blockquote, body, caption, dd, details, dialog, div, dl, dt, fieldset, figcaption, figure, footer, " +
  "form, h1, h2, h3, h4, h5, h6, header, hgroup, hr, legend, li, main, nav, ol, p, pre, section, summary, table, tbody, td, tfoot, th, " +
  "thead, tr, ul, button, label, option";
const PDF_PENDING = 3;
const SHEET = `data:text/css,${encodeURIComponent(`
::highlight(lima-find) { background-color: rgb(178 203 103 / .38) !important; }
::highlight(lima-find-current) { background-color: rgb(166 204 54) !important; color: #11160a !important; }
`)}`;

export class LimaFindChild extends JSWindowActorChild {
  #ranges = [];
  #positions = [];
  #offsets = [];
  #current = -1;
  #query = null;
  #options = null;
  #model = null;
  #dirty = true;
  #observer = null;
  #refresh = 0;
  #sheet = false;
  #pdfListeners = null;
  #pdfCount = { current: 0, total: 0 };

  didDestroy() {
    this.#stopWatching();
  }

  handleEvent(event) {
    // "/" opens the find pill, as it opened Firefox's quick find.
    if (event.type !== "keypress" || event.defaultPrevented || !event.isTrusted || event.key !== "/") return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.composedTarget ?? event.target;
    if (target?.closest?.("input, textarea, select, [contenteditable]") || target?.isContentEditable || this.document?.designMode === "on") return;
    event.preventDefault();
    this.sendAsyncMessage("Find:Open", {});
  }

  async receiveMessage({ name, data = {} }) {
    try {
      switch (name) {
        case "Find:Search": return await this.#search(data);
        case "Find:Select": return await this.#select(data.index, data);
        case "Find:Step": return await this.#step(data.backwards);
        case "Find:Clear": return this.#clear(data);
        case "Find:Snippets": return this.#snippets(data.limit ?? 400);
        case "Find:Sentences": return this.#sentences();
        case "Find:Text": return await this.#text(data);
        case "Find:Replace": return this.#replace(data, false);
        case "Find:ReplaceAll": return this.#replace(data, true);
        case "Find:Selection": return String(this.contentWindow?.getSelection()?.toString() ?? "").slice(0, 200);
        case "Find:Kind": return this.#kind();
        case "Find:Probe": return this.#probe();
      }
    } catch (error) {
      return { error: String(error?.message ?? error) };
    }
    return null;
  }

  // MARK: Which kind of document

  get #pdf() {
    try {
      const app = this.contentWindow?.wrappedJSObject?.PDFViewerApplication;
      return app?.initialized && app.findController && app.eventBus ? app : null;
    } catch { return null; }
  }

  get #note() {
    try {
      const provider = this.contentWindow?.wrappedJSObject?.limaNoteEditor?.findProvider;
      return provider && typeof provider.search === "function" ? provider : null;
    } catch { return null; }
  }

  #kind() {
    return this.#note ? "note" : this.#pdf ? "pdf" : "page";
  }

  /** For find_pill.py: what this frame shows (highlights, selection, scroll). */
  #probe() {
    const win = this.contentWindow;
    const registry = win?.CSS?.highlights;
    const rect = this.#ranges[this.#current]?.getBoundingClientRect();
    return { kind: this.#kind(), all: registry?.get("lima-find")?.size ?? 0, current: registry?.get("lima-find-current")?.size ?? 0,
      selection: String(win?.getSelection() ?? ""), scrollY: win?.scrollY ?? 0, innerHeight: win?.innerHeight ?? 0,
      currentTop: rect ? rect.top : null, currentBottom: rect ? rect.bottom : null };
  }

  /** A call into the note's find provider: JSON in, JSON out. */
  #noteCall(method, payload) {
    const provider = this.#note;
    if (!provider?.[method]) return null;
    const answer = provider[method](JSON.stringify(payload ?? {}));
    return typeof answer === "string" ? JSON.parse(answer) : null;
  }

  // MARK: Searching

  async #search({ query, options, start = null }) {
    this.#query = String(query ?? "");
    this.#options = options ?? {};
    const kind = this.#kind();
    if (kind === "note") {
      const result = this.#noteCall("search", { query: this.#query, options: this.#options });
      this.#watchNote();
      return { kind, replace: true, regex: true, ...result };
    }
    if (kind === "pdf") return { kind, replace: false, regex: false, ...(await this.#pdfSearch()) };
    const compiled = compileQuery(this.#query, this.#options);
    if (compiled.error) {
      this.#ranges = [];
      this.#paint();
      return { kind, error: compiled.error, count: 0 };
    }
    this.#collect(compiled);
    this.#watch();
    const win = this.contentWindow;
    const first = this.#positions.findIndex(top => top >= (start ?? 0));
    this.#current = -1;
    this.#paint();
    return { kind, replace: false, regex: true, count: this.#ranges.length, firstVisible: first === -1 ? 0 : first,
      ticks: this.#ticks(), top: !win || win === win.top };
  }

  /** The page's rendered text, as text nodes in order (shadow roots and slots as shown). */
  #textModel() {
    if (this.#model && !this.#dirty) return this.#model;
    const doc = this.document;
    const root = doc?.body ?? doc?.documentElement;
    const nodes = [];
    const segments = [];
    let lastBlock = null;
    let key = {};
    let broke = false;
    const stack = root ? [root] : [];
    while (stack.length) {
      const node = stack.pop();
      if (node.nodeType === 3) {
        const text = node.data;
        if (!text) continue;
        const block = node.parentElement?.closest(BLOCK) ?? null;
        if (block !== lastBlock || broke) { key = {}; lastBlock = block; broke = false; }
        nodes.push(node);
        segments.push({ text, block: key });
        continue;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) continue;
      const tag = node.localName;
      if (tag === "br") { broke = true; continue; }
      if (node.nodeType === 1 && (SKIP.has(tag) || node.hidden)) continue;
      let children = node.openOrClosedShadowRoot?.childNodes ?? node.childNodes;
      if (tag === "slot") {
        const assigned = node.assignedNodes({ flatten: true });
        if (assigned.length) children = assigned;
      }
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
    const { text, starts } = joinSegments(segments);
    this.#model = { text, starts, nodes, lengths: segments.map(segment => segment.text.length) };
    this.#dirty = false;
    return this.#model;
  }

  /** Matches you can see (not in hidden or invisible text), with their ranges. */
  #visibleMatches(compiled) {
    const model = this.#textModel();
    const doc = this.document;
    const found = [];
    if (!compiled.regexp || !model.nodes.length) return found;
    for (const match of findMatches(model.text, compiled, null, { limit: MATCH_LIMIT })) {
      const [startIndex, startOffset] = locate(model.starts, model.lengths, match.start);
      const [endIndex, endOffset] = locate(model.starts, model.lengths, match.end, true);
      const range = doc.createRange();
      try {
        range.setStart(model.nodes[startIndex], startOffset);
        range.setEnd(model.nodes[endIndex], endOffset);
      } catch { continue; }
      const element = model.nodes[startIndex].parentElement;
      if (element?.checkVisibility && !element.checkVisibility({ checkOpacity: false, visibilityProperty: true })) continue;
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      found.push({ match, range, top: rect.top });
    }
    return found;
  }

  #collect(compiled) {
    const found = this.#visibleMatches(compiled);
    this.#ranges = found.map(entry => entry.range);
    this.#positions = found.map(entry => entry.top);
    this.#offsets = found.map(entry => entry.match);
  }

  /** Where each match is down the page, 0–1, for the scrollbar's marks. */
  #ticks() {
    const win = this.contentWindow;
    const scroller = this.document?.scrollingElement;
    if (!win || !scroller) return { scrollable: false, fractions: [] };
    const height = Math.max(scroller.scrollHeight, 1);
    const scrollable = height > win.innerHeight + 8;
    const fractions = this.#ranges.map(range =>
      Math.round(Math.min(1, Math.max(0, (range.getBoundingClientRect().top + win.scrollY) / height)) * 1000) / 1000);
    return { scrollable, fractions, height, viewport: win.innerHeight };
  }

  #paint() {
    const win = this.contentWindow;
    const registry = win?.CSS?.highlights;
    if (!registry) return;
    if (!this.#sheet) {
      try { win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AGENT_SHEET); } catch {}
      this.#sheet = true;
    }
    if (!this.#ranges.length) {
      registry.delete("lima-find");
      registry.delete("lima-find-current");
      return;
    }
    const all = new win.Highlight();
    for (const range of this.#ranges) all.add(range);
    registry.set("lima-find", all);
    const current = new win.Highlight();
    current.priority = 1;
    const range = this.#ranges[this.#current];
    if (range) current.add(range);
    registry.set("lima-find-current", current);
  }

  // MARK: Moving between matches

  async #select(index, { reveal = true } = {}) {
    const kind = this.#kind();
    if (kind === "note") return this.#noteCall("select", { index, reveal });
    if (kind === "pdf") return this.#pdfSelect(index);
    this.#current = index >= 0 && index < this.#ranges.length ? index : -1;
    this.#paint();
    const range = this.#ranges[this.#current];
    if (range && reveal) this.#reveal(range);
    if (!range) return { ok: true };
    const win = this.contentWindow;
    const scroller = this.document.scrollingElement;
    const rect = range.getBoundingClientRect();
    return { ok: true, fraction: scroller ? Math.min(1, Math.max(0, (rect.top + win.scrollY) / Math.max(1, scroller.scrollHeight))) : 0 };
  }

  async #step(backwards) {
    if (this.#kind() !== "pdf") return null;
    const counted = this.#pdfWait();
    this.#pdfDispatch("findagain", { ...this.#pdfDetail(), findPrevious: !!backwards });
    await counted;
    return { index: this.#pdfCount.current - 1, count: this.#pdfCount.total };
  }

  /** Scrolls a match into the middle of view, smoothly unless you asked for
   * less motion, and only when it isn't comfortably in view already. */
  #reveal(range) {
    const win = this.contentWindow;
    const still = win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // Scrolling boxes inside the page first (at once), then the page.
    for (let box = range.startContainer.parentElement; box && box !== this.document.scrollingElement && box !== this.document.body; box = box.parentElement) {
      if (box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1) continue;
      const style = win.getComputedStyle(box);
      if (!/(auto|scroll|hidden)/.test(style.overflowY + style.overflowX)) continue;
      const outer = box.getBoundingClientRect();
      const inner = range.getBoundingClientRect();
      if (inner.top < outer.top || inner.bottom > outer.bottom) box.scrollTop += inner.top - outer.top - (box.clientHeight - inner.height) / 2;
      if (inner.left < outer.left || inner.right > outer.right) box.scrollLeft += inner.left - outer.left - (box.clientWidth - inner.width) / 2;
    }
    const rect = range.getBoundingClientRect();
    const margin = Math.min(80, win.innerHeight / 5);
    const behavior = still ? "instant" : "smooth";
    if (rect.top < margin || rect.bottom > win.innerHeight - margin) {
      win.scrollBy({ top: rect.top - (win.innerHeight - rect.height) / 2, behavior });
    }
    if (rect.left < 0 || rect.right > win.innerWidth) win.scrollBy({ left: rect.left - (win.innerWidth - rect.width) / 2, behavior });
  }

  /** The pill closed: highlights go; with `keep`, the current match stays
   * selected, so you stay where you were and ⌘G carries on from there. */
  #clear({ keep = false } = {}) {
    const kind = this.#kind();
    this.#query = null;
    this.#stopWatching();
    if (kind === "note") { this.#noteCall("clear", { keep }); return null; }
    if (kind === "pdf") { this.#pdfDispatch("findbarclose", null); this.#pdfUnlisten(); return null; }
    const range = this.#ranges[this.#current];
    if (keep && range) {
      try {
        const selection = this.contentWindow.getSelection();
        selection.removeAllRanges();
        selection.addRange(range.cloneRange());
      } catch {}
    }
    this.#ranges = [];
    this.#positions = [];
    this.#offsets = [];
    this.#current = -1;
    this.#query = null;
    this.#paint();
    this.#stopWatching();
    this.#model = null;
    return null;
  }

  // MARK: Lists and sentences

  #snippets(limit) {
    const kind = this.#kind();
    if (kind === "note") return this.#noteCall("snippets", { limit }) ?? [];
    if (kind === "pdf") return this.#pdfSnippets(limit, false);
    const model = this.#model;
    if (!model) return [];
    return this.#offsets.slice(0, limit).map(({ start, end }, index) => ({ index, ...snippet(model.text, start, end) }));
  }

  #sentences() {
    const kind = this.#kind();
    const title = this.document?.title ?? "";
    const url = this.document?.documentURI ?? "";
    if (kind === "note") return { title, url, ...this.#noteCall("sentences", {}) };
    if (kind === "pdf") return { title, url, sentences: this.#pdfSnippets(MATCH_LIMIT, true) };
    const model = this.#model;
    if (!model) return { title, url, sentences: [] };
    return { title, url, sentences: this.#offsets.map(({ start, end }) => sentenceAround(model.text, start, end)) };
  }

  /** Find in all tabs: matches and snippets, without highlighting anything. */
  async #text({ query, options, limit = 6, sentences = false }) {
    const kind = this.#kind();
    if (kind === "note") return this.#noteCall("text", { query, options, limit, sentences });
    if (kind === "pdf") {
      if (options?.regex) return { count: 0, snippets: [], unsupported: true };
      const before = [this.#query, this.#options];
      this.#query = query;
      this.#options = options;
      const result = await this.#pdfSearch();
      const found = { count: result.count, snippets: this.#pdfSnippets(limit, false), ...(sentences ? { sentences: this.#pdfSnippets(200, true) } : {}) };
      this.#pdfDispatch("findbarclose", null);
      this.#pdfUnlisten();
      [this.#query, this.#options] = before;
      return found;
    }
    const compiled = compileQuery(query, options);
    if (!compiled.regexp) return { count: 0, snippets: [], error: compiled.error };
    const matches = this.#visibleMatches(compiled).map(entry => entry.match);
    const model = this.#model;
    return { count: matches.length, snippets: matches.slice(0, limit).map(({ start, end }, index) => ({ index, ...snippet(model.text, start, end) })),
      ...(sentences ? { sentences: matches.slice(0, 200).map(({ start, end }) => sentenceAround(model.text, start, end)) } : {}) };
  }

  #replace({ index, replacement, query, options }, all) {
    if (this.#kind() !== "note") return { error: "Replace works in notes." };
    return this.#noteCall(all ? "replaceAll" : "replace", { index, replacement, query, options });
  }

  // MARK: Keeping the count live

  /** While the pill is open on this page, a page that changes (a feed that
   * loads more, a chat) gets searched again, so the count stays right. */
  #watch() {
    const win = this.contentWindow;
    if (this.#observer || !win) return;
    this.#observer = new win.MutationObserver(() => {
      this.#dirty = true;
      if (this.#query === null) return;
      win.clearTimeout(this.#refresh);
      this.#refresh = win.setTimeout(() => this.#refreshCount(), 700);
    });
    this.#observer.observe(this.document.documentElement, { subtree: true, childList: true, characterData: true });
  }

  #refreshCount() {
    if (this.#query === null || this.#kind() !== "page") return;
    const before = this.#offsets[this.#current];
    const compiled = compileQuery(this.#query, this.#options);
    if (!compiled.regexp) return;
    this.#collect(compiled);
    if (before) {
      const same = this.#offsets.findIndex(match => match.start >= before.start);
      this.#current = same === -1 ? this.#offsets.length - 1 : same;
    }
    this.#paint();
    this.sendAsyncMessage("Find:Update", { count: this.#ranges.length, index: this.#current, ticks: this.#ticks() });
  }

  #watchNote() {
    if (this.#observer) return;
    const win = this.contentWindow;
    const listener = () => {
      win.clearTimeout(this.#refresh);
      this.#refresh = win.setTimeout(() => {
        const result = this.#query === null ? null : this.#noteCall("state", {});
        if (result) this.sendAsyncMessage("Find:Update", result);
      }, 250);
    };
    win.addEventListener("lima-find-changed", listener);
    this.#observer = { disconnect: () => win.removeEventListener("lima-find-changed", listener) };
  }

  #stopWatching() {
    try { this.#observer?.disconnect(); } catch {}
    this.#observer = null;
    try { this.contentWindow?.clearTimeout(this.#refresh); } catch {}
  }

  // MARK: PDFs (pdf.js)

  #pdfDispatch(type, detail) {
    const win = this.contentWindow;
    const event = new win.CustomEvent(type, { bubbles: true, cancelable: true, detail: detail ? Cu.cloneInto(detail, win) : null });
    win.dispatchEvent(event);
  }

  #pdfListen() {
    if (this.#pdfListeners) return;
    const app = this.#pdf;
    const win = this.contentWindow;
    const waiters = new Set();
    const onCount = Cu.exportFunction(event => {
      // The search is done once pdf.js says found, wrapped or not found for
      // this query (an answer for what you typed before doesn't count).
      const raw = event?.rawQuery;
      if (raw !== undefined && raw !== null && raw !== this.#query) return;
      const count = event?.matchesCount;
      if (count) this.#pdfCount = { current: count.current ?? 0, total: count.total ?? 0 };
      if (event?.state !== undefined && event.state !== PDF_PENDING) for (const waiter of [...waiters]) waiter();
      if (this.#query !== null) this.sendAsyncMessage("Find:Update", { count: this.#pdfCount.total, index: this.#pdfCount.current - 1, ticks: this.#pdfTicks() });
    }, win);
    app.eventBus.on("updatefindmatchescount", onCount);
    app.eventBus.on("updatefindcontrolstate", onCount);
    this.#pdfListeners = { app, onCount, waiters };
  }

  #pdfUnlisten() {
    const listeners = this.#pdfListeners;
    if (!listeners) return;
    try {
      listeners.app.eventBus.off("updatefindmatchescount", listeners.onCount);
      listeners.app.eventBus.off("updatefindcontrolstate", listeners.onCount);
    } catch {}
    this.#pdfListeners = null;
  }

  /** Resolves on pdf.js's next count (or after `ms`). */
  #pdfWait(ms = 4000) {
    this.#pdfListen();
    const { waiters } = this.#pdfListeners;
    const win = this.contentWindow;
    return new Promise(resolve => {
      const finish = () => {
        waiters.delete(finish);
        win.clearTimeout(timer);
        resolve();
      };
      const timer = win.setTimeout(finish, ms);
      waiters.add(finish);
    });
  }

  /** What Firefox's find bar tells pdf.js, for the current search. */
  #pdfDetail() {
    const options = this.#options ?? {};
    return { query: this.#query, caseSensitive: !!options.caseSensitive, entireWord: !!options.wholeWord, highlightAll: true,
      findPrevious: false, matchDiacritics: options.ignoreAccents === false };
  }

  async #pdfSearch() {
    this.#pdfCount = { current: 0, total: 0 };
    if (!this.#query) {
      this.#pdfDispatch("findbarclose", null);
      return { count: 0, ticks: { scrollable: false, fractions: [] } };
    }
    const counted = this.#pdfWait();
    this.#pdfDispatch("find", this.#pdfDetail());
    await counted;
    return { count: this.#pdfCount.total, index: this.#pdfCount.current - 1, firstVisible: Math.max(0, this.#pdfCount.current - 1), ticks: this.#pdfTicks() };
  }

  /** Steps pdf.js's own selection to match `index` (it moves one at a time). */
  async #pdfSelect(index) {
    const total = this.#pdfCount.total;
    if (!total || index < 0) return { ok: true };
    for (let tries = 0; tries < Math.min(total, MATCH_LIMIT) && this.#pdfCount.current - 1 !== index; tries++) {
      const ahead = (index - (this.#pdfCount.current - 1) + total) % total;
      const counted = this.#pdfWait(1500);
      this.#pdfDispatch("findagain", { ...this.#pdfDetail(), findPrevious: ahead > total / 2 });
      await counted;
    }
    return { ok: true, index: this.#pdfCount.current - 1 };
  }

  #pdfMatches() {
    const app = this.#pdf;
    const controller = app?.findController;
    if (!controller) return [];
    const out = [];
    const pages = controller.pageMatches ?? [];
    for (let page = 0; page < pages.length && out.length < MATCH_LIMIT; page++) {
      const starts = pages[page] ?? [];
      const lengths = controller.pageMatchesLength?.[page] ?? [];
      for (let i = 0; i < starts.length; i++) out.push({ page, start: starts[i], length: lengths[i] ?? this.#query?.length ?? 1 });
    }
    return out;
  }

  #pdfTicks() {
    try {
      const app = this.#pdf;
      const viewer = app.pdfViewer;
      const container = viewer.container;
      const height = Math.max(1, container.scrollHeight);
      const contents = app.findController._pageContents ?? [];
      const fractions = this.#pdfMatches().map(({ page, start }) => {
        const div = viewer.getPageView(page)?.div;
        if (!div) return 0;
        const within = contents[page]?.length ? start / contents[page].length : 0;
        return Math.round(Math.min(1, (div.offsetTop + within * div.offsetHeight) / height) * 1000) / 1000;
      });
      return { scrollable: height > container.clientHeight + 8, fractions };
    } catch {
      return { scrollable: false, fractions: [] };
    }
  }

  #pdfSnippets(limit, sentences) {
    try {
      const contents = this.#pdf.findController._pageContents ?? [];
      return this.#pdfMatches().slice(0, limit).map(({ page, start, length }, index) => {
        const text = contents[page] ?? "";
        return sentences ? sentenceAround(text, start, start + length) : { index, page: page + 1, ...snippet(text, start, start + length) };
      });
    } catch {
      return [];
    }
  }
}
