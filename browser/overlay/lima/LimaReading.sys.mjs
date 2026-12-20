/* Reading: the Reading List (a bookmarks folder, so it syncs with the rest
 * of your bookmarks and shows in History and Search), Continue Reading for
 * long pages, and ⌘K's page tools: Go to Heading, Copy Links in Selection,
 * Read Aloud, Reader View and Look Up.
 *
 * Where you got to is kept in the profile (lima-reading.json), only for
 * regular windows, and goes when you clear history.
 *
 * Save for offline: Read Later also keeps a readable copy of the page (its
 * article and pictures) in the profile (lima-offline/), so the list works
 * without a connection. Opening a saved page while offline shows the copy;
 * Mark as Read, Undo or clearing history deletes it. */

import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { inProgress, isLong, linksMarkdown, outline, percent, progressKey, rememberProgress, resumable } from "resource://lima/ui/reading.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  LimaContainerRules: "resource://lima/LimaContainerRules.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaReadIndex: "resource://lima/LimaReadIndex.sys.mjs",
  featuresFor: "resource://lima/LimaRecall.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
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
  Services.obs.addObserver(() => {
    store = {};
    IOUtils.remove(storePath()).catch(() => {});
    IOUtils.remove(offlineDir(), { recursive: true }).catch(() => {});
  }, "browser:purge-session-history");
}

export async function forget(url) {
  await load();
  const key = progressKey(url);
  if (key && store[key]) { delete store[key]; save(); }
}

// MARK: Saved for offline

const offlineDir = () => PathUtils.join(PathUtils.profileDir, "lima-offline");

