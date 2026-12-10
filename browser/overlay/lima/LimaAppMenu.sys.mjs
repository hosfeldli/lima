/* The Lima Menu (round 8, D4): the button at the top right of the toolbar
 * opens Lima's own menu instead of Firefox's and Zen's app menu (⋯).
 *
 * The button stays Firefox's #PanelUI-menu-button, so it keeps its place,
 * size, toolbar keyboard navigation, compact mode and private windows; it
 * wears Lima's mark and is called "Lima Menu". Every way into the old menu
 * (a click, Return or Space on the button, anything calling PanelUI.show or
 * PanelUI.toggle) opens this one. Firefox's panel stays in the window for
 * the notifications anchored to the button (an add-on asking for access).
 *
 * The menu is a menupopup built from ui/app-menu.sys.mjs, in groups: New ·
 * Lima · Library · Page · Lima itself. Items run the same window commands
 * as the menu bar and shortcuts (so Lima's versions answer: ⌘F's find pill,
 * ⌘J's Downloads panel, ⌘I's Inspect Page, Settings), or Lima Search's
 * commands. Shortcuts are read from the window's <key>s as it opens, so a
 * shortcut changed in about:keyboard shows as changed. Submenus (Bookmarks,
 * History, New Tab in Container, More Tools, Help) fill as they open.
 *
 * Arrow keys, Return and Escape work as in any menu. It opens with a short
 * settle (LimaSidebarMotion's `open`, 140 ms), and at once under Reduce
 * Motion. While App Lock or Censor Mode holds the window it doesn't open,
 * and closes if one starts while it's open. Mini Lima keeps its own ⋯ menu. */

import { MOTION } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
import { APP_MENU, BUTTON_LABEL, HELP_URL, MENU_ID, SUBMENUS, TOOLS, ZOOM, shownIn, zoomLabel } from "resource://lima/ui/app-menu.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaTranslate: "resource://lima/LimaTranslate.sys.mjs",
  LoginHelper: "resource://gre/modules/LoginHelper.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  ShortcutUtils: "resource://gre/modules/ShortcutUtils.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  limaSettingsURL: "resource://lima/ui/browser-settings.sys.mjs",
});

const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;
const RECENT = 10;
const log = message => Services.console.logStringMessage(`[lima] app menu: ${message}`);
const system = () => Services.scriptSecurityManager.getSystemPrincipal();
const reducedMotion = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** App Lock or Censor Mode holds the window: nothing behind it opens. */
function held(win) {
  const root = win.document.documentElement;
  return root.hasAttribute("lima-locked") || root.hasAttribute("lima-censor") || !!lazy.LimaCensor?.on;
}

/** "⌘T", from the window's <key> (empty when it has none). */
function shortcut(doc, id) {
  const key = id && doc.getElementById(id);
  if (!key || key.localName !== "key" || key.hasAttribute("disabled")) return "";
  if (!key.getAttribute("key") && !key.getAttribute("keycode")) return "";
  try { return lazy.ShortcutUtils.prettifyShortcut(key); } catch { return ""; }
}

function contextFor(win) {
  const url = win.gBrowser?.selectedBrowser?.currentURI?.spec ?? "";
  return {
    win,
    isPrivate: lazy.PrivateBrowsingUtils.isWindowPrivate(win),
    context: { url, title: win.gBrowser?.selectedTab?.label ?? "" },
    close() {},
    openSearch(target, text = "") { lazy.LimaSearchPanel.open(win, text, { target }); },
  };
}

/** Runs a Lima Search command as ⌘K runs it (without its window). */
async function runLima(win, id) {
  const command = lazy.LimaCommands.get(id);
  if (!command) throw new Error(`no Lima Search command "${id}"`);
  const result = await command.run(contextFor(win), {});
  if (result?.notice) lazy.showToast(win, { title: result.notice, tone: "info" });
}

/** LimaAppMenu's own actions, for items with `run`. */
const RUNS = {
  passwords: win => lazy.LoginHelper.openPasswordManager(win, { entryPoint: "Mainmenu" }),
  translate: win => {
    const browser = win.gBrowser.selectedBrowser;
    return lazy.LimaTranslate.translated(browser) ? lazy.LimaTranslate.restore(win) : lazy.LimaTranslate.translate(win);
  },
  // openPreferences is LimaSettingsRoute's: Lima's Settings.
  settings: win => win.openPreferences(),
  limaHelp: win => win.openTrustedLinkIn(HELP_URL, "tab"),
  troubleshooting: win => win.openTrustedLinkIn("about:support", "tab"),
  about: win => lazy.LimaTabs.openOrFocus(win, lazy.limaSettingsURL("about")),
};

