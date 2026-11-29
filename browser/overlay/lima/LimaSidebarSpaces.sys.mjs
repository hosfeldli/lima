/* Optional browser Spaces use Zen's real tab containers and switcher. */
import { SIDEBAR_PREFS, watchSidebarToggle } from "resource://lima/LimaSidebarActions.sys.mjs";

const USED = "lima.sidebar.hasUsedSpaces";
const installed = new WeakSet();

export function preserveSpaceLayout() {
  const [pref, , fallback] = SIDEBAR_PREFS.spaces;
  return Services.prefs.getBoolPref(pref, fallback) || Services.prefs.getBoolPref(USED, false);
}

export const LimaSidebarSpaces = {
  install(win) {
    if (installed.has(win)) return;
    installed.add(win);
    const doc = win.document;
    const root = doc.documentElement;
    const manager = win.gZenWorkspaces;
    const expandPins = () => {
      const space = manager?.activeWorkspaceElement;
      if (!root.hasAttribute("lima-spaces") && space?.hasCollapsedPinnedTabs) space.collapsiblePins.collapsed = false;
    };
    watchSidebarToggle(win, "spaces", enabled => {
      // After the user opts in, startup must leave their tabs in their Spaces
      // even if they later hide the controls.
      if (enabled && !Services.prefs.getBoolPref(USED, false)) Services.prefs.setBoolPref(USED, true);
      root.toggleAttribute("lima-spaces", enabled);
      // The macOS native menu reads the XUL hidden state when it opens.
      doc.getElementById("zen-spaces-menubar")?.toggleAttribute("hidden", !enabled);
      doc.querySelector('#zenCreateNewPopup > [command="cmd_zenOpenWorkspaceCreation"]')?.toggleAttribute("hidden", !enabled);
      expandPins();
    });
    manager?.promiseInitialized?.then(() => { if (!win.closed) expandPins(); }).catch(Cu.reportError);
    manager?.addChangeListeners?.(expandPins);
    win.addEventListener("unload", () => manager?.removeChangeListeners?.(expandPins), { once: true });
  },
};
