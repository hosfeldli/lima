/* Per-workspace presentation settings. Zen still owns the tree and its order. */
const PREF = "lima.sidebar.workspace.";
const WORKSPACE = "zen-folder[lima-workspace]:not([lima-agent])";
const LAYOUTS = [
  ["freeform", "Freeform"],
  ["grouped", "Grouped"],
  ["compact", "Compact"],
];
const COLORS = [
  ["default", "Default"],
  ["red", "Red"],
  ["orange", "Orange"],
  ["green", "Green"],
  ["blue", "Blue"],
  ["purple", "Purple"],
];

function workspacePref(folder, setting) {
  return `${PREF}${encodeURIComponent(folder.getAttribute("lima-workspace"))}.${setting}`;
}

function choice(folder, setting, choices, fallback) {
  const value = Services.prefs.getStringPref(workspacePref(folder, setting), fallback);
  return choices.some(([key]) => key === value) ? value : fallback;
}

export function workspaceLayout(folder) {
  return choice(folder, "layout", LAYOUTS, "grouped");
}

function addMenu(win, popup, setting, title, choices, fallback) {
  const doc = win.document;
  const menu = doc.createXULElement("menu");
  const options = doc.createXULElement("menupopup");
  menu.id = `lima-workspace-${setting}-menu`;
  menu.setAttribute("label", title);
  menu.hidden = true;
  menu.append(options);
  let folder;
  for (const [value, label] of choices) {
    const item = doc.createXULElement("menuitem");
    item.setAttribute("type", "radio");
    item.setAttribute("name", menu.id);
    item.setAttribute("value", value);
    item.setAttribute("label", label);
    item.addEventListener("command", () => {
      if (!folder?.isConnected) return;
      const pref = workspacePref(folder, setting);
      if (value === fallback) Services.prefs.clearUserPref(pref);
      else Services.prefs.setStringPref(pref, value);
    });
    options.append(item);
  }
  popup.insertBefore(menu, doc.getElementById("lima-folder-sep"));
  popup.addEventListener("popupshowing", event => {
    if (event.target !== popup) return;
    const target = popup.triggerNode?.closest?.("zen-folder") ??
      popup.anchorNode?.closest?.("zen-folder") ??
      event.explicitOriginalTarget?.closest?.("zen-folder");
    folder = target?.matches(WORKSPACE) ? target : null;
    menu.hidden = !folder;
    if (!folder) return;
    const value = choice(folder, setting, choices, fallback);
    for (const item of options.children) {
      if (item.getAttribute("value") === value) item.setAttribute("checked", "true");
      else item.removeAttribute("checked");
    }
  });
}

export const LimaSidebarLayouts = {
  install(win) {
    const root = win.gBrowser.tabContainer;
    const popup = win.document.getElementById("zenFolderActions");
    if (popup) {
      addMenu(win, popup, "layout", "Workspace Layout", LAYOUTS, "grouped");
      addMenu(win, popup, "color", "Workspace Color", COLORS, "default");
    }
    let frame = 0;
    const refresh = () => {
      frame = 0;
      let resized = false;
      for (const folder of root.querySelectorAll(WORKSPACE)) {
        const layout = workspaceLayout(folder);
        const color = choice(folder, "color", COLORS, "default");
        if (folder.getAttribute("lima-layout") !== layout) {
          folder.setAttribute("lima-layout", layout);
          resized = true;
        }
        if (folder.getAttribute("lima-color") !== color) folder.setAttribute("lima-color", color);
      }
      if (resized) win.limaRelayoutFolders?.();
    };
    const schedule = () => { if (!frame) frame = win.requestAnimationFrame(refresh); };
    const observer = new win.MutationObserver(records => {
      if (records.some(record => record.type === "attributes" || [...record.addedNodes].some(node =>
        node.matches?.(WORKSPACE) || node.querySelector?.(WORKSPACE)))) schedule();
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["lima-workspace", "lima-agent"] });
    Services.prefs.addObserver(PREF, schedule);
    win.addEventListener("unload", () => {
      observer.disconnect();
      Services.prefs.removeObserver(PREF, schedule);
      if (frame) win.cancelAnimationFrame(frame);
    }, { once: true });
    schedule();
  },
};
