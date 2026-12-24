// The phone's runner for Lima's recipe-detect, appended to the classic bundle by
// recipe_bundle.py. It runs in Lima's own content world, so the page can't see
// or change it, and tells the app what it found (or that there's nothing).
const { detectRecipe, recipeHint } = modules["recipe-detect.sys.mjs"];
let told = null;

function tell(found) {
  const message = found ? JSON.stringify(found) : "";
  if (message === told) return;
  told = message;
  try { window.webkit.messageHandlers.limaRecipe.postMessage(message); } catch {}
}

function look() {
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return false;
  let recipe = null;
  try {
    if (recipeHint(document)) recipe = detectRecipe(document, { url: location.href });
  } catch {}
  tell(recipe ? { url: location.href, recipe } : null);
  return !!recipe;
}

// The app asks again when the address changes without a new page.
window.__limaLookForRecipe = () => { told = null; return look(); };

if (!look()) {
  // Some pages add their recipe data after the document is parsed.
  addEventListener("load", () => { if (!look()) setTimeout(look, 1500); }, { once: true });
}
addEventListener("pageshow", event => { if (event.persisted) { told = null; look(); } });