/** A short stable file name for a page's address. */
export function offlineName(url) {
  const key = progressKey(url) ?? String(url);
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < key.length; i++) { a = Math.imul(a ^ key.charCodeAt(i), 16777619) >>> 0; b = Math.imul(b ^ key.charCodeAt(i), 2246822519) >>> 0; }
  return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}.json`;
}

/** The saved copy of `url`, or null. */
export async function offlineCopy(url) {
  try {
    const copy = await IOUtils.readJSON(PathUtils.join(offlineDir(), offlineName(url)));
    return copy && progressKey(copy.url) === progressKey(url) ? copy : null;
  } catch { return null; }
}

export async function hasOfflineCopy(url) {
  return IOUtils.exists(PathUtils.join(offlineDir(), offlineName(url))).catch(() => false);
}

/** The page's LimaPage actor, or null while the tab still shows a blank
 * document (getActor throws there). */
function pageActorOf(browser) {
  try { return browser?.browsingContext?.currentWindowGlobal?.getActor("LimaPage") ?? null; } catch { return null; }
}

async function saveOffline(browser, url) {
  const copy = await pageActorOf(browser)?.sendQuery("reading:offline", { url }).catch(() => null);
  if (!copy?.html) return false;
  await IOUtils.makeDirectory(offlineDir(), { permissions: 0o700 });
  const path = PathUtils.join(offlineDir(), offlineName(url));
  await IOUtils.writeJSON(path, { ...copy, savedAt: Date.now() }, { tmpPath: `${path}.tmp` });
  observeClearing();
  return true;
}

export async function forgetOffline(url) {
  await IOUtils.remove(PathUtils.join(offlineDir(), offlineName(url))).catch(() => {});
}

/** Whether Lima can reach the network right now (false on a plane). */
export function online() {
  if (Services.io.offline) return false;
  try {
    const link = Cc["@mozilla.org/network/network-link-service;1"].getService(Ci.nsINetworkLinkService);
    return !link.linkStatusKnown || link.isLinkUp;
  } catch { return true; }
}

export const offlineURL = url => `about:lima?view=offline&url=${encodeURIComponent(url)}`;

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
  const position = await pageActorOf(browser)?.sendQuery("reading:position").catch(() => null);
  if (position?.y > 0) await LimaReading.progress(browser, position);
  // A readable copy for reading offline, before the tab closes.
  const kept = await saveOffline(browser, url).catch(() => false);
  const parentGuid = await folderGuid({ create: true });
  const already = (await readingList()).find(item => item.url === url);
  const bookmark = already ?? await lazy.PlacesUtils.bookmarks.insert({ parentGuid, url, title: tab.label || url, index: 0 });
  // Saved from a container: it opens in that container again.
  const container = Number(tab.getAttribute("usercontextid")) || 0;
  if (container || already) await lazy.LimaContainerRules.rememberReadLater(url, container).catch(() => {});
  const closing = !tab.pinned && !tab.hasAttribute("zen-essential") && win.gBrowser.visibleTabs.length > 1;
  if (closing) win.gBrowser.removeTab(tab, { animate: true });
  lazy.showSidebarNotice(win, { title: already ? "Already in your Reading List" : "Saved to Reading List",
    detail: kept ? `${tab.label} · saved for offline` : tab.label,
    actions: [["Undo", async () => {
      if (!already) { await lazy.PlacesUtils.bookmarks.remove(bookmark.guid).catch(() => {}); if (kept) await forgetOffline(url); }
      if (closing) win.undoCloseTab?.();
    }], ["Open List", () => openList(win)]] });
  return bookmark;
}

export async function markRead(guid) {
  const bookmark = await lazy.PlacesUtils.bookmarks.fetch(guid).catch(() => null);
  await lazy.PlacesUtils.bookmarks.remove(guid).catch(() => {});
  if (bookmark?.url) await forgetOffline(bookmark.url.href);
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
  const saved = await Promise.all(list.map(item => hasOfflineCopy(item.url)));
  return {
    list: list.map((item, index) => ({ ...item, fraction: fraction(item.url) ?? null, offline: saved[index] })),
    started: started.map(item => ({ url: item.url, title: item.title || item.url, fraction: item.fraction, at: item.at })),
  };
}

// MARK: From the page actor

/** Reader View's text of a tab, for Key Sentences: never a private window
 * or a page Remember what you read leaves out (LimaReadIndex's rules);
 * falls back to LimaReadIndex.textFor. */
export async function article(tab) {
  const browser = tab?.linkedBrowser;
  if (!browser || isPrivate(browser)) throw new Error("Lima never reads private windows.");
  const url = lazy.tabURL(tab);
  const allowed = lazy.featuresFor(browser, url);
  if (allowed.reason && allowed.reason !== "sensitive") throw new Error("Lima doesn't read this page (its container or site is left out).");
  const page = !tab.hasAttribute("pending") ? await pageActorOf(browser)?.sendQuery("reading:article").catch(() => null) : null;
  if (page?.text) return page;
  const kept = await lazy.LimaReadIndex.textFor(tab);
  return kept ? { url: kept.url, title: kept.title, text: kept.text, source: kept.source } : { url, title: tab.label, text: "" };
}

/** A page's key sentences, picked on the Mac (KeySentences.swift). */
export async function keySentences(tab, count = null) {
  const page = await article(tab);
  if (!page.text) return { ...page, sentences: [] };
  const summary = await lazy.LimaBridge.request("summary.keySentences", { text: page.text, title: page.title ?? "", ...(count ? { count } : {}) });
  return { url: page.url, title: page.title, ...summary, sentences: summary.sentences.map(item => item.text) };
}

export const LimaReading = {
  article,
  keySentences,
  readLater,
  readingList,
  readingRows,
  markRead,
  openList,
  forget,
  offlineCopy,
  forgetOffline,
  online,
  offlineURL,

  /** Opens a Reading List page: the page itself, or its saved copy when
   * there's no connection. */
  async open(win, url) {
    if (!online() && await hasOfflineCopy(url)) { lazy.LimaTabs.openOrFocus(win, offlineURL(url)); return "offline"; }
    lazy.LimaTabs.openOrFocus(win, url);
    return "online";
  },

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

const pageActor = win => pageActorOf(win.gBrowser.selectedBrowser);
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
    { id: "key-sentences", title: "Key Sentences", description: "This page's most important sentences, picked on your Mac from Reader View. Nothing is generated",
      icon: "paragraph", group: "Tools", order: 8.5, contexts: ["page"],
      aliases: ["summary", "summarize", "summarise", "tldr", "key points", "gist", "main points"],
      available: ctx => webPage(ctx) && !ctx.isPrivate,
      run: async ctx => {
        const result = await keySentences(ctx.win.gBrowser.selectedTab);
        if (!result.sentences.length) return { notice: "This page has no sentences Lima can pick from." };
        const text = result.sentences.map(line => `- ${line}`).join("\n");
        const left = result.withheld ? ` · ${result.withheld} left out` : "";
        return { text, title: `${result.sentences.length} key sentences${left}`, copyText: text };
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
