// window.lima for the Mac's own pages shown on the phone (the Cookbook page,
// Cookbook/RecipePage.swift). On the Mac the LimaChild actor installs it; here
// this script does, at document start, with the same shape:
//   lima.request(method, params) -> Promise   (the runtime's calls: cookbook.*, pages.*)
//   lima.browser(kind, payload)  -> Promise   (the browser's: cookbook, recipeTimers)
//   lima.on(callback)                         (events: recipe.timers, cookbook.changed)
//   lima.openTab(url), lima.copy(text), lima.replaceURL(url)
// Every call goes to Cookbook/RecipePageBridge.swift, which answers it from the
// phone's own stores, or refuses it with a reason the page shows.
(() => {
  if (window.lima) return;
  const handler = window.webkit?.messageHandlers?.lima;
  if (!handler) return;
  const listeners = [];
  // Errors reach the page as the Mac's do: { code, message }.
  const send = (kind, name, params, code) => handler.postMessage({ kind, name: String(name), params: JSON.stringify(params ?? null) })
    .then(text => (text == null ? null : JSON.parse(text)))
    .catch(error => { throw { code, message: String(error?.message ?? error).replace(/^Error: /, "") }; });
  const lima = {
    request: (method, params) => send("request", method, params, "error"),
    browser: (kind, payload) => send("browser", kind, payload, "browser"),
    on: callback => { if (typeof callback === "function") listeners.push(callback); },
    openTab: url => { send("phone", "openTab", { url: String(url) }, "phone").catch(() => {}); },
    copy: text => { send("phone", "copy", { text: String(text) }, "phone").catch(() => {}); },
    replaceURL: () => {},
  };
  Object.defineProperty(window, "lima", { value: Object.freeze(lima), configurable: false, writable: false });
  // The app calls this with each event, as the actor's receiveMessage does.
  Object.defineProperty(window, "limaPhoneEvent", {
    value: message => {
      for (const listener of listeners) {
        try { listener(message); } catch (error) { console.error(error); }
      }
    },
  });
})();