/** Whether an item can run now, and the window's command for it. */
function commandOf(doc, item) {
  return item.command ? doc.getElementById(item.command) : null;
}

function runItem(win, item) {
  LimaAppMenu.lastRun = { id: item.id, at: Date.now() };
  try { lazy.LimaOps.note("app menu", item.id, { win }); } catch {}
  const done = error => { if (error) log(`${item.id}: ${error}\n${error.stack ?? ""}`); };
  try {
    if (item.command) {
      const command = commandOf(win.document, item);
      if (!command) throw new Error(`no command ${item.command}`);
      command.doCommand();
    } else if (item.lima) {
      runLima(win, item.lima).catch(done);
    } else if (item.run) {
      Promise.resolve(RUNS[item.run](win)).catch(done);
    }
  } catch (error) {
    done(error);
  }
}

function menuItem(doc, item, { accel = "" } = {}) {
  const node = doc.createXULElement("menuitem");
  node.id = `${MENU_ID}-${item.id}`;
  node.setAttribute("label", item.label);
  node.dataset.item = item.id;
  if (item.icon) {
    node.classList.add("menuitem-iconic", "lima-menuitem");
    node.setAttribute("image", MENU_ICON(item.icon));
  }
  const text = accel || shortcut(doc, item.key);
  if (text) node.setAttribute("acceltext", text);
  node.addEventListener("command", () => runItem(doc.defaultView, item));
  return node;
}

function separator(doc, id) {
  const node = doc.createXULElement("menuseparator");
  node.id = id;
  return node;
}

function submenu(doc, item) {
  const menu = doc.createXULElement("menu");
  menu.id = `${MENU_ID}-${item.id}`;
  menu.setAttribute("label", item.label);
  menu.dataset.item = item.id;
  menu.dataset.submenu = item.submenu;
  menu.classList.add("menu-iconic", "lima-menuitem");
  if (item.icon) menu.setAttribute("image", MENU_ICON(item.icon));
  const popup = doc.createXULElement("menupopup");
  popup.id = `${MENU_ID}-${item.id}-popup`;
  popup.classList.add("lima-app-submenu");
  menu.append(popup);
  popup.addEventListener("popupshowing", event => {
    if (event.target !== popup) return;
    try { FILL[item.submenu](doc.defaultView, popup); } catch (error) { log(`${item.submenu}: ${error}`); }
  });
  return menu;
}

/** A page from History or Bookmarks: opens in a new tab, as Lima opens pages. */
function pageItem(doc, { title, url }, index, prefix) {
  const node = doc.createXULElement("menuitem");
  node.id = `${MENU_ID}-${prefix}-${index}`;
  node.setAttribute("label", title || url);
  node.setAttribute("tooltiptext", url);
  node.classList.add("menuitem-iconic", "lima-app-menu-page");
  node.setAttribute("image", `page-icon:${url}`);
  node.dataset.url = url;
  node.addEventListener("command", () => {
    LimaAppMenu.lastRun = { id: `${prefix}-page`, at: Date.now() };
    doc.defaultView.openTrustedLinkIn(url, "tab");
  });
  return node;
}

function fixed(win, popup, parts) {
  const doc = win.document;
  const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  popup.replaceChildren();
  for (const item of parts) {
    if (!shownIn(item, { isPrivate })) continue;
    if (item.separatorBefore) popup.append(separator(doc, `${MENU_ID}-${item.id}-sep`));
    const node = menuItem(doc, item);
    const command = commandOf(doc, item);
    if (command?.hasAttribute("disabled")) node.setAttribute("disabled", "true");
    popup.append(node);
  }
}

function recentHistory(limit) {
  const history = lazy.PlacesUtils.history;
  const query = history.getNewQuery();
  const options = history.getNewQueryOptions();
  options.sortingMode = options.SORT_BY_DATE_DESCENDING;
  options.resultType = options.RESULTS_AS_URI;
  options.maxResults = limit;
  options.queryType = options.QUERY_TYPE_HISTORY;
  const root = history.executeQuery(query, options).root;
  root.containerOpen = true;
  const pages = [];
  try {
    for (let i = 0; i < root.childCount; i++) {
      const node = root.getChild(i);
      if (/^https?:/.test(node.uri)) pages.push({ title: node.title, url: node.uri });
    }
  } finally {
    root.containerOpen = false;
  }
  return pages;
}

