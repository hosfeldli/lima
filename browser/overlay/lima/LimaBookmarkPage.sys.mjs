/* Bookmark This Page, Lima's own (⌘D, Lima Search, the Bookmarks menu and
 * the site panel's star): the page goes into Other Bookmarks at once, and a
 * toast says so with Undo. No Firefox dialog or star panel opens. A page
 * that's already bookmarked says so, with Remove Bookmark (itself undoable).
 * Bookmarks are Firefox's own, so Lima Search, the Bookmarks menu and
 * bookmark import all see them. See docs/architecture/browser-overrides.md. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  failed: "resource://lima/LimaSidebar.sys.mjs",
});

/** The page a window's current tab shows, when it can be bookmarked. */
function pageOf(win) {
  const browser = win?.gBrowser?.selectedBrowser;
  const url = browser?.currentURI?.spec ?? "";
  if (!/^(https?|file):/i.test(url)) return null;
  return { url, title: win.gBrowser.selectedTab?.label || browser.contentTitle || url };
}

async function remove(win, bookmark) {
  await lazy.PlacesUtils.bookmarks.remove(bookmark.guid);
  lazy.showSidebarNotice(win, { title: "Bookmark removed", detail: bookmark.title,
    actions: [["Undo", () => add(win, { url: bookmark.url, title: bookmark.title }, bookmark.parentGuid)]] });
}

async function add(win, page, parentGuid = lazy.PlacesUtils.bookmarks.unfiledGuid) {
  const made = await lazy.PlacesUtils.bookmarks.insert({ parentGuid, url: page.url, title: page.title });
  const where = parentGuid === lazy.PlacesUtils.bookmarks.unfiledGuid ? "In Other Bookmarks" : "";
  lazy.showSidebarNotice(win, { title: "Bookmarked", detail: [page.title, where].filter(Boolean).join(" · "),
    actions: [["Undo", async () => {
      await lazy.PlacesUtils.bookmarks.remove(made.guid).catch(() => {});
      lazy.showSidebarNotice(win, { title: "Bookmark removed" });
    }]] });
  return made;
}

export const LimaBookmarkPage = {
  /** Bookmarks the page in `win`'s current tab, or says it already is. */
  async run(win) {
    try {
      const page = pageOf(win);
      if (!page) {
        lazy.showSidebarNotice(win, { title: "Nothing to bookmark", detail: "Open a web page first" });
        return null;
      }
      const existing = await lazy.PlacesUtils.bookmarks.fetch({ url: page.url });
      if (existing) {
        const bookmark = { guid: existing.guid, url: page.url, title: existing.title || page.title, parentGuid: existing.parentGuid };
        lazy.showSidebarNotice(win, { title: "Already bookmarked", detail: bookmark.title,
          actions: [["Remove Bookmark", () => remove(win, bookmark)]] });
        return existing;
      }
      return await add(win, page);
    } catch (error) {
      lazy.failed(win, "Bookmark This Page", error, () => this.run(win));
      return null;
    }
  },
};
