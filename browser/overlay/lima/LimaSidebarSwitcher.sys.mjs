/* Browse | Workspaces, just below the window controls. Both are Zen Spaces, so
 * each keeps its own tabs, selection and scroll position. Any other Spaces
 * you made stay in Zen's own switcher, and Browse returns to the last one. */
import { LimaSpaces } from "resource://lima/LimaSpaces.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";

export const LimaSidebarSwitcher = {
  install(win) {
    const doc = win.document;
    const root = doc.documentElement;
    const manager = win.gZenWorkspaces;
    if (!manager || doc.getElementById("lima-space-switcher")) return;
    const bar = doc.createElementNS(HTML, "div");
    bar.id = "lima-space-switcher";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Space");
    let lastBrowse = null;
    const button = (name, label, target) => {
      const node = doc.createElementNS(HTML, "button");
      node.type = "button";
      node.dataset.space = name;
      node.textContent = label;
      node.title = label;
      node.addEventListener("click", () => {
        const id = target();
        if (id && id !== manager.activeWorkspace) manager.changeWorkspaceWithID(id).catch(Cu.reportError);
      });
      bar.append(node);
      return node;
    };
    const browseSpace = ai => {
      const spaces = manager.getWorkspaces().filter(space => space.uuid !== ai);
      const home = Services.prefs.getStringPref("lima.sidebar.container", "");
      return (spaces.find(space => space.uuid === lastBrowse) ?? spaces.find(space => space.uuid === home) ?? spaces[0])?.uuid;
    };
    const browse = button("browse", "Browse", () => browseSpace(LimaSpaces.aiSpace(win)));
    const workspaces = button("workspaces", "Workspaces", () => LimaSpaces.aiSpace(win));
    const place = doc.getElementById("zen-sidebar-top-buttons");
    if (place) place.after(bar);
    else win.gBrowser.tabContainer.before(bar);

    const paint = () => {
      if (win.closed) return;
      const ai = LimaSpaces.aiSpace(win);
      bar.hidden = !ai;
      const inAI = !!ai && manager.activeWorkspace === ai;
      if (ai && !inAI) lastBrowse = manager.activeWorkspace;
      browse.setAttribute("aria-pressed", String(!inAI));
      workspaces.setAttribute("aria-pressed", String(inAI));
      if (ai) root.setAttribute("lima-space", inAI ? "workspaces" : "browse");
      else root.removeAttribute("lima-space");
      root.toggleAttribute("lima-two-spaces", !!ai && manager.getWorkspaces().length === 2);
    };
    manager.addChangeListeners?.(paint);
    win.addEventListener("ZenWorkspacesUIUpdate", paint);
    Services.obs.addObserver(paint, "lima-spaces-changed");
    win.addEventListener("unload", () => {
      manager.removeChangeListeners?.(paint);
      Services.obs.removeObserver(paint, "lima-spaces-changed");
    }, { once: true });
    manager.promiseInitialized?.then(paint).catch(Cu.reportError);
  },
};