/** Each submenu, filled as it opens. */
const FILL = {
  bookmarks(win, popup) {
    fixed(win, popup, SUBMENUS.bookmarks);
    const doc = win.document;
    const marker = separator(doc, `${MENU_ID}-bookmarks-recent-sep`);
    marker.hidden = true;
    popup.append(marker);
    lazy.PlacesUtils.bookmarks.getRecent(RECENT).then(items => {
      const pages = items.filter(item => item.url && /^https?:/.test(item.url.href)).map(item => ({ title: item.title, url: item.url.href }));
      if (!pages.length || !popup.contains(marker)) return;
      marker.hidden = false;
      popup.append(...pages.map((page, index) => pageItem(doc, page, index, "bookmark")));
    }).catch(error => log(`recent bookmarks: ${error}`));
  },
  history(win, popup) {
    fixed(win, popup, SUBMENUS.history);
    const doc = win.document;
    const tabs = win.SessionStore?.getClosedTabCountForWindow?.(win) ?? 0;
    const windows = win.SessionStore?.getClosedWindowCount?.() ?? 0;
    popup.querySelector(`#${MENU_ID}-reopen-tab`)?.toggleAttribute("disabled", !tabs);
    popup.querySelector(`#${MENU_ID}-reopen-window`)?.toggleAttribute("disabled", !windows);
    let pages = [];
    try { pages = recentHistory(RECENT); } catch (error) { log(`recent history: ${error}`); }
    if (pages.length) popup.append(separator(doc, `${MENU_ID}-history-recent-sep`), ...pages.map((page, index) => pageItem(doc, page, index, "history")));
  },
  containers(win, popup) {
    const doc = win.document;
    popup.replaceChildren();
    let containers = [];
    try { containers = lazy.LimaContainers.list(win) ?? []; } catch (error) { log(`containers: ${error}`); }
    containers.forEach((folder, index) => {
      const node = doc.createXULElement("menuitem");
      node.id = `${MENU_ID}-container-${index}`;
      node.setAttribute("label", folder.label || "Container");
      node.classList.add("menuitem-iconic", "lima-menuitem");
      node.setAttribute("image", MENU_ICON("container"));
      node.addEventListener("command", () => {
        LimaAppMenu.lastRun = { id: "container-tab", at: Date.now() };
        lazy.LimaContainers.newTab(win, folder);
      });
      popup.append(node);
    });
    if (containers.length) popup.append(separator(doc, `${MENU_ID}-containers-sep`));
    popup.append(menuItem(doc, { id: "new-container", label: "New Container…", icon: "plus", lima: "new-container" }));
  },
  tools(win, popup) {
    const doc = win.document;
    popup.replaceChildren();
    // Firefox's Browser Tools: the menu bar's item, or the DevTools key that starts them.
    for (const tool of TOOLS) {
      const item = doc.getElementById(tool.menu);
      const original = item && !item.hidden && item.getAttribute("hidden") !== "true" ? item : doc.getElementById(tool.key);
      if (!original || (original.localName === "key" && original.hasAttribute("disabled"))) continue;
      const node = doc.createXULElement("menuitem");
      node.id = `${MENU_ID}-tool-${tool.id}`;
      node.dataset.tool = tool.id;
      node.setAttribute("label", tool.label);
      const accel = shortcut(doc, tool.key);
      if (accel) node.setAttribute("acceltext", accel);
      if (original.localName === "menuitem" && original.getAttribute("disabled") === "true") node.setAttribute("disabled", "true");
      node.addEventListener("command", () => {
        LimaAppMenu.lastRun = { id: `tool:${tool.id}`, at: Date.now() };
        original.doCommand();
      });
      popup.append(node);
    }
  },
  help(win, popup) {
    fixed(win, popup, SUBMENUS.help);
  },
};

