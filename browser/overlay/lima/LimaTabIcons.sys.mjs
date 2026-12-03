/* Tab icons follow Lima's light or dark theme without a reload. A site that
 * offers separate icons (<link rel="icon" media="(prefers-color-scheme:
 * dark)">) shows the one for the theme, and an SVG icon that draws itself
 * for light or dark is drawn again when the theme changes. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
});

/** The icon in `icons` for `theme`, or null when none names a scheme. */
export function iconForTheme(icons, theme) {
  const themed = icons.filter(icon => /prefers-color-scheme/i.test(icon.media));
  if (!themed.length) return null;
  const wanted = themed.find(icon => new RegExp(`prefers-color-scheme\\s*:\\s*${theme}`, "i").test(icon.media));
  // No icon for this theme: the plain one, if the page has one.
  return wanted ?? icons.find(icon => !icon.media) ?? null;
}

/** The icons a page reported, as far as the browser will use them. They
 * come from web content (which may be compromised), and the browser fetches
 * them with its own privileges, so only web addresses and image data: URLs
 * are kept: never file:, resource:, chrome: or other local addresses. */
export function safeIcons(icons) {
  if (!Array.isArray(icons)) return [];
  return icons.slice(0, 12).filter(icon => icon && typeof icon.href === "string" && icon.href.length <= 300_000 &&
    (/^https?:\/\/[^/\s]/i.test(icon.href) || /^data:image\/(png|jpeg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon)[;,]/i.test(icon.href)))
    .map(icon => ({ href: icon.href, media: typeof icon.media === "string" ? icon.media.slice(0, 200) : "" }));
}

const cache = new Map();
const MAX_ICON = 256 * 1024;

/** A tab icon must be a data: address; the site's icon, fetched once. */
async function asData(href) {
  if (href.startsWith("data:")) return href;
  if (!/^https?:/i.test(href)) throw new Error("not a web address");
  if (cache.has(href)) return cache.get(href);
  const response = await fetch(href, { credentials: "omit", cache: "force-cache" });
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!response.ok || !/^image\//.test(type)) throw new Error("not an image");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_ICON) throw new Error("icon too large");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const data = `data:${type};base64,${btoa(binary)}`;
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  cache.set(href, data);
  return data;
}

/** The icon each page should show for the theme, so Firefox's own icon
 * loading, which ignores `media`, doesn't put the other one back. */
const wanted = new WeakMap();

async function setIcon(browser, href) {
  const win = browser.ownerDocument?.defaultView;
  const tab = win?.gBrowser?.getTabForBrowser(browser);
  if (!tab) return;
  const page = browser.currentURI?.spec;
  const data = await asData(href);
  if (!data || browser.currentURI?.spec !== page) return;
  wanted.set(browser, { page, data });
  if (tab.getAttribute("image") !== data) win.gBrowser.setIcon(tab, data);
  watch(win);
}

function watch(win) {
  if (win.limaTabIconsWatching) return;
  win.limaTabIconsWatching = true;
  win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
    if (!event.detail?.changed?.includes("image")) return;
    const tab = event.target;
    const want = wanted.get(tab.linkedBrowser);
    if (!want || want.page !== tab.linkedBrowser.currentURI?.spec || !tab.getAttribute("image")) return;
    if (tab.getAttribute("image") !== want.data) win.gBrowser.setIcon(tab, want.data);
  });
}

/** Draws an SVG icon again, so its own light/dark rules apply. */
function redraw(tab) {
  const image = tab.querySelector(".tab-icon-image");
  const src = tab.getAttribute("image") ?? "";
  if (!image || !/\.svg(?:[?#]|$)|^data:image\/svg/i.test(src)) return;
  image.removeAttribute("src");
  tab.ownerDocument.defaultView.requestAnimationFrame(() => image.setAttribute("src", src));
}

async function refreshWindow(win) {
  const theme = lazy.LimaAppearance.theme();
  for (const tab of win.gBrowser?.tabs ?? []) {
    if (!tab.linkedPanel || tab.hasAttribute("pending")) continue;
    const browser = tab.linkedBrowser;
    if (!/^https?:/.test(browser.currentURI?.spec ?? "")) continue;
    let icons = null;
    try { icons = await browser.browsingContext?.currentWindowGlobal?.getActor("LimaPage").sendQuery("icons"); } catch {}
    const chosen = icons && iconForTheme(safeIcons(icons), theme);
    if (chosen) await setIcon(browser, chosen.href);
    else redraw(tab);
  }
}

let watching = false;

export const LimaTabIcons = {
  /** A page just showed: pick its icon for the current theme. */
  apply(browser, icons) {
    const chosen = iconForTheme(safeIcons(icons), lazy.LimaAppearance.theme());
    return chosen ? setIcon(browser, chosen.href) : Promise.resolve();
  },

  install() {
    if (watching) return;
    watching = true;
    lazy.LimaAppearance.subscribe(() => {
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        if (!win.closed) refreshWindow(win).catch(error => Cu.reportError(error));
      }
    });
  },
};
