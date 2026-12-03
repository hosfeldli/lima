/* Recipe Importer: turns the recipe on the current page into a living note
 * (a ```recipe block: servings, Metric/US, checklist, timeline, timers,
 * cooking mode and an appendix), filed under Recipes. The page's own
 * structured data, or its Ingredients and Method sections, read on this Mac
 * (ui/recipe-detect.sys.mjs); nothing is sent to an AI provider. */

import { recipeMarkdown } from "resource://lima/ui/recipe.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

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

export const LimaRecipes = {
  pageRecipe,
  isRecipePage,

  /** Saves the selected tab's recipe and opens it. Returns the note, or
   * null (with a reason) when there's nothing to save. */
  async importFrom(win, browser = win.gBrowser.selectedBrowser) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return { error: "Recipes aren't saved from private windows." };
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
    lazy.LimaTabs.openOrFocus(win, `about:lima?note=${encodeURIComponent(note.id)}`);
    return { note };
  },
};
