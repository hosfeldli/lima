/* Paste and Go in New Tab: what you copied opens straight in a tab. A link
 * (or a list of links) opens; any other text is searched with your default
 * search engine. It's in ⌘K, in the sidebar's right-click menu (empty space
 * and Zen's New Tab row), and on ⌘V when nothing you can type in has focus:
 * the sidebar, or an empty new tab, which then takes the page itself.
 *
 * Nothing new to learn: the tab is an ordinary Zen tab, and ⌘V anywhere you
 * can type still pastes as always. */

/** At most this many links open from one paste. */
export const MAX_LINKS = 10;
const HOST = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+[\p{L}]{2,63})(?::\d{1,5})?(?:[/?#]\S*)?$/iu;
const BLANK = new Set(["about:blank", "about:newtab", "about:home"]);

/** One word that reads as an address: a web link, or a host like
 * "example.com/page" (which gets https://). Null if it isn't one. */
export function asAddress(word) {
  const text = String(word ?? "").trim().replace(/^<(.*)>$/, "$1");
  if (!text || /\s/.test(text)) return null;
  if (/^https?:\/\/\S+$/i.test(text)) {
    try { return new URL(text).href; } catch { return null; }
  }
  // "mailto:", "javascript:" and other schemes never open from a paste.
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) && !/^localhost:/i.test(text)) return null;
  if (!HOST.test(text)) return null;
  try { return new URL(`https://${text}`).href; } catch { return null; }
}

/** What a paste opens: { links } when every word is an address (up to
 * MAX_LINKS), else { search } with the text on one line. Null when empty. */
export function pasteTarget(text) {
  const clean = String(text ?? "").replace(/\u0000/g, "").trim();
  if (!clean) return null;
  const words = clean.split(/\s+/);
  const links = words.map(asAddress);
  if (links.every(Boolean)) return { links: [...new Set(links)].slice(0, MAX_LINKS) };
  return { search: clean.replace(/\s+/g, " ").slice(0, 1000) };
}

/** Text on the clipboard, or "". */
function clipboardText(win) {
  try { return String(win.readFromClipboard?.() ?? ""); } catch { return ""; }
}

/** Whether ⌘V should open a tab: nothing you can type in has focus. */
function nothingToPasteInto(win) {
  const focused = Services.focus.focusedElement;
  if (Services.focus.activeWindow !== win) return false;
  if (!focused) return true;
  // A page has focus: only an empty new tab, which has nowhere to type.
  if (focused.localName === "browser") {
    const tab = win.gBrowser.getTabForBrowser(focused);
    return !!tab?.selected && BLANK.has(focused.currentURI?.spec ?? "") && !tab.hasAttribute("zen-glance-tab");
  }
  if (focused.closest?.("#urlbar, #lima-search, menulist, [contenteditable]")) return false;
  return !["input", "textarea", "select"].includes(focused.localName) && !focused.isContentEditable;
}

export const LimaPasteTab = {
  /** Opens what's on the clipboard. Returns what it did, for tests. */
  async paste(win, text = clipboardText(win)) {
    const target = pasteTarget(text);
    if (!target) return null;
    const { gBrowser } = win;
    const principal = Services.scriptSecurityManager.getSystemPrincipal();
    // An empty new tab you're on takes the page; otherwise a new tab opens.
    const here = gBrowser.selectedTab;
    const reuse = !here.pinned && !here.hasAttribute("zen-essential") && !here.hasAttribute("zen-glance-tab")
      && BLANK.has(here.linkedBrowser?.currentURI?.spec ?? "") && (here.linkedBrowser?.browsingContext?.sessionHistory?.count ?? 1) <= 1
      && !here.hasAttribute("pending");
    const open = (url, postData = null, first = true) => {
      if (first && reuse) {
        here.linkedBrowser.fixupAndLoadURIString(url, { triggeringPrincipal: principal, postData });
        return here;
      }
      const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, postData, inBackground: !first });
      if (first) gBrowser.selectedTab = tab;
      return tab;
    };
    if (target.links) {
      target.links.forEach((url, index) => open(url, null, index === 0));
      return { links: target.links, reused: reuse };
    }
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    const privateWindow = PrivateBrowsingUtils.isWindowPrivate(win);
    const { SearchService } = ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs");
    const engine = privateWindow ? await SearchService.getDefaultPrivate() : await SearchService.getDefault();
    const submission = engine.getSubmission(target.search, null, "contextmenu");
    open(submission.uri.spec, submission.postData);
    return { search: target.search, url: submission.uri.spec, reused: reuse };
  },

  install(win) {
    if (win.limaPasteTab) return;
    win.limaPasteTab = true;
    win.limaPasteToTab = () => this.paste(win);
    // Override: ⌘V with nothing to paste into (Edit → Paste does nothing
    // there) opens a tab. Anywhere you can type, the key isn't touched.
    win.addEventListener("keydown", event => {
      if (event.defaultPrevented || !event.metaKey || event.shiftKey || event.altKey || event.ctrlKey || event.repeat) return;
      if (event.code !== "KeyV" && event.key?.toLowerCase() !== "v") return;
      if (!nothingToPasteInto(win) || !pasteTarget(clipboardText(win))) return;
      event.preventDefault();
      event.stopPropagation();
      this.paste(win).catch(error => Services.console.logStringMessage(`[lima] paste to tab: ${error}`));
    }, true);
  },

  /** The menu item, disabled while the clipboard has no text. */
  menuItem(win, item) {
    const node = item("lima-paste-tab", "Paste and Go in New Tab", "link", () => this.paste(win));
    node.limaRefresh = () => node.toggleAttribute("disabled", !pasteTarget(clipboardText(win)));
    return node;
  },
};
