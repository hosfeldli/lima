/* Censor Mode in a page (web pages and Lima's own): every visible character
 * becomes a random one of about the same width, until you turn it off.
 *
 * Only what's drawn changes. Text nodes get scrambled copies and get their
 * own text back exactly when Censor Mode ends. Form fields, editable text
 * (contenteditable, designMode) and anything else whose text is data are
 * never touched: a stylesheet blurs them instead, so no value, draft or
 * editor model ever sees a scrambled character. Copying a selection copies
 * the real text. New content is scrambled as it arrives. */

import { SKIPPED_ELEMENTS, hasLetters, scrambleText } from "resource://lima/ui/censor.sys.mjs";

const SHEET = "resource://lima/censor-content.css";
const SHOW_ELEMENT = 0x1;
const SHOW_TEXT = 0x4;
const FILTER_ACCEPT = 1;
const FILTER_REJECT = 2;
const FILTER_SKIP = 3;
const OBSERVE = { childList: true, characterData: true, subtree: true };

function censorOn() {
  try { return Services.cpmm.sharedData.get("lima.censor") === true; } catch { return false; }
}

export class LimaCensorChild extends JSWindowActorChild {
  #on = false;
  /** Text node → { original, shown }. Only nodes in the document; removed
   * nodes get their text back as they leave. */
  #texts = new Map();
  #observer = null;
  #sheet = false;

  handleEvent(event) {
    if (event.type === "copy") {
      this.#copy();
      return;
    }
    if (censorOn()) this.#enable();
  }

  receiveMessage({ name, data }) {
    if (name !== "set") return null;
    if (data?.on) this.#enable();
    else this.#disable();
    return { on: this.#on, scrambled: this.#texts.size };
  }

  didDestroy() {
    this.#observer?.disconnect();
    this.#observer = null;
  }

  #enable() {
    const doc = this.document;
    const win = this.contentWindow;
    if (this.#on || !doc || !win) return;
    this.#on = true;
    try {
      win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AGENT_SHEET);
      this.#sheet = true;
    } catch (error) {
      Cu.reportError(error);
    }
    this.#observer = new win.MutationObserver(records => this.#mutated(records));
    this.#observer.observe(doc, OBSERVE);
    this.#scrambleTree(doc);
    this.#observer.takeRecords();
  }

  #disable() {
    if (!this.#on) return;
    this.#on = false;
    this.#observer?.disconnect();
    this.#observer = null;
    for (const [node, entry] of this.#texts) {
      if (node.data === entry.shown) node.data = entry.original;
    }
    this.#texts.clear();
    const win = this.contentWindow;
    if (this.#sheet && win) {
      try { win.windowUtils.removeSheetUsingURIString(SHEET, win.windowUtils.AGENT_SHEET); } catch {}
    }
    this.#sheet = false;
  }

  /** Text whose characters are data, or not shown, stays as it is. */
  #skipped(element) {
    if (!element) return false;
    if (SKIPPED_ELEMENTS.has(element.localName)) return true;
    // Editable text: the page's editor reads it back.
    if (element.isContentEditable) return true;
    return false;
  }

  #eligible(text) {
    const doc = text.ownerDocument;
    if (!doc || doc.designMode === "on") return false;
    for (let node = text.parentElement; node; node = node.parentElement) {
      if (this.#skipped(node)) return false;
    }
    return true;
  }

  #scrambleText(node) {
    const original = node.data;
    if (!hasLetters(original)) return;
    const shown = scrambleText(original);
    this.#texts.set(node, { original, shown });
    node.data = shown;
  }

  /** Every eligible text node under `root`, shadow roots included. */
  #scrambleTree(root) {
    const doc = root.ownerDocument ?? root;
    if (doc.designMode === "on") return;
    const shadows = [];
    const walker = doc.createTreeWalker(root, SHOW_ELEMENT | SHOW_TEXT, node => {
      if (node.nodeType === 3) return this.#texts.has(node) ? FILTER_SKIP : FILTER_ACCEPT;
      if (this.#skipped(node)) return FILTER_REJECT;
      const shadow = node.openOrClosedShadowRoot;
      if (shadow) shadows.push(shadow);
      return FILTER_SKIP;
    });
    const found = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node);
    for (const node of found) this.#scrambleText(node);
    for (const shadow of shadows) {
      this.#observer?.observe(shadow, OBSERVE);
      this.#scrambleTree(shadow);
    }
  }

  /** Gives removed text its own characters back; it isn't shown any more. */
  #release(node) {
    const restore = text => {
      const entry = this.#texts.get(text);
      if (!entry) return;
      if (text.data === entry.shown) text.data = entry.original;
      this.#texts.delete(text);
    };
    if (node.nodeType === 3) {
      restore(node);
      return;
    }
    if (!this.#texts.size || (node.nodeType !== 1 && node.nodeType !== 11)) return;
    const walker = node.ownerDocument.createTreeWalker(node, SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) restore(text);
  }

  #mutated(records) {
    if (!this.#on) return;
    for (const record of records) {
      if (record.type === "characterData") {
        const node = record.target;
        const entry = this.#texts.get(node);
        if (entry && node.data === entry.shown) continue;
        // The page changed this text: scramble its new text.
        this.#texts.delete(node);
        if (node.isConnected && this.#eligible(node)) this.#scrambleText(node);
        continue;
      }
      for (const node of record.removedNodes) {
        if (!node.isConnected) this.#release(node);
      }
      for (const node of record.addedNodes) {
        if (!node.isConnected) continue;
        if (node.nodeType === 3) {
          if (!this.#texts.has(node) && this.#eligible(node)) this.#scrambleText(node);
        } else if (node.nodeType === 1 && this.#eligibleElement(node)) {
          this.#scrambleTree(node);
        }
      }
    }
    // Drop the records our own writes just made.
    this.#observer?.takeRecords();
  }

  #eligibleElement(element) {
    if (element.ownerDocument?.designMode === "on") return false;
    for (let node = element; node; node = node.parentElement) {
      if (this.#skipped(node)) return false;
    }
    return true;
  }

  /** ⌘C copies what the page really says: the selected text gets its own
   * characters back for the copy, and is scrambled again before the next
   * paint, so nothing flickers. */
  #copy() {
    if (!this.#on || !this.#texts.size) return;
    const win = this.contentWindow;
    const selection = win?.getSelection();
    if (!selection || selection.isCollapsed) return;
    const ranges = [];
    for (let i = 0; i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i));
    const shown = [];
    for (const [node, entry] of this.#texts) {
      if (node.data !== entry.shown || !ranges.some(range => range.intersectsNode(node))) continue;
      node.data = entry.original;
      shown.push(node);
    }
    if (!shown.length) return;
    this.#observer?.takeRecords();
    win.requestAnimationFrame(() => {
      if (!this.#on) return;
      for (const node of shown) {
        const entry = this.#texts.get(node);
        if (entry && node.data === entry.original) node.data = entry.shown;
      }
      this.#observer?.takeRecords();
    });
  }
}
