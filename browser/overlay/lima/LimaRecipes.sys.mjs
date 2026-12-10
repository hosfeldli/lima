/* Recipe Importer: turns the recipe on the current page into a living note
 * (a ```recipe block: servings, Metric/US, checklist, timeline, timers,
 * cooking mode and an appendix), filed under Recipes. The page's own
 * structured data, or its Ingredients and Method sections, read on this Mac
 * (ui/recipe-detect.sys.mjs); nothing is sent to an AI provider.
 *
 * A recognized recipe announces itself in a card at the bottom of the
 * sidebar (Save to Notebook, Print), at most once a day for a site and never
 * over the page. When the card goes (it expires after 12 seconds, or you
 * dismiss or use it), a small "Recipe" button waits in the address field,
 * pulsing once in lime, with the same choices. Saving opens the recipe;
 * Cook along is a button there, never started for you. */

import { announceOnce, recipeMarkdown } from "resource://lima/ui/recipe.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const CHIP = "lima-recipe-chip";
const MENU = "lima-recipe-menu";
const ANNOUNCED_PREF = "lima.recipes.announced";
/** How long the sidebar card stays before the button takes over. */
export const NOTICE_MS = 12000;

/** The recipe on `browser`'s page, or null. */
export async function pageRecipe(browser) {
  const url = browser?.currentURI?.spec ?? "";
  if (!/^https?:/.test(url)) return null;
  const actor = browser.browsingContext?.currentWindowGlobal?.getActor("LimaPage");
  const recipe = await actor?.sendQuery("recipe").catch(error => { Cu.reportError(error); return null; });
  if (!recipe || !Array.isArray(recipe.ingredients) || !Array.isArray(recipe.steps)) return null;
  return recipe.ingredients.length && recipe.steps.length ? recipe : null;
}

/** Whether the page showing in `browser` looked like a recipe when it loaded. */
export function isRecipePage(browser) {
  return !!browser?.limaRecipeURL && browser.limaRecipeURL === browser.currentURI?.spec;
}

function hostOf(url) {
  try { return new URL(url).host.replace(/^www\./, ""); } catch { return ""; }
}

/** Marks the site as announced today; false when it already was. */
function claimAnnouncement(url) {
  let record = {};
  try { record = JSON.parse(Services.prefs.getStringPref(ANNOUNCED_PREF, "{}")); } catch {}
  const { allowed, record: next } = announceOnce(record, hostOf(url));
  Services.prefs.setStringPref(ANNOUNCED_PREF, JSON.stringify(next));
  return allowed;
}

function paintChip(win) {
  const chip = win.document.getElementById(CHIP);
  if (!chip) return;
  const browser = win.gBrowser.selectedBrowser;
  const showing = !!browser?.limaRecipeChip && browser.limaRecipeChip === browser.currentURI?.spec && isRecipePage(browser);
  chip.hidden = !showing;
  if (!showing) chip.removeAttribute("lima-announce");
  // The lime pulse plays once, the first time the chip appears for this page.
  else if (!browser.limaRecipePulsed) {
    browser.limaRecipePulsed = true;
    chip.removeAttribute("lima-announce");
    chip.getBoundingClientRect();
    chip.setAttribute("lima-announce", "true");
    win.setTimeout(() => chip.removeAttribute("lima-announce"), 1200);
  }
}

function openMenu(win) {
  const doc = win.document;
  const popup = doc.getElementById(MENU);
  const browser = win.gBrowser.selectedBrowser;
  const item = (label, action, accesskey) => {
    const node = doc.createXULElement("menuitem");
    node.setAttribute("label", label);
    if (accesskey) node.setAttribute("accesskey", accesskey);
    node.addEventListener("command", () => action().catch?.(error => Cu.reportError(error)));
    return node;
  };
  const report = async promise => {
    const result = await promise;
    if (result?.error) lazy.showToast(win, { title: result.error, tone: "bad" });
  };
  popup.replaceChildren(
    item("Save to Notebook", () => report(LimaRecipes.importFrom(win, browser)), "S"),
    item("Print…", async () => win.PrintUtils.startPrintWindow(browser.browsingContext), "P"));
  popup.openPopup(doc.getElementById(CHIP), "bottomright topright", 0, 4, false, false);
}

/** The card at the bottom of the sidebar for the recipe on `browser`; when
 * it goes, the address field's button takes over. */
function showNotice(win, browser) {
  const url = browser.limaRecipeNotice;
  browser.limaRecipeNotice = null;
  const handOver = () => {
    if (browser.currentURI?.spec !== url) return;
    browser.limaRecipeChip = url;
    browser.limaRecipePulsed = false;
    if (browser === win.gBrowser.selectedBrowser) paintChip(win);
  };
  const report = async promise => {
    const result = await promise;
    if (result?.error) lazy.showToast(win, { title: result.error, tone: "bad" });
  };
  let toast = null;
  try {
    toast = lazy.showToast(win, {
      title: "This page is a recipe",
      detail: hostOf(url),
      actions: [
        ["Save to Notebook", () => report(LimaRecipes.importFrom(win, browser))],
        ["Print…", () => win.PrintUtils.startPrintWindow(browser.browsingContext)],
      ],
      duration: NOTICE_MS,
      preview: { icon: browser.mIconURL || win.gBrowser.getTabForBrowser(browser)?.getAttribute("image") || "" },
    });
  } catch (error) { Cu.reportError(error); }
  if (!toast) { handOver(); return; }
  toast.classList.add("lima-recipe-notice");
  toast.limaClosed = () => win.setTimeout(handOver, 0);
}

