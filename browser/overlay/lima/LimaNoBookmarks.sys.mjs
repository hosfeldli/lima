/* Lima has no bookmarks. Pages you keep are Shelf tiles, pinned tabs, folders,
 * the Reading List and the Notebook. This takes away what Firefox and Zen
 * offer for them in a window: the Bookmarks menu, the right-click items, the
 * star, the toolbar and its buttons, and the importer, whose commands do
 * nothing either.
 *
 * Firefox's bookmark database stays, unseen: the Notebook's folders and the
 * Reading List are kept in it (LimaNotesBookmarks, LimaReading), and pages
 * bookmarked before are left in it untouched.
 *
 * Firefox shows and hides its right-click items each time a menu opens (their
 * `hidden`), so these are collapsed instead, which macOS's own menus respect
 * and Firefox never sets. */

const COMMANDS = ["Browser:AddBookmarkAs", "Browser:BookmarkAllTabs", "Browser:SearchBookmarks", "Browser:ShowAllBookmarks",
  "cmd_file_importFromAnotherBrowser", "cmd_help_importFromAnotherBrowser"];

/** Firefox's and Zen's bookmark items, by id. */
export const BOOKMARK_ITEMS = Object.freeze([
  // The menu bar
  "bookmarksMenu", "menu_bookmarksSidebar", "menu_importFromAnotherBrowser", "help_importFromAnotherBrowser",
  // Right-click menus
  "context-bookmarkpage", "context-bookmarklink", "context-bookmarkframe", "context_bookmarkTab", "context_bookmarkSelectedTabs",
  "toolbar-context-bookmarkSelectedTab", "toolbar-context-bookmarkSelectedTabs", "sidebar-history-context-bookmark-page",
  "sidebar-synced-tabs-context-bookmark-tab", "syncedTabsBookmarkSelected", "sidebar-switcher-bookmarks",
  "placesContext_createBookmark", "placesContext_showAllBookmarks", "placesContext_new:bookmark", "toggle_PersonalToolbar",
  // The toolbar, the star and Firefox's panels
  "PersonalToolbar", "personal-bookmarks", "wrapper-personal-bookmarks", "bookmarks-menu-button", "wrapper-bookmarks-menu-button",
  "star-button-box", "zen-site-data-header-bookmark", "appMenu-bookmarks-button", "appMenu-library-bookmarks-button",
]);

function clear(doc) {
  for (const id of BOOKMARK_ITEMS) {
    const node = doc.getElementById(id);
    if (node && node.getAttribute("collapsed") !== "true") node.setAttribute("collapsed", "true");
  }
}

export const LimaNoBookmarks = {
  install(win) {
    const doc = win.document;
    for (const id of COMMANDS) doc.getElementById(id)?.setAttribute("disabled", "true");
    clear(doc);
    // Some are made as their menu opens (View → Toolbars, Customize).
    win.addEventListener("popupshowing", () => clear(doc));
    win.gNavToolbox?.addEventListener("customizationready", () => clear(doc));
  },
};