/** − 100% + and full screen, in one row. */
function zoomRow(doc) {
  const row = doc.createXULElement("hbox");
  row.id = `${MENU_ID}-zoom`;
  row.className = "lima-app-menu-zoom";
  row.setAttribute("align", "center");
  const label = doc.createXULElement("label");
  label.className = "lima-app-menu-zoom-label";
  label.setAttribute("value", "Zoom");
  const spacer = doc.createXULElement("spacer");
  spacer.setAttribute("flex", "1");
  const button = (name, spec) => {
    const node = doc.createXULElement("toolbarbutton");
    node.id = `${MENU_ID}-zoom-${name}`;
    node.className = "lima-app-menu-zoom-button";
    const accel = shortcut(doc, spec.key);
    node.setAttribute("tooltiptext", accel ? `${spec.label} (${accel})` : spec.label);
    node.setAttribute("aria-label", spec.label);
    if (spec.icon) node.setAttribute("image", MENU_ICON(spec.icon));
    node.addEventListener("command", event => {
      event.stopPropagation();
      const win = doc.defaultView;
      LimaAppMenu.lastRun = { id: `zoom-${name}`, at: Date.now() };
      if (name === "fullScreen") {
        // As Firefox does: the menu goes before the window changes size.
        doc.getElementById(MENU_ID)?.hidePopup();
        win.setTimeout(() => doc.getElementById(spec.command)?.doCommand(), 0);
        return;
      }
      doc.getElementById(spec.command)?.doCommand();
      // FullZoom changes the page asynchronously; FullZoomChange repaints too.
      paintZoom(win);
      win.setTimeout(() => paintZoom(win), 120);
    });
    return node;
  };
  const reset = button("reset", ZOOM.reset);
  reset.classList.add("lima-app-menu-zoom-reset");
  row.append(label, spacer, button("reduce", ZOOM.reduce), reset, button("enlarge", ZOOM.enlarge), button("fullScreen", ZOOM.fullScreen));
  return row;
}

function paintZoom(win) {
  const reset = win.document.getElementById(`${MENU_ID}-zoom-reset`);
  if (!reset) return;
  let zoom = 1;
  try { zoom = win.ZoomManager.getZoomForBrowser(win.gBrowser.selectedBrowser); } catch {}
  reset.setAttribute("label", zoomLabel(zoom));
  const full = win.document.getElementById(`${MENU_ID}-zoom-fullScreen`);
  full?.toggleAttribute("checked", !!win.fullScreen);
  full?.setAttribute("aria-label", win.fullScreen ? "Exit Full Screen" : ZOOM.fullScreen.label);
}

