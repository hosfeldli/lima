/* Grammar as you type (LimaGrammar): issues in the text field you're in get
 * a wavy underline, and putting the caret on one (or clicking it) shows its
 * fixes. Text areas and text inputs are drawn over with a mirror of the
 * field in a closed shadow root; editable pages (contenteditable) use the
 * CSS Custom Highlight API, so the page's own DOM is never changed until you
 * choose a fix, which goes in as typing would (execCommand insertText, so ⌘Z
 * undoes it). Fields with spellcheck off, passwords, emails and the like are
 * never read (ui/grammar.sys.mjs `checkable`). */

const pure = () => ChromeUtils.importESModule("resource://lima/ui/grammar.sys.mjs");
const SHARED = "lima.grammar.on";
const CHECK_MS = 700;
const FOCUS_MS = 250;
// Colours from ui/theme.css (--lima-error, --lima-warning), as literal
// values: page sheets can't read chrome's custom properties.
const SPELLING = "#c0504d";
const GRAMMAR = "#b9801f";
const SHEET = `data:text/css,${encodeURIComponent(`
::highlight(lima-grammar-spelling) { text-decoration: underline wavy ${SPELLING} !important; text-decoration-skip-ink: none !important; text-underline-offset: 2px !important; }
::highlight(lima-grammar) { text-decoration: underline wavy ${GRAMMAR} !important; text-decoration-skip-ink: none !important; text-underline-offset: 2px !important; }
`)}`;
const SHADOW_CSS = `
:host { all: initial; }
.mirror { position: fixed; overflow: hidden; pointer-events: none; color: transparent !important; background: transparent !important;
  border-color: transparent !important; box-sizing: border-box; margin: 0; z-index: 2147483000; }
.issue { text-decoration: underline wavy ${GRAMMAR}; text-decoration-skip-ink: none; text-underline-offset: 2px; }
.issue[data-spelling] { text-decoration-color: ${SPELLING}; }
.pop { position: fixed; z-index: 2147483001; pointer-events: auto; max-inline-size: 320px; box-sizing: border-box; padding: 8px;
  border-radius: 12px; background: Canvas; color: CanvasText; border: 1px solid color-mix(in srgb, CanvasText 14%, transparent);
  box-shadow: 0 8px 24px -12px rgb(20 24 30 / .22), 0 1px 2px rgb(20 24 30 / .06);
  font: 13px/1.35 -apple-system, BlinkMacSystemFont, system-ui, sans-serif; }
.pop small { display: block; margin: 0 2px 6px; color: color-mix(in srgb, CanvasText 60%, transparent); font-size: 12px; }
.pop .row { display: flex; flex-wrap: wrap; gap: 4px; }
.pop button { font: inherit; border: 0; border-radius: 8px; padding: 4px 8px; cursor: default;
  background: color-mix(in srgb, CanvasText 8%, transparent); color: inherit; }
.pop button.fix { font-weight: 600; }
.pop button:hover, .pop button:focus-visible { background: color-mix(in srgb, CanvasText 14%, transparent); outline: none; }
@media (prefers-reduced-motion: no-preference) { .pop { animation: in 120ms ease-out both; } @keyframes in { from { opacity: 0; translate: 0 -2px; } } }
`;
const MIRRORED = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "line-height", "letter-spacing", "word-spacing",
  "text-indent", "text-transform", "padding-top", "padding-right", "padding-bottom", "padding-left", "border-top-width", "border-right-width",
  "border-bottom-width", "border-left-width", "border-style", "tab-size", "direction", "text-align"];

export class LimaGrammarChild extends JSWindowActorChild {
  #field = null;
  #issues = [];
  #text = "";
  #ignored = new Set();
  #timer = null;
  #run = 0;
  #host = null;
  #root = null;
  #mirror = null;
  #pop = null;
  #sheet = false;
  #listening = false;

