/* A recent-tabs switcher: hold ⌃Tab and your last eight tabs appear as
 * pictures, most recent first, like ⌘Tab for apps. Keep holding ⌃ and press
 * Tab (⇧Tab goes back) to move along; let go of ⌃ to switch; Esc stays.
 *
 * A quick ⌃Tab (⌃ let go within 300 ms) is Zen's, unchanged: the next tab
 * in the sidebar (⌃⇧Tab the one before). Settings → Browsing → Advanced
 * turns the switcher off (`lima.tabs.recentSwitcher`).
 *
 * Pictures: a loaded tab is drawn as it is now (drawSnapshot, in memory
 * only); an unloaded one shows the picture Lima kept, or its icon. Nothing
 * loads. Private windows show icons only. */
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  cachedPicture: "resource://lima/LimaTabPreview.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const SWITCHER_PREF = "lima.tabs.recentSwitcher";
export const HOLD_MS = 300;
export const RECENT_COUNT = 8;
const HTML = "http://www.w3.org/1999/xhtml";

/** The tabs to show, most recently used first (the one you're on first). */
export function recentTabs(tabs, { limit = RECENT_COUNT } = {}) {
  return [...tabs].sort((a, b) => (!!b.selected - !!a.selected) || (b.lastAccessed || 0) - (a.lastAccessed || 0)).slice(0, limit);
}

/** Where the selection lands after `presses` Tab presses (⇧ goes back),
 * among `count` tabs where 0 is the one you're on. */
export function stepTo(presses, count) {
  if (count < 2) return 0;
  return ((presses % count) + count) % count;
}

export const LimaTabSwitcher = {
  install(win) {
    if (win.limaTabSwitcher || win.limaMini) return;
    const doc = win.document;
    const gBrowser = win.gBrowser;
    const state = { ctrl: false, pending: null, panel: null, list: [], index: 0 };
    win.limaTabSwitcher = state;

    const candidates = () => [...LimaZen.allTabs(win)].filter(tab => !tab.closing && !tab.hidden && LimaZen.inActiveSpace(win, tab)
      && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab"));
    const privateWindow = () => lazy.PrivateBrowsingUtils.isWindowPrivate(win);

    const picture = async (tab, holder) => {
      const icon = tab.getAttribute("image");
      if (icon) holder.style.setProperty("--lima-switcher-icon", `url("${icon.replace(/"/g, "%22")}")`);
      if (privateWindow()) return;
      try {
        let data = null;
        const global = tab.linkedBrowser?.browsingContext?.currentWindowGlobal;
        if (tab.linkedPanel && !tab.hasAttribute("pending") && global?.drawSnapshot) {
          const width = tab.linkedBrowser.clientWidth || 1200, height = tab.linkedBrowser.clientHeight || 800;
          const scale = 240 / width;
          const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, Math.min(height, width * 0.625)), scale, "white");
          const canvas = doc.createElementNS(HTML, "canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          canvas.getContext("2d").drawImage(bitmap, 0, 0);
          bitmap.close?.();
          data = canvas.toDataURL("image/jpeg", 0.8);
        } else {
          data = await lazy.cachedPicture(win, tab);
        }
        if (data && state.panel) holder.style.backgroundImage = `url("${data}")`;
      } catch {}
    };

    const paint = () => {
      state.panel?.querySelectorAll(".lima-switcher-card").forEach((card, index) => {
        card.toggleAttribute("aria-selected", index === state.index);
        card.setAttribute("aria-selected", String(index === state.index));
      });
      const chosen = state.list[state.index];
      const title = state.panel?.querySelector(".lima-switcher-title");
      if (title) title.textContent = chosen?.label ?? "";
    };

    const open = presses => {
      const list = recentTabs(candidates());
      if (list.length < 2) return false;
      state.list = list;
      state.index = stepTo(presses, list.length);
      const panel = doc.createElementNS(HTML, "div");
      panel.id = "lima-tab-switcher";
      panel.setAttribute("role", "listbox");
      panel.setAttribute("aria-label", "Recent tabs");
      const row = doc.createElementNS(HTML, "div");
      row.className = "lima-switcher-row";
      list.forEach((tab, index) => {
        const card = doc.createElementNS(HTML, "div");
        card.className = "lima-switcher-card";
        card.setAttribute("role", "option");
        card.setAttribute("aria-label", tab.label ?? "");
        const shot = doc.createElementNS(HTML, "div");
        shot.className = "lima-switcher-shot";
        card.append(shot);
        card.addEventListener("mousedown", event => { event.preventDefault(); state.index = index; pick(); });
        row.append(card);
        picture(tab, shot);
      });
      const title = doc.createElementNS(HTML, "div");
      title.className = "lima-switcher-title";
      panel.append(row, title);
      (doc.getElementById("browser") ?? doc.documentElement).append(panel);
      state.panel = panel;
      paint();
      return true;
    };

    const close = () => {
      state.panel?.remove();
      state.panel = null;
      state.list = [];
      state.pending = null;
    };
    const pick = () => {
      const tab = state.list[state.index];
      close();
      if (tab?.isConnected && !tab.closing) gBrowser.selectedTab = tab;
    };
    // A quick ⌃Tab: Zen's next (or previous) tab, as many times as you pressed Tab.
    const neighbour = pending => {
      for (let i = 0; i < Math.abs(pending.presses); i++) gBrowser.tabContainer.advanceSelectedTab(pending.presses < 0 ? -1 : 1, true);
    };

    win.addEventListener("keydown", event => {
      if (event.key === "Control") { state.ctrl = true; return; }
      if (state.panel && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key !== "Tab" || !event.ctrlKey || event.metaKey || event.altKey) return;
      if (!Services.prefs.getBoolPref(SWITCHER_PREF, true)) return;
      // Without ⌃ seen going down (a synthesized key), it's a plain tap: Zen's.
      if (!state.ctrl && !state.panel && !state.pending) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? -1 : 1;
      if (state.panel) {
        state.index = stepTo(state.index + step, state.list.length);
        paint();
        return;
      }
      if (state.pending) { state.pending.presses += step; return; }
      const pending = { presses: step };
      state.pending = pending;
      pending.timer = win.setTimeout(() => {
        if (state.pending !== pending || !state.ctrl) return;
        state.pending = null;
        if (!open(pending.presses)) neighbour(pending);
      }, HOLD_MS);
    }, true);

    win.addEventListener("keyup", event => {
      if (event.key !== "Control") return;
      state.ctrl = false;
      if (state.panel) { pick(); return; }
      const pending = state.pending;
      if (!pending) return;
      win.clearTimeout(pending.timer);
      state.pending = null;
      neighbour(pending);
    }, true);
    // Leaving the window lets go of everything.
    win.addEventListener("blur", () => {
      state.ctrl = false;
      if (state.pending) { win.clearTimeout(state.pending.timer); state.pending = null; }
      if (state.panel) close();
    });
  },
};