/** Shows `browser`'s waiting recipe card if it's the tab in front. */
function noticeIfFront(win) {
  const browser = win.gBrowser.selectedBrowser;
  if (browser?.limaRecipeNotice && browser.limaRecipeNotice === browser.currentURI?.spec && isRecipePage(browser)) showNotice(win, browser);
}

function installChip(win) {
  const doc = win.document;
  if (doc.getElementById(CHIP) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  const host = doc.getElementById("page-action-buttons");
  if (!host) return;
  const chip = doc.createXULElement("hbox");
  chip.id = CHIP;
  chip.className = "urlbar-page-action";
  chip.setAttribute("role", "button");
  chip.setAttribute("tabindex", "0");
  chip.setAttribute("aria-haspopup", "menu");
  chip.setAttribute("tooltiptext", "This page is a recipe");
  chip.setAttribute("aria-label", "Recipe: save, cook or print");
  chip.hidden = true;
  const image = doc.createXULElement("image");
  image.className = "urlbar-icon";
  const label = doc.createXULElement("label");
  label.className = "lima-recipe-chip-label";
  label.setAttribute("value", "Recipe");
  chip.append(image, label);
  const popup = doc.createXULElement("menupopup");
  popup.id = MENU;
  (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(popup);
  const activate = event => {
    event.preventDefault();
    event.stopPropagation();
    openMenu(win);
  };
  chip.addEventListener("click", event => { if (event.button === 0) activate(event); });
  chip.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") activate(event); });
  host.prepend(chip);
  const listener = {
    onLocationChange(browser, webProgress) {
      if (webProgress?.isTopLevel && browser === win.gBrowser.selectedBrowser) paintChip(win);
    },
  };
  win.gBrowser.addTabsProgressListener(listener);
  const select = () => { paintChip(win); noticeIfFront(win); };
  win.gBrowser.tabContainer.addEventListener("TabSelect", select);
  win.addEventListener("unload", () => {
    win.gBrowser.removeTabsProgressListener(listener);
    win.gBrowser.tabContainer.removeEventListener("TabSelect", select);
  }, { once: true });
}

export const LimaRecipes = {
  pageRecipe,
  isRecipePage,
  announceOnce,

  install(win) { installChip(win); },

  /** LimaPage saw a recipe as `browser`'s page loaded. */
  found(browser, url) {
    browser.limaRecipeURL = url;
    const win = browser.ownerDocument?.defaultView;
    if (!win?.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    if (browser.limaRecipeChip !== url && browser.limaRecipeNotice !== url) {
      if (!claimAnnouncement(url)) return;
      // The sidebar card first (now, or when you switch to the tab); the
      // address field's button once it goes.
      browser.limaRecipeNotice = url;
    }
    if (browser === win.gBrowser.selectedBrowser) { paintChip(win); noticeIfFront(win); }
  },

  /** Saves the selected tab's recipe and opens it (the recipe itself; Cook
   * along is a button there). Saving the same page again opens the note it
   * already made.
   * Returns the note, or null (with a reason) when there's nothing to save. */
  async importFrom(win, browser = win.gBrowser.selectedBrowser) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return { error: "Recipes aren't saved from private windows." };
    const url = browser?.currentURI?.spec ?? "";
    const open = id => lazy.LimaTabs.openOrFocus(win, `about:lima?note=${encodeURIComponent(id)}`);
    if (browser?.limaRecipeNote?.url === url) {
      open(browser.limaRecipeNote.id);
      return { note: { id: browser.limaRecipeNote.id } };
    }
    const recipe = await pageRecipe(browser);
    if (!recipe) return { error: "Lima couldn't find a recipe on this page." };
    // Notes show only pictures saved with them, so the photo comes along.
    if (/^https?:/.test(recipe.image)) {
      try {
        const image = await lazy.LimaBridge.request("notes.image.add", { source: recipe.image, alt: recipe.title });
        recipe.image = image?.id ? `lima-attachment:${image.id}` : "";
      } catch { recipe.image = ""; }
    }
    const note = await lazy.LimaNotesBookmarks.createNote({ title: recipe.title, kind: "classic", markdown: recipeMarkdown(recipe) });
    try { await lazy.LimaNotesBookmarks.organize(note.id, "Recipes"); } catch {}
    if (browser) browser.limaRecipeNote = { url, id: note.id };
    open(note.id);
    return { note };
  },
};
