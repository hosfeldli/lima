/* Reading: the Reading List (a bookmarks folder, so it syncs with the rest
 * of your bookmarks and shows in History and Search), Continue Reading for
 * long pages, and ⌘K's page tools: Go to Heading, Copy Links in Selection,
 * Read Aloud, Reader View and Look Up.
 *
 * Where you got to is kept in the profile (lima-reading.json), only for
 * regular windows, and goes when you clear history. */

import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { inProgress, isLong, linksMarkdown, outline, percent, progressKey, rememberProgress, resumable } from "resource://lima/ui/reading.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
});

const FOLDER_PREF = "lima.reading.folder";
const FOLDER_TITLE = "Reading List";
const storePath = () => PathUtils.join(PathUtils.profileDir, "lima-reading.json");

// MARK: Progress

let store = null;
let loading = null;
let saveTimer = null;

async function load() {
  if (store) return store;
  loading ??= IOUtils.readJSON(storePath()).catch(() => ({})).then(value => { store = value && typeof value === "object" ? value : {}; return store; });
  return loading;
}

function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    IOUtils.writeJSON(storePath(), store ?? {}, { tmpPath: `${storePath()}.tmp` }).catch(() => {});
  }, 2000);
}

const isPrivate = browser => {
  try { return lazy.PrivateBrowsingUtils.isBrowserPrivate(browser); } catch { return true; }
};

let observing = false;
function observeClearing() {
  if (observing) return;
  observing = true;
  // Clearing history clears where you got to as well.
  Services.obs.addObserver(() => { store = {}; IOUtils.remove(storePath()).catch(() => {}); }, "browser:purge-session-history");
}

export async function forget(url) {
  await load();
  const key = progressKey(url);
  if (key && store[key]) { delete store[key]; save(); }
}

// MARK: Reading List

async function folderGuid({ create = false } = {}) {
  const PlacesUtils = lazy.PlacesUtils;
  const saved = Services.prefs.getStringPref(FOLDER_PREF, "");
  if (saved && await PlacesUtils.bookmarks.fetch(saved).catch(() => null)) return saved;
  // A Reading List imported from Safari counts as this one.
  let found = null;
  for (const root of [PlacesUtils.bookmarks.toolbarGuid, PlacesUtils.bookmarks.menuGuid, PlacesUtils.bookmarks.unfiledGuid]) {
    const tree = await PlacesUtils.promiseBookmarksTree(root).catch(() => null);
    const walk = node => {
      if (found || !node) return;
      if (node.type === PlacesUtils.TYPE_X_MOZ_PLACE_CONTAINER && node.title === FOLDER_TITLE) { found = node.guid; return; }
      for (const child of node.children ?? []) walk(child);
    };
    walk(tree);
    if (found) break;
  }
  if (!found && create) {
    found = (await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, type: PlacesUtils.bookmarks.TYPE_FOLDER, title: FOLDER_TITLE })).guid;
  }
  if (found) Services.prefs.setStringPref(FOLDER_PREF, found);
  return found;
}

/** Items in the Reading List, newest first: { guid, url, title, added }. */
export async function readingList() {
  const guid = await folderGuid();
  if (!guid) return [];
  const tree = await lazy.PlacesUtils.promiseBookmarksTree(guid).catch(() => null);
  return (tree?.children ?? []).filter(node => node.uri && /^https?:/.test(node.uri))
    .map(node => ({ guid: node.guid, url: node.uri, title: node.title || node.uri, added: (node.dateAdded ?? 0) / 1000 }))
    .sort((a, b) => b.added - a.added);
}