  didDestroy() { this.#detach(); }

  get #on() { try { return Services.cpmm.sharedData.get(SHARED) === true; } catch { return false; } }

  handleEvent(event) {
    if (!this.#on) return;
    const target = event.composedTarget ?? event.target;
    if (event.type === "focusin") {
      const field = this.#editable(target);
      if (field && field !== this.#field) { this.#attach(field); this.#schedule(FOCUS_MS); }
      else if (!field && !this.#pop?.contains(target)) this.#detach();
      return;
    }
    if (!this.#field || !this.#field.contains(target) && this.#field !== target) return;
    if (event.type === "input") {
      const text = this.#read();
      this.#issues = pure().shiftIssues(this.#issues, this.#text, text);
      this.#text = text;
      this.#hidePop();
      this.#paint();
      this.#schedule(CHECK_MS);
    } else if (event.type === "mouseup" || (event.type === "keyup" && /^Arrow|^Home$|^End$/.test(event.key))) {
      this.#offerAtCaret();
    }
  }

  async receiveMessage({ name }) {
    // The grammar shortcut pressed in Lima: check the field you're in now.
    if (name !== "grammar:now") return null;
    const field = this.#editable(this.document?.activeElement);
    if (!field) return null;
    if (field !== this.#field) this.#attach(field);
    await this.#check();
    const first = this.#issues[0];
    if (first) this.#showPop(first);
    return null;
  }

  // MARK: Fields

  #editable(node) {
    let element = node?.nodeType === 1 ? node : node?.parentElement;
    if (!element) return null;
    const tag = element.localName;
    if (tag === "textarea" || tag === "input") {
      return pure().checkable({ tag, type: element.type, spellcheck: this.#spellcheck(element), autocomplete: element.getAttribute("autocomplete"),
        readOnly: element.readOnly, disabled: element.disabled }) ? element : null;
    }
    const host = element.isContentEditable ? this.#editingHost(element) : null;
    if (!host) return null;
    return pure().checkable({ tag: "div", editable: true, spellcheck: this.#spellcheck(host) }) ? host : null;
  }

  /** false only where the page turned spellchecking off (code editors). */
  #spellcheck(element) {
    return element.closest("[spellcheck]")?.getAttribute("spellcheck") === "false" ? false : undefined;
  }

  #editingHost(element) {
    let host = element;
    while (host.parentElement?.isContentEditable) host = host.parentElement;
    return host;
  }

  #isControl(field = this.#field) { return field?.localName === "textarea" || field?.localName === "input"; }

  /** The field's text, and for editable pages a map from offsets to text nodes. */
  #read() {
    const field = this.#field;
    if (!field) return "";
    if (this.#isControl()) return String(field.value ?? "");
    const doc = field.ownerDocument;
    const walker = doc.createTreeWalker(field, 4 /* SHOW_TEXT */);
    const pieces = [];
    this.#map = [];
    let length = 0, lastBlock = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const block = this.#block(node);
      if (lastBlock && block !== lastBlock) { pieces.push("\n"); length += 1; }
      lastBlock = block;
      this.#map.push({ node, start: length });
      pieces.push(node.data);
      length += node.data.length;
    }
    return pieces.join("");
  }

  #map = [];

  #block(node) {
    let element = node.parentElement;
    const win = this.contentWindow;
    while (element && element !== this.#field) {
      const display = win.getComputedStyle(element).display;
      if (display && !display.startsWith("inline")) return element;
      element = element.parentElement;
    }
    return this.#field;
  }

  /** A DOM Range over [start, end) in an editable page's text. */
  #range(start, end) {
    const doc = this.#field.ownerDocument;
    const at = offset => {
      const entry = this.#map.findLast(item => item.start <= offset);
      if (!entry) return null;
      return { node: entry.node, offset: Math.min(entry.node.data.length, offset - entry.start) };
    };
    const from = at(start), to = at(end);
    if (!from || !to) return null;
    const range = doc.createRange();
    try { range.setStart(from.node, from.offset); range.setEnd(to.node, to.offset); } catch { return null; }
    return range;
  }

  // MARK: Checking

  #schedule(ms) {
    this.contentWindow?.clearTimeout(this.#timer);
    this.#timer = this.contentWindow?.setTimeout(() => this.#check(), ms);
  }

  async #check() {
    if (!this.#field) return;
    const run = ++this.#run;
    const text = this.#read();
    this.#text = text;
    if (text.trim().length < pure().MIN_TEXT || text.length > pure().MAX_TEXT) { this.#issues = []; this.#paint(); return; }
    let reply;
    try { reply = await this.sendQuery("grammar:check", { text }); } catch { return; }
    // The field changed while Harper read it: the next check will cover it.
    if (run !== this.#run || !this.#field || this.#read() !== text) return;
    this.#issues = pure().withoutIgnored(reply?.issues ?? [], text, this.#ignored);
    this.#paint();
  }

  // MARK: Drawing

  #ensureHost() {
    const doc = this.#field.ownerDocument;
    if (this.#host?.isConnected && this.#host.ownerDocument === doc) return;
    this.#host = doc.createElement("lima-grammar");
    this.#root = this.#host.attachShadow({ mode: "closed" });
    const style = doc.createElement("style");
    style.textContent = SHADOW_CSS;
    this.#root.append(style);
    doc.documentElement.append(this.#host);
  }

  #paint() {
    if (!this.#field) return;
    if (this.#isControl()) this.#paintMirror();
    else this.#paintHighlights();
  }

  #paintHighlights() {
    const win = this.contentWindow;
    if (!win?.CSS?.highlights) return;
    if (!this.#sheet) { try { win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AGENT_SHEET); this.#sheet = true; } catch {} }
    const spelling = [], grammar = [];
    for (const issue of this.#issues) {
      const range = this.#range(issue.start, issue.start + issue.length);
      if (range) (/spell/i.test(issue.kind) ? spelling : grammar).push(range);
    }
    win.CSS.highlights.set("lima-grammar-spelling", new win.Highlight(...spelling));
    win.CSS.highlights.set("lima-grammar", new win.Highlight(...grammar));
  }

  #paintMirror() {
    if (!this.#issues.length) { this.#mirror?.remove(); this.#mirror = null; return; }
    this.#ensureHost();
    const field = this.#field, win = this.contentWindow, doc = field.ownerDocument;
    if (!this.#mirror) { this.#mirror = doc.createElement("div"); this.#mirror.className = "mirror"; this.#root.append(this.#mirror); }
    const style = win.getComputedStyle(field);
    for (const property of MIRRORED) this.#mirror.style.setProperty(property, style.getPropertyValue(property));
    this.#mirror.style.whiteSpace = field.localName === "textarea" ? "pre-wrap" : "pre";
    this.#mirror.style.overflowWrap = field.localName === "textarea" ? "break-word" : "normal";
    const parts = [];
    let at = 0;
    this.#issues.forEach((issue, index) => {
      if (issue.start < at) return;
      parts.push(doc.createTextNode(this.#text.slice(at, issue.start)));
      const mark = doc.createElement("span");
      mark.className = "issue";
      mark.dataset.index = String(index);
      if (/spell/i.test(issue.kind)) mark.dataset.spelling = "";
      mark.textContent = this.#text.slice(issue.start, issue.start + issue.length);
      parts.push(mark);
      at = issue.start + issue.length;
    });
    parts.push(doc.createTextNode(this.#text.slice(at) + "​"));
    this.#mirror.replaceChildren(...parts);
    this.#place();
  }

  #place = () => {
    if (!this.#mirror || !this.#field) return;
    const rect = this.#field.getBoundingClientRect();
    Object.assign(this.#mirror.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    this.#mirror.scrollTop = this.#field.scrollTop;
    this.#mirror.scrollLeft = this.#field.scrollLeft;
  };

  // MARK: Fixes

  #caret() {
    if (this.#isControl()) return this.#field.selectionStart ?? -1;
    const selection = this.contentWindow.getSelection();
    if (!selection?.rangeCount) return -1;
    const range = selection.getRangeAt(0);
    const entry = this.#map.find(item => item.node === range.startContainer);
    return entry ? entry.start + range.startOffset : -1;
  }

  #offerAtCaret() {
    const issue = pure().issueAt(this.#issues, this.#caret());
    if (issue) this.#showPop(issue); else this.#hidePop();
  }

  #issueRect(issue) {
    if (this.#isControl()) {
      const index = this.#issues.indexOf(issue);
      return this.#mirror?.querySelector(`[data-index="${index}"]`)?.getBoundingClientRect() ?? this.#field.getBoundingClientRect();
    }
    return this.#range(issue.start, issue.start + issue.length)?.getBoundingClientRect() ?? this.#field.getBoundingClientRect();
  }

  #showPop(issue) {
    this.#ensureHost();
    const doc = this.#field.ownerDocument;
    this.#pop?.remove();
    const pop = doc.createElement("div");
    pop.className = "pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Grammar suggestion");
    const note = doc.createElement("small");
    note.textContent = `${pure().kindLabel(issue)} · ${issue.message}`;
    const row = doc.createElement("div");
    row.className = "row";
    const button = (label, action, fix = false) => {
      const node = doc.createElement("button");
      node.type = "button";
      node.textContent = label;
      if (fix) node.className = "fix";
      // mousedown keeps focus (and the caret) in the field.
      node.addEventListener("mousedown", event => { event.preventDefault(); action(); });
      node.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); } });
      return node;
    };
    for (const replacement of (issue.replacements ?? []).slice(0, 4)) row.append(button(replacement || "Remove", () => this.#fix(issue, replacement), true));
    row.append(button("Ignore", () => {
      this.#ignored.add(this.#text.slice(issue.start, issue.start + issue.length).toLowerCase());
      this.#issues = this.#issues.filter(item => item !== issue);
      this.#hidePop();
      this.#paint();
    }));
    pop.append(note, row);
    this.#root.append(pop);
    this.#pop = pop;
    const rect = this.#issueRect(issue), win = this.contentWindow;
    const top = rect.bottom + 6 + 120 > win.innerHeight ? Math.max(8, rect.top - 6 - pop.offsetHeight) : rect.bottom + 6;
    Object.assign(pop.style, { left: `${Math.max(8, Math.min(rect.left, win.innerWidth - 328))}px`, top: `${top}px` });
  }

  #hidePop() { this.#pop?.remove(); this.#pop = null; }

  #fix(issue, replacement) {
    const field = this.#field, doc = field.ownerDocument;
    if (this.#isControl()) {
      field.focus();
      field.setSelectionRange(issue.start, issue.start + issue.length);
      if (!doc.execCommand("insertText", false, replacement)) {
        field.setRangeText(replacement, issue.start, issue.start + issue.length, "end");
        field.dispatchEvent(new this.contentWindow.InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: replacement }));
      }
    } else {
      const range = this.#range(issue.start, issue.start + issue.length);
      if (!range) return;
      const selection = this.contentWindow.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      doc.execCommand("insertText", false, replacement);
    }
    this.#hidePop();
  }

  // MARK: Attach

  #attach(field) {
    this.#detach();
    this.#field = field;
    this.#text = this.#read();
    const win = this.contentWindow;
    field.addEventListener("scroll", this.#place, { passive: true });
    field.addEventListener("blur", this.#blurred);
    win.addEventListener("scroll", this.#place, { capture: true, passive: true });
    win.addEventListener("resize", this.#place, { passive: true });
    this.#listening = true;
  }

  #blurred = () => {
    // Clicking a fix keeps focus; anything else hides the underlines.
    this.contentWindow?.setTimeout(() => { if (this.#field && this.document?.activeElement !== this.#field && !this.#field.contains(this.document?.activeElement)) this.#detach(); }, 0);
  };

  #detach() {
    const win = this.contentWindow;
    win?.clearTimeout(this.#timer);
    this.#run++;
    if (this.#listening && this.#field) {
      this.#field.removeEventListener("scroll", this.#place);
      this.#field.removeEventListener("blur", this.#blurred);
      win?.removeEventListener("scroll", this.#place, { capture: true });
      win?.removeEventListener("resize", this.#place);
    }
    this.#listening = false;
    try { win?.CSS?.highlights?.delete("lima-grammar"); win?.CSS?.highlights?.delete("lima-grammar-spelling"); } catch {}
    this.#host?.remove();
    this.#host = this.#root = this.#mirror = this.#pop = null;
    this.#field = null;
    this.#issues = [];
    this.#text = "";
    this.#map = [];
  }
}
