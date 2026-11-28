/* Recipe Importer: turns the recipe on the current page into a living note
 * (a ```recipe block: servings, Metric/US, checklist, timers, cooking mode),
 * filed under Recipes. Uses the page's own structured data; nothing is sent
 * to an AI provider. */

import { findRecipes, recipeFrom, recipeMarkdown } from "resource://lima/ui/recipe.sys.mjs";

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
  const data = await actor?.sendQuery("recipe").catch(() => null);
  if (!data) return null;
  const found = findRecipes(data.jsonld)[0] ?? (data.microdata?.recipeIngredient?.length ? data.microdata : null);
  if (!found) return null;
  const recipe = recipeFrom(found, data.url);
  return recipe.ingredients.length || recipe.steps.length ? recipe : null;
}

export const LimaRecipes = {
  pageRecipe,

  /** Imports the selected tab's recipe and opens it. Returns the note, or
   * null (with a reason) when there's nothing to import. */
  async importFrom(win, browser = win.gBrowser.selectedBrowser) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return { error: "Recipes aren't imported from private windows." };
    const recipe = await pageRecipe(browser);
    if (!recipe) return { error: "This page doesn't publish a recipe Lima can read." };
    const note = await lazy.LimaNotesBookmarks.createNote({ title: recipe.title, kind: "classic", markdown: recipeMarkdown(recipe) });
    try { await lazy.LimaNotesBookmarks.organize(note.id, "Recipes"); } catch {}
    lazy.LimaTabs.openOrFocus(win, `about:lima?note=${encodeURIComponent(note.id)}`);
    return { note };
  },
};