/** Saves the tab's page to the Reading List and closes the tab, with Undo. */
export async function readLater(win, tab = win.gBrowser.selectedTab) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Private windows don't keep a Reading List.");
  const browser = tab.linkedBrowser;
  const url = browser?.currentURI?.spec ?? "";
  if (!/^https?:/.test(url)) throw new Error("Only web pages can go in the Reading List.");
  // Where you are in it comes along, for Continue Reading.
  const position = await browser.browsingContext?.currentWindowGlobal?.getActor("LimaPage")?.sendQuery("reading:position").catch(() => null);
  if (position?.y > 0) await LimaReading.progress(browser, position);
  const parentGuid = await folderGuid({ create: true });
  const already = (await readingList()).find(item => item.url === url);
  const bookmark = already ?? await lazy.PlacesUtils.bookmarks.insert({ parentGuid, url, title: tab.label || url, index: 0 });
  const closing = !tab.pinned && !tab.hasAttribute("zen-essential") && win.gBrowser.visibleTabs.length > 1;
  if (closing) win.gBrowser.removeTab(tab, { animate: true });
  lazy.showSidebarNotice(win, { title: already ? "Already in your Reading List" : "Saved to Reading List", detail: tab.label,
    actions: [["Undo", async () => {
      if (!already) await lazy.PlacesUtils.bookmarks.remove(bookmark.guid).catch(() => {});
      if (closing) win.undoCloseTab?.();
    }], ["Open List", () => openList(win)]] });
  return bookmark;
}

export async function markRead(guid) {
  await lazy.PlacesUtils.bookmarks.remove(guid).catch(() => {});
}

function openList(win) {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  LimaSearchPanel.open(win, "", { target: "reading" });
}

/** Rows for Search's @reading: the Reading List, then pages you're partway
 * through. */
