/* Recipe Importer: turns the recipe on the current page into a living note
 * (a ```recipe block: servings, Metric/US, checklist, timeline, timers,
 * cooking mode and an appendix), filed under Recipes. The page's own
 * structured data, or its Ingredients and Method sections, read on this Mac
 * (ui/recipe-detect.sys.mjs); nothing is sent to an AI provider.
 *
 * A recognized recipe announces itself with a small "Recipe" chip in the
 * address field that pulses once in lime. It offers Save to Notebook,
 * Cooking View and Print. It never pops over the page, and a site gets it at
 * most once a day. */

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
    item("Cooking View", () => report(LimaRecipes.importFrom(win, browser, { cook: true })), "C"),
    item("Print…", async () => win.PrintUtils.startPrintWindow(browser.browsingContext), "P"));
  popup.openPopup(doc.getElementById(CHIP), "bottomright topright", 0, 4, false, false);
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
  const select = () => paintChip(win);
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
    if (browser.limaRecipeChip !== url) {
      if (!claimAnnouncement(url)) return;
      browser.limaRecipeChip = url;
      browser.limaRecipePulsed = false;
    }
    if (browser === win.gBrowser.selectedBrowser) paintChip(win);
  },

  /** Saves the selected tab's recipe and opens it (in Cook along with
   * `cook`). Saving the same page again opens the note it already made.
   * Returns the note, or null (with a reason) when there's nothing to save. */
  async importFrom(win, browser = win.gBrowser.selectedBrowser, { cook = false } = {}) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return { error: "Recipes aren't saved from private windows." };
    const url = browser?.currentURI?.spec ?? "";
    const open = id => lazy.LimaTabs.openOrFocus(win, `about:lima?note=${encodeURIComponent(id)}${cook ? "&cook=1" : ""}`);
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
