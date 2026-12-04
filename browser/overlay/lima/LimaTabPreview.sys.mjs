/* Tab previews from pictures Lima already has (Settings → Appearance → Tab
 * Previews, off by default: Firefox's `browser.tabs.hoverPreview.enabled`).
 *
 * Firefox's preview pictures a loaded tab live. An unloaded tab gets no
 * picture, because taking one would mean loading it. Lima fills that gap
 * with the picture it kept: the one taken while you last looked at the tab,
 * or Browsing Rewind's picture of that address. Nothing loads, wakes or is
 * captured, and private windows get nothing. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  thumbnailAllowed: "resource://lima/LimaBrowsingRewind.sys.mjs",
});

const PREF = "browser.tabs.hoverPreview.enabled";
const HTML = "http://www.w3.org/1999/xhtml";

/** The picture an unloaded tab's preview shows, or null. Never loads the tab. */
export async function cachedPicture(win, tab) {
  if (!tab?.hasAttribute("pending") || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
  const url = lazy.tabURL(tab) ?? "";
  if (!lazy.thumbnailAllowed(url)) return null;
  if (tab.limaThumbnail?.url === url && tab.limaThumbnail.data) return tab.limaThumbnail.data;
  try {
    const media = await lazy.LimaBridge.request("browsing.media", { items: [{ key: "preview", url }] });
    const data = media?.preview?.thumbnail;
    return typeof data === "string" && data.startsWith("data:image/") ? data : null;
  } catch {
    return null;
  }
}

export function installTabPreview(win) {
  const container = win.gBrowser?.tabContainer;
  if (!container || win.limaTabPreview) return;
  const doc = win.document;
  const state = { tab: null, picture: null };
  win.limaTabPreview = state;
  const frame = () => doc.getElementById("tab-preview-panel")?.querySelector(".tab-preview-thumbnail-container") ?? null;

  // Firefox redraws its preview when the tab changes and clears what isn't
  // its own picture; put ours back while the same tab is under the pointer.
  let watcher = null;
  const paint = () => {
    const box = frame();
    if (!box || !state.picture) return;
    if (box.firstChild?.classList?.contains("lima-tab-preview-picture") && box.firstChild.src === state.picture
        && !box.classList.contains("hide-thumbnail")) return;
    const img = doc.createElementNS(HTML, "img");
    img.className = "lima-tab-preview-picture";
    img.alt = "";
    img.src = state.picture;
    box.replaceChildren(img);
    box.classList.remove("hide-thumbnail");
    if (!watcher) {
      watcher = new win.MutationObserver(() => { if (state.picture) paint(); });
      watcher.observe(box, { childList: true, attributes: true, attributeFilter: ["class"] });
    }
  };

  container.addEventListener("TabHoverStart", async event => {
    if (!Services.prefs.getBoolPref(PREF, false)) return;
    const tab = event.target;
    state.tab = tab;
    state.picture = null;
    const picture = await cachedPicture(win, tab);
    if (state.tab !== tab || !picture || !tab.hasAttribute("pending")) return;
    state.picture = picture;
    paint();
  });
  container.addEventListener("TabHoverEnd", event => {
    if (event.target !== state.tab) return;
    state.tab = null;
    state.picture = null;
  });
  win.addEventListener("unload", () => watcher?.disconnect(), { once: true });
}