export async function readingRows(text) {
  const words = String(text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const matches = item => words.every(word => `${item.title} ${item.url}`.toLowerCase().includes(word));
  await load();
  const list = (await readingList()).filter(matches);
  const progress = inProgress(store);
  const listed = new Set(list.map(item => progressKey(item.url)));
  const started = progress.filter(item => !listed.has(item.url)).filter(matches).slice(0, 20);
  const fraction = url => store[progressKey(url)]?.fraction;
  return {
    list: list.map(item => ({ ...item, fraction: fraction(item.url) ?? null })),
    started: started.map(item => ({ url: item.url, title: item.title || item.url, fraction: item.fraction, at: item.at })),
  };
}

// MARK: From the page actor

export const LimaReading = {
  readLater,
  readingList,
  readingRows,
  markRead,
  openList,
  forget,

  /** pagehide: remember where you got to (never in private windows). */
  async progress(browser, data) {
    if (isPrivate(browser) || !data?.url) return;
    observeClearing();
    await load();
    store = rememberProgress(store, data);
    save();
  },

  /** A long page opened fresh: offer to continue where you left off. */
  async shown(browser, data, actor) {
    if (isPrivate(browser) || !data?.url) return;
    await load();
    const entry = store[progressKey(data.url)];
    if (!resumable(entry)) return;
    const win = browser.ownerDocument.defaultView;
    if (win.gBrowser?.selectedBrowser !== browser) return;
    lazy.showSidebarNotice(win, { title: `You read ${percent(entry.fraction)} of this`, detail: entry.title,
      actions: [["Continue Reading", () => actor.sendQuery("reading:scroll", { fraction: entry.fraction }).catch(() => {})]] });
  },

  /** For tests: the stored progress. */
  async snapshot() { await load(); return { ...store }; },
  isLong,
};

// MARK: Commands

const pageActor = win => win.gBrowser.selectedBrowser?.browsingContext?.currentWindowGlobal?.getActor("LimaPage");
const webPage = ctx => /^https?:/.test(ctx?.win?.gBrowser?.selectedBrowser?.currentURI?.spec ?? "");

export function readingCommands() {
  return [
    { id: "read-later", title: "Read Later", description: "Save this page to your Reading List and close the tab", icon: "bookmark", group: "Tabs", order: 4.8,
      contexts: ["page"], aliases: ["reading list", "save for later", "add to reading list", "read it later"],
      available: ctx => webPage(ctx) && !ctx.isPrivate,
      run: async ctx => { await readLater(ctx.win); } },
    { id: "reading-list", title: "Open Reading List", description: "Pages you saved to read later, and pages you're partway through", icon: "bookmark",
      group: "Tabs", order: 4.9, aliases: ["reading list", "read later", "saved articles", "reading history", "continue reading"],
      available: ctx => !ctx?.isPrivate,
      run: ctx => { ctx.openSearch("reading", ""); return { keepOpen: true }; } },
    { id: "page-outline", title: "Go to Heading…", description: "Jump to a section of this page by its heading", icon: "list", group: "Window", order: 5,
      contexts: ["page"], aliases: ["outline", "table of contents", "page outline", "sections", "headings", "jump to section"],
      available: webPage,
      form: async ctx => {
        const headings = outline(await pageActor(ctx.win)?.sendQuery("reading:outline").catch(() => []) ?? []);
        if (!headings.length) return { type: "object", properties: { none: { type: "string", title: "This page has no headings", readOnly: true } } };
        return { type: "object", required: ["heading"], properties: { heading: { title: "Heading",
          oneOf: headings.map(heading => ({ const: heading.index, title: `${"  ".repeat(heading.depth)}${heading.text}` })) } } };
      },
      run: async (ctx, values) => {
        if (!Number.isInteger(values.heading)) return { notice: "This page has no headings." };
        await pageActor(ctx.win)?.sendQuery("reading:heading", { index: values.heading });
        return undefined;
      } },
    { id: "selection-links", title: "Copy Links in Selection", description: "Every link inside the selected text, as a list", icon: "link", group: "Tools", order: 8,
      contexts: ["text"], aliases: ["collect links", "extract links", "links from selection", "open links"],
      available: webPage,
      run: async ctx => {
        const links = await pageActor(ctx.win)?.sendQuery("reading:links").catch(() => []) ?? [];
        const markdown = linksMarkdown(links);
        if (!markdown) return { notice: "There are no links in the selection." };
        const urls = [...new Set(links.map(link => link.href).filter(href => /^https?:/i.test(href)))];
        return { text: markdown, title: `${urls.length} link${urls.length === 1 ? "" : "s"}`, copyText: urls.join("\n"),
          actions: [[`Open ${urls.length === 1 ? "It" : `All ${urls.length}`}`, () => { for (const url of urls.slice(0, 50)) ctx.win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true }); }]] };
      } },
    { id: "read-aloud", title: "Read Aloud", description: "Your Mac reads the selection or the article to you", icon: "volume", group: "Tools", order: 9,
      contexts: ["page", "text"], aliases: ["speak", "text to speech", "narrate", "listen", "tts"],
      available: webPage,
      run: async ctx => {
        const result = await pageActor(ctx.win).sendQuery("reading:speak");
        return { notice: `Reading aloud · about ${Math.max(1, Math.round(result.words / 160))} min`, undo: () => pageActor(ctx.win)?.sendQuery("reading:stop") };
      } },
    { id: "stop-reading", title: "Stop Reading Aloud", description: "Stop the voice reading this page", icon: "mute", group: "Tools", order: 9.1,
      aliases: ["stop speaking", "be quiet", "stop narration"], available: webPage,
      run: async ctx => { await pageActor(ctx.win)?.sendQuery("reading:stop"); } },
    { id: "reader-view", title: "Reader View", description: "This article without clutter, with type size, width and spacing you choose", icon: "paragraph",
      group: "Window", order: 6, private: true, contexts: ["page"], aliases: ["reader mode", "reading mode", "simplify page", "typography"],
      available: ctx => webPage(ctx) || /^about:reader/.test(ctx?.win?.gBrowser?.selectedBrowser?.currentURI?.spec ?? ""),
      run: ctx => {
        const browser = ctx.win.gBrowser.selectedBrowser;
        const actor = browser.browsingContext?.currentWindowGlobal?.getActor("AboutReader");
        if (!browser.isArticle && !/^about:reader/.test(browser.currentURI.spec)) return { notice: "This page doesn't read as an article." };
        actor?.sendAsyncMessage("Reader:ToggleReaderMode", {});
        return undefined;
      } },
    { id: "look-up", title: "Look Up in Dictionary", description: "The selected word in the macOS Dictionary", icon: "search", group: "Tools", order: 10,
      contexts: ["text"], aliases: ["define", "dictionary", "definition", "thesaurus", "meaning"],
      available: ctx => !!String(ctx?.context?.text ?? "").trim() && String(ctx.context.text).trim().split(/\s+/).length <= 4,
      run: ctx => {
        const word = String(ctx.context.text).trim().slice(0, 100);
        Cc["@mozilla.org/uriloader/external-protocol-service;1"].getService(Ci.nsIExternalProtocolService)
          .loadURI(Services.io.newURI(`dict://${encodeURIComponent(word)}`), Services.scriptSecurityManager.getSystemPrincipal());
        return undefined;
      } },
  ];
}
