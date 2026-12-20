/* Auto-routing, as suggestions: where each kind of link usually opens for
 * you. With on-device learning on (LimaLearning), Lima learns from where
 * you actually read a site's pages: a Glance you read and closed, a page
 * you kept or saved in Mini Lima, one you made a full tab, a container or
 * folder you put it in. When a page opens somewhere else, the learned chip
 * at the end of the address field (the container chip, LimaContainerRules)
 * asks "Glance?", "Mini Lima?" or "Cooking?". Nothing moves on its own:
 * choosing it moves the page, with Undo; "Not for This Site" stops asking.
 *
 * Containers keep their own offer (their chip and "Always Open … in …"
 * rule); this adds Glance, Mini Lima and folders. Private windows never
 * learn or ask (LimaLearning). Nothing runs but on a page change. */

import { routeSuggestion } from "resource://lima/ui/learning.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaMini: "resource://lima/LimaMini.sys.mjs",
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  act: "resource://lima/LimaFolderMenu.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

/** Sites you said "Not for This Site" to. */
export const DISMISSED_PREF = "lima.routing.dismissed";
const log = message => Services.console.logStringMessage(`[lima] routing: ${message}`);
const dismissed = () => { try { return JSON.parse(Services.prefs.getStringPref(DISMISSED_PREF, "[]")) ?? []; } catch { return []; } };

/** The folders a loose tab could go in: yours, not live folders or
 * containers' own folders (the container chip offers those). */
function folders(win) {
  const containerFolders = new Set();
  try { for (const item of lazy.LimaContainers.list(win)) containerFolders.add(item.folder?.id); } catch {}
  return [...win.document.querySelectorAll("zen-folder")]
    .filter(folder => folder.isZenFolder && !folder.isLiveFolder && !containerFolders.has(folder.id) && folder.label)
    .map(folder => ({ id: folder.id, label: folder.label }));
}

export const LimaRouting = {
  /** The suggestion for the page in front, or null. */
  async offer(win, tab = win.gBrowser.selectedTab) {
    if (!lazy.LimaLearning.enabled() || win.limaMini) return null;
    const url = lazy.tabURL(tab) ?? "";
    if (!/^https?:/.test(url) || tab.hasAttribute("zen-glance-tab") || tab.hasAttribute("zen-essential")) return null;
    const route = await lazy.LimaLearning.route(win, url);
    const inFolder = !!tab.group?.isZenFolder || tab.pinned;
    let placement = null;
    if (!inFolder && !(route?.to && route.to !== "tab")) {
      const list = folders(win);
      const found = list.length ? (await lazy.LimaLearning.placements(win, [{ id: "page", url, title: tab.label ?? "" }], list))?.page : null;
      const folder = found && list.find(item => item.id === found.folder);
      if (folder) placement = { folder: folder.id, name: folder.label, confidence: found.confidence };
    }
    return routeSuggestion({ url, where: "tab", route, placement, inFolder, dismissed: dismissed() });
  },

  /** You chose the suggestion: the page moves there, with Undo. */
  async accept(win, offer, tab) {
    const url = lazy.tabURL(tab) ?? "";
    if (!tab?.isConnected || !url) return;
    if (offer.kind === "folder") {
      const folder = win.document.getElementById(offer.folder);
      if (!folder) return;
      await lazy.act(win, "Move to Folder", () => lazy.LimaTabCleanup.moveRows(win, [tab],
        { parent: folder.id, space: lazy.LimaZen.activeSpaceId(win), pinned: true }),
      () => ({ title: `Moved to ${offer.name}`, detail: tab.label ?? offer.host }));
      return;
    }
    // Glance or Mini Lima: the page opens there and this tab closes; Undo
    // brings the tab back.
    const back = () => { win.SessionWindowUI ? win.SessionWindowUI.undoCloseTab(win) : win.undoCloseTab(); };
    if (offer.kind === "glance") {
      // Over the tab you came from (or the one beside it), once this one is gone.
      const owner = tab.owner?.isConnected && !tab.owner.closing ? tab.owner : win.gBrowser._findTabToBlurTo?.(tab);
      if (!owner || !win.gZenGlanceManager?.openGlance) return;
      win.gBrowser.selectedTab = owner;
      win.gBrowser.removeTab(tab, { animate: false });
      win.gZenGlanceManager.openGlance({ url, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    } else if (offer.kind === "mini") {
      win.gBrowser.removeTab(tab, { animate: true });
      await lazy.LimaMini.open(url);
    } else return;
    // What you chose teaches it too.
    lazy.LimaLearning.routed(win, url, offer.kind, "tab").catch(() => {});
    lazy.showToast(win, { title: `Opened in ${offer.name}`, detail: offer.host, undo: back });
  },

  /** "Not for This Site": never asks about it again. */
  dismiss(host) {
    const list = new Set(dismissed());
    list.add(host);
    Services.prefs.setStringPref(DISMISSED_PREF, JSON.stringify([...list].slice(-200)));
  },

  log,
};
