/* ⇧⌘V on any page, Lima page or field in Lima's own chrome: the clipboard
 * pasted as plain text, without formatting, Markdown or invisible
 * characters (ui/plain-text.sys.mjs cleans it).
 *
 * Gecko's own ⇧⌘V pastes the clipboard's raw text. In pages, the
 * LimaPastePlain actor takes the key after the page's own listeners (so an
 * editor with its own ⇧⌘V keeps it) and before the editor's binding, asks
 * here for the cleaned text, and pastes it: first as a paste event carrying
 * only text/plain (editors such as Google Docs paste from that), then, if
 * nothing took it, as typed text, which the page's Undo takes back. In
 * Lima's own fields (Search, the address field) `install` does the same.
 * ⌘K → Paste as Plain Text calls `paste`. */

import { plainText } from "resource://lima/ui/plain-text.sys.mjs";

const TEXT_INPUTS = new Set(["text", "search", "url", "email", "tel", "password", ""]);

/** The clipboard's text: its plain-text flavour, else its HTML as text. */
export function clipboardText(win) {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  transferable.addDataFlavor("text/html");
  try {
    Services.clipboard.getData(transferable, Ci.nsIClipboard.kGlobalClipboard, win?.browsingContext?.currentWindowContext ?? null);
  } catch {
    return "";
  }
  const read = flavor => {
    try {
      const data = {};
      transferable.getTransferData(flavor, data);
      return data.value?.QueryInterface(Ci.nsISupportsString).data ?? "";
    } catch { return ""; }
  };
  const text = read("text/plain");
  if (text) return text;
  const html = read("text/html");
  if (!html) return "";
  return Cc["@mozilla.org/parserutils;1"].getService(Ci.nsIParserUtils)
    .convertToPlainText(html, Ci.nsIDocumentEncoder.OutputLFLineBreak, 0);
}

/** { text, line }: the clipboard cleaned, and the same on one line; null if empty. */
export function cleanedClipboard(win) {
  const raw = clipboardText(win);
  if (!raw.trim()) return null;
  return { text: plainText(raw), line: plainText(raw, { singleLine: true }) };
}

// The last ⇧⌘V you pressed in a page, as the browser saw it: a page may
// read the clipboard through the actor only just after it.
let lastPress = { browser: null, at: 0 };
const PRESS_MS = 2000;

/** A text field in Lima's own chrome (the address field, Search, a sheet). */
function chromeField(win, element = win.document.activeElement) {
  if (!element || element.readOnly || element.disabled) return null;
  const tag = element.localName;
  if (tag === "textarea" || (tag === "input" && TEXT_INPUTS.has(element.type ?? ""))) return element;
  return null;
}

function pasteIntoChrome(win, field, cleaned) {
  const text = field.localName === "input" ? cleaned.line : cleaned.text;
  // As typed: the field's Undo takes it back, and its listeners run.
  if (!field.ownerDocument.execCommand("insertText", false, text)) {
    field.setRangeText(text, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, "end");
    field.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: text }));
  }
  return { pasted: true, via: "chrome" };
}

const isPastePlain = event => event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey && event.code === "KeyV";

export const LimaPastePlain = {
  /** Whether you just pressed ⇧⌘V in the page `browser` shows. */
  pressed(browser) {
    return !!browser && lastPress.browser === browser && Date.now() - lastPress.at < PRESS_MS;
  },

  /** Pastes into whatever has focus in `win`. Resolves to how it went. */
  async paste(win) {
    const cleaned = cleanedClipboard(win);
    if (!cleaned) return { pasted: false, reason: "empty" };
    const field = chromeField(win);
    if (field) return pasteIntoChrome(win, field, cleaned);
    const browser = win.gBrowser?.selectedBrowser;
    let context = Services.focus.focusedContentBrowsingContext;
    if (!context || context.top !== browser?.browsingContext) context = browser?.browsingContext;
    const actor = context?.currentWindowGlobal?.getActor("LimaPastePlain");
    if (!actor) return { pasted: false, reason: "no page" };
    return actor.sendQuery("paste", cleaned);
  },

  /** ⇧⌘V in Lima's own fields. Keys aimed at a page go to the page. */
  install(win) {
    if (win.limaPastePlain) return;
    win.limaPastePlain = true;
    // Keys for a page reach the window first, aimed at its <browser>.
    win.addEventListener("keydown", event => {
      if (event.isTrusted && isPastePlain(event) && event.target?.localName === "browser") lastPress = { browser: event.target, at: Date.now() };
    }, true);
    win.addEventListener("keydown", event => {
      if (!isPastePlain(event) || event.defaultPrevented) return;
      const field = chromeField(win, event.target);
      if (!field) return;
      const cleaned = cleanedClipboard(win);
      if (!cleaned) return;
      event.preventDefault();
      event.stopPropagation();
      pasteIntoChrome(win, field, cleaned);
    }, { mozSystemGroup: true });
  },
};