function build(win) {
  const doc = win.document;
  const popup = doc.createXULElement("menupopup");
  popup.id = MENU_ID;
  popup.setAttribute("aria-label", BUTTON_LABEL);
  popup.classList.add("lima-app-menu");
  APP_MENU.forEach((group, index) => {
    if (index) popup.append(separator(doc, `${MENU_ID}-sep-${group.group}`));
    for (const item of group.items) {
      let node;
      if (item.kind === "zoom") node = zoomRow(doc);
      else if (item.submenu) node = submenu(doc, item);
      else node = menuItem(doc, item);
      node.dataset.group = group.group;
      popup.append(node);
    }
  });
  popup.addEventListener("popupshowing", event => {
    if (event.target !== popup) return;
    if (held(win)) { event.preventDefault(); return; }
    refresh(win, popup);
  });
  popup.addEventListener("popupshown", event => {
    if (event.target !== popup || reducedMotion(win)) return;
    // A short settle from the button: LimaSidebarMotion's open.
    popup.animate([{ opacity: 0, transform: "translateY(-4px) scale(.98)" }, { opacity: 1, transform: "none" }],
      { duration: MOTION.open, easing: SETTLE });
  });
  popup.addEventListener("popuphidden", event => {
    if (event.target !== popup) return;
    LimaAppMenu.closedAt = Date.now();
    const button = doc.getElementById("PanelUI-menu-button");
    button?.removeAttribute("open");
    doc.getElementById("PanelUI-button")?.removeAttribute("open");
  });
  (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(popup);
  return popup;
}

/** Shortcuts, private-window items, disabled commands and the zoom, as it opens. */
function refresh(win, popup) {
  const doc = win.document;
  const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  for (const group of APP_MENU) {
    for (const item of group.items) {
      const node = doc.getElementById(`${MENU_ID}-${item.id}`);
      if (!node) continue;
      node.hidden = !shownIn(item, { isPrivate });
      if (node.localName === "menuitem") {
        const text = shortcut(doc, item.key);
        if (text) node.setAttribute("acceltext", text); else node.removeAttribute("acceltext");
        const command = commandOf(doc, item);
        node.toggleAttribute("disabled", !!command && command.getAttribute("disabled") === "true");
      }
    }
  }
  const translate = doc.getElementById(`${MENU_ID}-translate`);
  if (translate) {
    const browser = win.gBrowser.selectedBrowser;
    const web = /^https?:/.test(browser?.currentURI?.spec ?? "");
    let translated = false;
    try { translated = lazy.LimaTranslate.translated(browser); } catch {}
    translate.setAttribute("label", translated ? "Show Original Page" : "Translate Page");
    translate.toggleAttribute("disabled", !web);
  }
  paintZoom(win);
}

function button(win) {
  return win.document.getElementById("PanelUI-menu-button");
}

export const LimaAppMenu = {
  /** The last item run, for checks: { id, at }. */
  lastRun: null,
  closedAt: 0,
  /** The names `run` items may use (for checks). */
  runs: Object.keys(RUNS),
  held,

  install(win) {
    if (win.limaAppMenu || win.limaMini) return;
    const doc = win.document;
    const menuButton = button(win);
    if (!menuButton || !win.PanelUI) return;
    win.limaAppMenu = true;
    menuButton.setAttribute("lima-app-menu", "true");
    // Firefox's label comes from Fluent; Lima's stays.
    menuButton.removeAttribute("data-l10n-id");
    menuButton.setAttribute("label", BUTTON_LABEL);
    menuButton.setAttribute("tooltiptext", BUTTON_LABEL);
    menuButton.setAttribute("aria-label", BUTTON_LABEL);
    menuButton.setAttribute("aria-haspopup", "menu");
    build(win);

    // Every way into Firefox's menu opens Lima's instead. The originals are
    // kept for support (win.limaFirefoxAppMenu).
    const panelUI = win.PanelUI;
    const original = { show: panelUI.show, toggle: panelUI.toggle, hide: panelUI.hide };
    win.limaFirefoxAppMenu = {
      show: (...args) => original.show.apply(panelUI, args),
      hide: (...args) => original.hide.apply(panelUI, args),
    };
    panelUI.show = event => { this.open(win, { event }); return Promise.resolve(); };
    panelUI.toggle = event => { this.toggle(win, { event }); };
    panelUI.hide = (...args) => {
      this.close(win);
      return original.hide.apply(panelUI, args);
    };

    // App Lock or Censor Mode starting: the menu closes with everything else.
    const root = doc.documentElement;
    const observer = new win.MutationObserver(() => { if (held(win)) this.close(win); });
    observer.observe(root, { attributes: true, attributeFilter: ["lima-locked", "lima-censor"] });
    // The zoom shown follows the page while the menu is open (⌘+ included).
    win.addEventListener("FullZoomChange", () => { if (this.isOpen(win)) paintZoom(win); });
    win.addEventListener("unload", () => observer.disconnect(), { once: true });
  },

  menu(win) {
    return win.document.getElementById(MENU_ID);
  },

  isOpen(win) {
    const state = this.menu(win)?.state;
    return state === "open" || state === "showing";
  },

  toggle(win, options = {}) {
    if (this.isOpen(win)) { this.close(win); return; }
    // The press that closed it (on the button itself) doesn't reopen it.
    if (Date.now() - this.closedAt < 120 && options.event?.type === "mousedown") return;
    this.open(win, options);
  },

  open(win, { event = null } = {}) {
    const doc = win.document;
    if (doc.documentElement.hasAttribute("customizing") || held(win)) return false;
    const popup = this.menu(win);
    const anchor = button(win);
    if (!popup || !anchor) return false;
    if (this.isOpen(win)) return true;
    // Compact mode keeps the toolbar out while something in it is [open].
    anchor.setAttribute("open", "true");
    doc.getElementById("PanelUI-button")?.setAttribute("open", "true");
    const rect = anchor.getBoundingClientRect();
    const onLeft = rect.left + rect.width / 2 < win.innerWidth / 2;
    const triggerEvent = event && event.type !== "command" && win.Event.isInstance(event) ? event : null;
    popup.openPopup(anchor, { position: onLeft ? "after_start" : "after_end", triggerEvent });
    return true;
  },

  close(win) {
    const popup = this.menu(win);
    if (popup && popup.state !== "closed") popup.hidePopup();
  },
};
