/* One set of tab-row states (ui/tab-states.sys.mjs): each of Zen's tab rows
 * carries `lima-row-state` with the one state it shows, and a 12 px badge at
 * its end for the states drawn as one (in a call, back from snooze, one Lima
 * learned you come back to). Loading keeps the thin ring around the icon,
 * playing keeps Firefox's mute button (restyled to match), and an unloaded
 * tab only dims. Never more than one per row.
 *
 * Also here: folder colour strips (Settings → Appearance → Advanced), a
 * thin colour edge beside coloured folders and their tabs. */
import { rowState, stateLabel, BADGE_STATES } from "resource://lima/ui/tab-states.sys.mjs";
import { callProtection } from "resource://lima/LimaCallProtection.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const STRIPS = "lima.sidebar.folderStrips";
const ICON = { call: "camera", snoozed: "clock", learned: "spark" };
const SHARING_ICON = { microphone: "mic", screen: "screen", camera: "camera" };

/** The state `tab` shows now. */
export function stateOf(tab, revisits = lazy.LimaLearning.cachedRevisits()) {
  const sharing = !!tab.getAttribute("sharing") || callProtection(tab) === "active";
  return rowState({
    sharing,
    // Sound, or a tab you muted (Firefox's button shows it either way).
    playing: tab.hasAttribute("soundplaying") || tab.hasAttribute("muted"),
    busy: tab.hasAttribute("busy"),
    woke: tab.hasAttribute("lima-woke"),
    revisit: revisits[lazy.tabURL(tab) ?? ""] ?? 0,
    unloaded: tab.hasAttribute("pending"),
  });
}

function badgeOf(tab) {
  const content = tab.querySelector(":scope > .tab-stack > .tab-content");
  if (!content) return null;
  let badge = content.querySelector(":scope > .lima-row-badge");
  if (!badge) {
    badge = tab.ownerDocument.createElementNS(HTML, "span");
    badge.className = "lima-row-badge";
    badge.setAttribute("role", "img");
    const close = content.querySelector(":scope > .tab-close-button");
    content.insertBefore(badge, close ?? null);
  }
  return badge;
}

/** Applies the state to one row. Returns the state. */
export function paintRow(tab, revisits) {
  if (!tab?.isConnected || tab.closing) return null;
  const state = stateOf(tab, revisits);
  if (state) tab.setAttribute("lima-row-state", state);
  else tab.removeAttribute("lima-row-state");
  if (BADGE_STATES.includes(state)) {
    const badge = badgeOf(tab);
    if (badge) {
      const icon = state === "call" ? SHARING_ICON[tab.getAttribute("sharing")] ?? ICON.call : ICON[state];
      badge.style.maskImage = `url("resource://lima-ui/icons/${icon}.svg")`;
      badge.setAttribute("aria-label", stateLabel(state));
      badge.title = stateLabel(state);
    }
  }
  return state;
}

export const LimaTabStates = {
  install(win) {
    const container = win.gBrowser?.tabContainer;
    if (!container || win.limaTabStates) return;
    win.limaTabStates = true;
    const pending = new Set();
    let frame = 0;
    const flush = () => {
      frame = 0;
      const revisits = lazy.LimaLearning.cachedRevisits();
      for (const tab of pending) paintRow(tab, revisits);
      pending.clear();
    };
    const queue = tab => {
      if (!tab) return;
      pending.add(tab);
      frame ||= win.requestAnimationFrame(flush);
    };
    const WATCHED = new Set(["busy", "soundplaying", "muted", "pending", "sharing"]);
    container.addEventListener("TabAttrModified", event => {
      if (event.detail?.changed?.some?.(name => WATCHED.has(name)) ?? true) queue(event.target);
    });
    for (const type of ["TabOpen", "TabSelect", "SSTabRestored", "TabBrowserDiscarded", "TabBrowserInserted"]) {
      container.addEventListener(type, event => queue(event.target));
    }
    // Leaving a tab can change which one wins (back from snooze ends).
    container.addEventListener("TabSelect", event => queue(event.detail?.previousTab));
    for (const tab of win.gBrowser.tabs) queue(tab);
    win.limaPaintRowStates = () => { for (const tab of win.gBrowser.tabs) queue(tab); };

    // Folder colour strips.
    const root = win.document.documentElement;
    const strips = () => root.toggleAttribute("lima-folder-strips", Services.prefs.getBoolPref(STRIPS, false));
    strips();
    Services.prefs.addObserver(STRIPS, strips);
    win.addEventListener("unload", () => {
      Services.prefs.removeObserver(STRIPS, strips);
      if (frame) win.cancelAnimationFrame(frame);
    }, { once: true });
  },
};
