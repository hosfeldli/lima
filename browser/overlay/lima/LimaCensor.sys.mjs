/* Censor Mode: every character on screen becomes a random one of about the
 * same width, in pages (LimaCensorChild), Lima's own pages, and the
 * sidebar's tab and folder names, until you turn it off. Nothing is saved
 * or sent; it's for showing your screen without showing what's on it.
 *
 *   ⌘K "Censor Mode", ⌃⌘H, or the sidebar's ⋯ menu turn it on and off.
 *
 * Only what's drawn changes: tab titles keep their real text (Lima shows a
 * scrambled copy over it), form values and the clipboard are untouched, and
 * it lasts until you turn it off or quit. */
import { scrambleText } from "resource://lima/ui/censor.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
/** Sidebar names Censor Mode covers: tabs, folders, and the space name. */
const LABELS = ".tab-label, .tab-group-label, .zen-current-workspace-indicator-name";
const SHARED_KEY = "lima.censor";

let on = false;
const listeners = new Set();

function windows() {
  return [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed && win.gBrowser);
}

/** Tells every page in `win`, frames included. */
function tellPages(win) {
  for (const browser of win.gBrowser.browsers ?? []) {
    let contexts = [];
    try { contexts = browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? []; } catch {}
    for (const context of contexts) {
      try { context.currentWindowGlobal?.getActor("LimaCensor").sendAsyncMessage("set", { on }); } catch {}
    }
  }
}

/** Puts a scrambled copy over each sidebar name (CSS shows it in place of
 * the real text, which Zen and Firefox keep using). */
function paintLabels(win) {
  for (const label of win.document.querySelectorAll(LABELS)) {
    const text = label.textContent ?? "";
    if (label.limaCensorSource === text && label.hasAttribute("lima-censor-text")) continue;
    label.limaCensorSource = text;
    label.setAttribute("lima-censor-text", scrambleText(text));
  }
}

function clearLabels(win) {
  for (const label of win.document.querySelectorAll("[lima-censor-text]")) {
    label.removeAttribute("lima-censor-text");
    delete label.limaCensorSource;
  }
}

function indicator(win) {
  const doc = win.document;
  let node = doc.getElementById("lima-censor-indicator");
  if (node) return node;
  node = doc.createElementNS(HTML, "button");
  node.id = "lima-censor-indicator";
  node.setAttribute("type", "button");
  node.setAttribute("title", "Censor Mode is on. Click or press ⌃⌘H to show text again.");
  const glyph = doc.createElementNS(HTML, "span");
  glyph.className = "lima-glyph";
  glyph.style.maskImage = 'url("resource://lima-ui/icons/eye-off.svg")';
  const label = doc.createElementNS(HTML, "span");
  label.textContent = "Censor Mode";
  node.append(glyph, label);
  node.addEventListener("click", () => LimaCensor.set(false));
  const dock = doc.getElementById("lima-dock-main");
  if (dock) dock.prepend(node);
  else (doc.getElementById("browser") ?? doc.documentElement).append(node);
  return node;
}

function applyChrome(win) {
  const doc = win.document;
  const root = doc.documentElement;
  if (on) {
    root.setAttribute("lima-censor", "true");
    paintLabels(win);
    indicator(win).hidden = false;
    if (!win.limaCensorObserver) {
      let queued = false;
      win.limaCensorObserver = new win.MutationObserver(() => {
        if (queued) return;
        queued = true;
        win.requestAnimationFrame(() => { queued = false; if (on) paintLabels(win); });
      });
      const toolbox = doc.getElementById("navigator-toolbox") ?? root;
      win.limaCensorObserver.observe(toolbox, { childList: true, characterData: true, subtree: true });
    }
    // The window's own title (Mission Control, the Window menu).
    win.limaCensorTitle ??= doc.title;
    doc.title = "Lima";
  } else {
    root.removeAttribute("lima-censor");
    win.limaCensorObserver?.disconnect();
    win.limaCensorObserver = null;
    clearLabels(win);
    doc.getElementById("lima-censor-indicator")?.remove();
    if (win.limaCensorTitle !== undefined) {
      try { win.gBrowser.updateTitlebar(); } catch { doc.title = win.limaCensorTitle; }
      win.limaCensorTitle = undefined;
    }
  }
}

function hookWindow(win) {
  if (win.limaCensorHooked) return;
  win.limaCensorHooked = true;
  // Tab tooltips would show the real title.
  win.document.getElementById("tabbrowser-tab-tooltip")?.addEventListener("popupshowing", event => {
    if (on) event.preventDefault();
  }, true);
  // Firefox rewrites the window title as you switch tabs.
  const gBrowser = win.gBrowser;
  const original = gBrowser.updateTitlebar;
  if (typeof original === "function") {
    gBrowser.updateTitlebar = function (...args) {
      const result = original.apply(this, args);
      if (on) win.document.title = "Lima";
      return result;
    };
  }
}

export const LimaCensor = {
  get on() { return on; },

  /** Calls `listener(on)` on every change; returns an unsubscribe. */
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  set(value) {
    value = !!value;
    if (value === on) return on;
    on = value;
    Services.ppmm.sharedData.set(SHARED_KEY, on);
    Services.ppmm.sharedData.flush();
    for (const win of windows()) {
      try { hookWindow(win); applyChrome(win); } catch (error) { Cu.reportError(error); }
      tellPages(win);
    }
    for (const listener of listeners) {
      try { listener(on); } catch (error) { Cu.reportError(error); }
    }
    return on;
  },

  toggle() { return this.set(!on); },

  /** A new window joins in while Censor Mode is on. */
  install(win) {
    hookWindow(win);
    if (on) applyChrome(win);
  },
};
