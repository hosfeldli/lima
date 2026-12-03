/* Peek before you leave: when you close a tab you had open for over half an
 * hour, or one you typed into, the Undo toast shows a small picture of the
 * page and its title, so you know what you just closed. Undo reopens it
 * from Firefox's recently closed tabs, with its history and typed text.
 *
 * The picture is the one Browsing Rewind keeps of the page as you last saw
 * it (Gecko's drawSnapshot), refreshed from the page itself if it can still
 * be drawn while it closes. Pages Rewind never pictures (sign-in, bank, mail
 * and the sites you exclude) and private windows show the site's icon
 * instead. Closing several tabs at once, Clear All and Cleanup have toasts of
 * their own, so they get none here. */
import { showToast } from "resource://lima/LimaToast.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  thumbnailAllowed: "resource://lima/LimaBrowsingRewind.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

/** A tab open this long gets a peek when it closes. */
export const PEEK_AFTER_MS = 30 * 60_000;
const CLOSED_BY_CLEANUP = "lima-cleanup";

function typedInto(state) {
  const form = state?.formdata;
  return !!(form && (Object.keys(form.id ?? {}).length || Object.keys(form.xpath ?? {}).length || form.innerHTML ||
    form.children?.some(child => typedInto({ formdata: child }))));
}

/** Whether closing `tab` deserves a peek, and what to show. Null if not. */
export function peekFor(win, tab, now = Date.now()) {
  if (tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab")) return null;
  const url = lazy.tabURL(tab) ?? "";
  if (!/^https?:/.test(url)) return null;
  let state = null;
  try { state = JSON.parse(lazy.SessionStore.getTabState(tab)); } catch {}
  try { if (lazy.SessionStore.getCustomTabValue(tab, CLOSED_BY_CLEANUP)) return null; } catch {}
  // A tab from before this session has been open at least that long.
  const opened = tab.limaOpenedAt ?? 0;
  const typed = typedInto(state);
  if (!typed && now - opened < PEEK_AFTER_MS) return null;
  const privateWindow = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const pictured = !privateWindow && lazy.thumbnailAllowed(url);
  return {
    url, title: tab.label || url, typed, icon: tab.image || null,
    image: pictured && tab.limaThumbnail?.url === url ? tab.limaThumbnail.data : null, pictured,
  };
}

/** A fresh picture of the page, if it can still be drawn. */
async function snapshot(win, tab) {
  const browser = tab.linkedBrowser;
  const global = browser?.browsingContext?.currentWindowGlobal;
  const width = browser?.clientWidth || 0;
  if (!global || width < 50) return null;
  const height = Math.min(browser.clientHeight || width, width * 0.625);
  const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, height), 160 / width, "white");
  const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return canvas.toDataURL("image/jpeg", 0.7);
}

/** Reopens the most recently closed tab with this address. */
function reopen(win, url) {
  const closed = lazy.SessionStore.getClosedTabDataForWindow(win);
  const index = closed.findIndex(item => item.state?.entries?.[(item.state.index ?? 1) - 1]?.url === url);
  if (index < 0) throw new Error("That tab is no longer in Recently Closed.");
  const tab = lazy.SessionStore.undoCloseTab(win, index);
  if (tab) {
    LimaZen.moveTabToSpace(win, tab, LimaZen.activeSpaceId(win));
    win.gBrowser.selectedTab = tab;
  }
  return tab;
}

const installed = new WeakSet();

export const LimaSidebarPeek = {
  install(win) {
    if (installed.has(win)) return;
    installed.add(win);
    const container = win.gBrowser.tabContainer;
    container.addEventListener("TabOpen", event => { event.target.limaOpenedAt = Date.now(); });
    let batch = [];
    container.addEventListener("TabClose", event => {
      const tab = event.target;
      // Moving a tab to another window isn't closing it, and neither is closing the window.
      if (event.detail?.adoptedBy || win.closed || win.gBrowser._windowIsClosing) return;
      let peek = null;
      try { peek = peekFor(win, tab); } catch (error) { Cu.reportError(error); }
      batch.push(peek);
      // Start the picture now, while the page can still be drawn.
      if (peek?.pictured) peek.fresh = snapshot(win, tab).catch(() => null);
      if (batch.length > 1) return;
      Promise.resolve().then(() => {
        const [only, ...more] = batch;
        batch = [];
        if (!only || more.length || win.closed) return;
        const toast = showToast(win, {
          title: only.title,
          detail: only.typed ? "Closed, with what you typed" : "Closed",
          preview: { image: only.image, icon: only.icon },
          undo: () => reopen(win, only.url),
        });
        toast?.setAttribute("data-peek", "");
        only.fresh?.then(image => { if (image && toast?.isConnected) toast.limaPreview(image); });
      });
    });
  },
};
