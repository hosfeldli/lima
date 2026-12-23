/* Lima's commands for Lima Search: the registry (ui/commands.sys.mjs)
 * plus every built-in action, tool and connected MCP tool.
 *
 * Other features register their own commands here:
 *
 *   const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
 *   LimaCommands.register({ id: "folder-rules", title: "Edit Folder Rules", description: "…", icon: "folder",
 *     group: "Tabs", aliases: ["rules"], run: ctx => { … } });
 *
 * `run(ctx, values)` receives { win, context, isPrivate, close(), openSearch(target, text) }
 * and the form's values; see ui/commands.sys.mjs for the result shapes. */

import {
  getCommand, listCommands, onCommandsChanged, registerCommand, registerCommands, remember, sentenceTitle, oneLine, shortcutLabel,
  unregisterCommand, unregisterPrefix,
} from "resource://lima/ui/commands.sys.mjs";
import { nativeTool, password } from "resource://lima/ui/search-tools.sys.mjs";
import { formatShortcuts, parseShortcuts } from "resource://lima/ui/search-ranking.sys.mjs";
import { formatterCommands } from "resource://lima/LimaFormatter.sys.mjs";
import { readingCommands } from "resource://lima/LimaReading.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaCensor: "resource://lima/LimaCensor.sys.mjs",
  LimaCreate: "resource://lima/LimaSidebar.sys.mjs",
  LimaFolderMenu: "resource://lima/LimaFolderMenu.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  act: "resource://lima/LimaFolderMenu.sys.mjs",
  childFolders: "resource://lima/LimaFolderMenu.sys.mjs",
  openFolderRules: "resource://lima/LimaFolderRules.sys.mjs",
  saveTabsToNotebook: "resource://lima/LimaSidebar.sys.mjs",
  undoCleanup: "resource://lima/LimaSidebar.sys.mjs",
  LimaMini: "resource://lima/LimaMini.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaWebNotes: "resource://lima/LimaWebNotes.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaPastePlain: "resource://lima/LimaPastePlain.sys.mjs",
  LimaSyncMap: "resource://lima/LimaSyncMap.sys.mjs",
  LimaCookbook: "resource://lima/LimaCookbook.sys.mjs",
  LimaRecipes: "resource://lima/LimaRecipes.sys.mjs",
  LimaSnooze: "resource://lima/LimaSnooze.sys.mjs",
  LimaFocus: "resource://lima/LimaFocus.sys.mjs",
  LimaAdBlock: "resource://lima/LimaAdBlock.sys.mjs",
  LimaSiteHealth: "resource://lima/LimaSiteHealth.sys.mjs",
  LimaSiteSettings: "resource://lima/LimaSiteSettings.sys.mjs",
  LimaSplitScroll: "resource://lima/LimaSplitScroll.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaCleanupPanel: "resource://lima/LimaCleanupPanel.sys.mjs",
  LimaLiveTabs: "resource://lima/LimaLiveTabs.sys.mjs",
  LimaTour: "resource://lima/LimaTour.sys.mjs",
  LimaWelcome: "resource://lima/LimaWelcome.sys.mjs",
  LimaTranslate: "resource://lima/LimaTranslate.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  scanScreenText: "resource://lima/LimaSearchPanel.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const PINNED = "lima.commands.pinned";
const RECENT = "lima.commands.recent";
const readList = pref => { try { const value = JSON.parse(Services.prefs.getStringPref(pref, "[]")); return Array.isArray(value) ? value.filter(item => typeof item === "string") : []; } catch { return []; } };
const writeList = (pref, list) => Services.prefs.setStringPref(pref, JSON.stringify(list.slice(0, 40)));
const open = url => ctx => { lazy.LimaTabs.openOrFocus(ctx.win, url); };
/** Runs one of the window's own commands (Zen's or Firefox's), as its menu item would. */
const windowCommand = id => ctx => { ctx.win.document.getElementById(id)?.doCommand(); };
const selectedTab = ctx => ctx?.win?.gBrowser?.selectedTab ?? null;
const realTab = tab => !!tab && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab");
const system = () => Services.scriptSecurityManager.getSystemPrincipal();
const markdownURL = url => `<${String(url).replace(/[<>\s]/g, encodeURIComponent)}>`;

// MARK: Shared helpers

/** Runs one native capability and turns its answer into a Lima Search result. */
async function capability(ctx, id, input = "") {
  const executionId = Services.uuid.generateUUID().toString().slice(1, -1);
  const result = await lazy.LimaBridge.request("capabilities.run", { id, input: String(input ?? ""), executionId });
  switch (result?.type) {
    case "open": lazy.LimaTabs.openOrFocus(ctx.win, result.url); return undefined;
    case "notice": return { notice: result.message };
    case "text": return { text: result.text };
    case "markdown": return { text: result.markdown };
    case "list": return { table: { columns: ["Name", "Value"], rows: (result.items ?? []).map(item => [item.title, item.subtitle || item.value]) } };
    case "image": return { image: `data:image/png;base64,${result.png}`, title: "Captured image" };
    default:
      lazy.LimaTabs.openOrFocus(ctx.win, `about:lima?run=${encodeURIComponent(id)}&execution=${encodeURIComponent(executionId)}`);
      return undefined;
  }
}

function pageOf(win) {
  const browser = win.gBrowser.selectedBrowser;
  return { url: browser?.currentURI?.spec ?? "", title: browser?.contentTitle || win.gBrowser.selectedTab.label || "" };
}

/** A note in the Notebook, with a toast that opens it. Returns the note. */
export async function saveToNotebook(win, title, markdown) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Private windows don't save to the Notebook.");
  const note = await lazy.LimaNotesBookmarks.createNote({ title: String(title || "Saved").slice(0, 120), kind: "classic", markdown });
  lazy.showSidebarNotice(win, { title: "Saved to Notebook", detail: note.title,
    actions: [["Open Note", () => lazy.LimaTabs.openOrFocus(win, `about:lima?note=${encodeURIComponent(note.id)}`)]] });
  return note;
}

const openCapture = (win, record) => lazy.LimaTabs.openOrFocus(win, `about:lima?view=capture&capture=${encodeURIComponent(record.id)}`);

/** A screen capture (macOS's own picker), opened to mark up, copy or save.
 * Lima Search closes first so it isn't in the picture. Captures stay in
 * memory until you save one. */
async function screenshot(ctx, mode, display = 1) {
  ctx.close();
  try {
    openCapture(ctx.win, await lazy.LimaBridge.request("capture.take", { mode, display }));
  } catch (error) {
    if (/cancelled/i.test(String(error?.message ?? error)) && !/Screen Recording/.test(String(error?.message))) return undefined;
    lazy.showSidebarNotice(ctx.win, { title: "Couldn't take the screenshot", detail: String(error?.message ?? error), tone: "bad" });
  }
  return undefined;
}

/** The whole page, top to bottom (Gecko draws it; no scrolling or stitching). */
async function capturePage(ctx) {
  const { win } = ctx;
  const browser = win.gBrowser.selectedBrowser;
  const global = browser.browsingContext?.currentWindowGlobal;
  if (!global) return { notice: "This page can't be captured." };
  let size = null;
  try { size = await global.getActor("LimaPage").sendQuery("page:size"); } catch {}
  const scale = Math.min(win.devicePixelRatio || 1, 2);
  const width = Math.min(size?.width || browser.clientWidth, 4096);
  // Very long pages stop at about 16,000 pixels.
  const height = Math.min(size?.height || browser.clientHeight, Math.floor(16384 / scale));
  const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, height), scale, "white", { resetScrollPosition: true });
  const canvas = win.document.createElementNS(HTML, "canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const record = await lazy.LimaBridge.request("capture.put", { png: canvas.toDataURL("image/png").split(",")[1] });
  ctx.close();
  openCapture(win, record);
  return undefined;
}

function filePicker(win, title, { images = false } = {}) {
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  picker.init(win.browsingContext, title, Ci.nsIFilePicker.modeOpen);
  if (images) picker.appendFilters(Ci.nsIFilePicker.filterImages);
  return new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null)));
}

const WORDS = ("acorn amber anchor apple arch atlas autumn badge bamboo banner basil beacon berry birch bison blossom bluff bramble breeze brick " +
  "bridge brook cabin cactus canal candle canyon cargo cedar chalk charm cherry cider citrus clover cobalt comet coral cotton crane crater " +
  "creek crystal cymbal dahlia delta denim desert dune echo ember falcon fennel fern fiddle fig fjord flint forest fossil fox garnet ginger " +
  "glacier granite grove gull harbor hazel heron hollow honey horizon iris island ivory jade jasmine juniper kelp kernel kettle kiwi lagoon " +
  "lantern larch lava ledger lemon lilac linen lotus lunar maple marble meadow melon mesa meteor mint mist moss nectar nickel nutmeg oak " +
  "oasis ocean olive onyx orbit orchid otter oyster paddle palm panda paper pebble pepper pine planet plum pollen poppy prairie quartz quill " +
  "raven reef ridge river robin saffron sage salmon sandal satin sequoia shadow shell sierra silk slate sparrow spruce stone summit sunset " +
  "swallow tango thistle thunder tide timber topaz tulip tundra velvet violet walnut willow winter wren yarrow zephyr").split(" ");

function generatePassword(win, { length = 20, symbols = true, passphrase = false } = {}) {
  const random = n => { const bytes = new Uint8Array(n); win.crypto.getRandomValues(bytes); return bytes; };
  if (passphrase) {
    const count = Math.max(4, Math.min(12, Math.round(length / 4) || 6));
    const words = [];
    while (words.length < count) {
      const [a, b] = random(2);
      const index = (a << 8 | b) % 65536;
      if (index < 65536 - (65536 % WORDS.length)) words.push(WORDS[index % WORDS.length]);
    }
    const [digit] = random(1);
    return `${words.join("-")}-${digit % 10}`;
  }
  const value = password(length, random);
  if (symbols) return value;
  // Letters and digits only, still without bias (rejection sampling).
  const plain = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const limit = 256 - (256 % plain.length);
  return value.replace(/[^A-Za-z0-9]/g, () => {
    for (;;) { const [byte] = random(1); if (byte < limit) return plain[byte % plain.length]; }
  });
}

// MARK: Built-in commands

const THEME = value => ctx => {
  if (ctx.isPrivate) return { notice: "Change the appearance from a regular window." };
  Services.prefs.setStringPref("lima.theme", value);
  return { notice: value === "system" ? "Matching macOS" : `${value === "dark" ? "Dark" : "Light"} appearance` };
};

/** The folder the tab you're on is in, or null. */
const currentFolder = win => { const group = win.gBrowser.selectedTab?.group; return group?.isZenFolder ? group : null; };
const cleanupModule = () => ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs").LimaTabCleanup;

/** Every folder you can file tabs into, nested ones as "Parent › Child". */
function folderChoices(win) {
  const out = [];
  const walk = (parent, path) => {
    for (const folder of lazy.childFolders(win, parent)) {
      const name = [...path, folder.label].join(" › ");
      out.push({ folder, name });
      walk(folder, [...path, folder.label]);
    }
  };
  try { walk(null, []); } catch {}
  return out;
}

/** Whether Lima is the default browser, asked of macOS at most once a minute
 * (Lima Search lists its commands on every keystroke). */
let defaultCheck = { at: 0, value: false };
function isDefaultBrowser() {
  if (Date.now() - defaultCheck.at > 60_000) {
    let value = false;
    try { value = lazy.LimaWelcome.isDefaultBrowser(); } catch {}
    defaultCheck = { at: Date.now(), value };
  }
  return defaultCheck.value;
}

const BUILTINS = [
  // Tabs
  { id: "new-tab", title: "New Tab", description: "Open a new tab", icon: "plus", shortcut: "⌘T", group: "Window", private: true, order: 1,
    aliases: ["open tab"], run: ctx => { ctx.win.BrowserCommands?.openTab?.() ?? ctx.win.openTrustedLinkIn("about:newtab", "tab"); } },
  { id: "new-window", title: "New Window", description: "Open a new browser window", icon: "web", shortcut: "⌘N", group: "Window", private: true, order: 2,
    aliases: ["open window", "another window"], run: ctx => { ctx.win.OpenBrowserWindow(); } },
  { id: "private", title: "New Private Window", description: "Browse without saving history", icon: "key", shortcut: "⇧⌘P", group: "Window", private: true, order: 3,
    aliases: ["incognito", "private browsing"], run: ctx => { ctx.win.OpenBrowserWindow({ private: true }); } },
  { id: "reopen", title: "Reopen Closed Tab", description: "Bring back the last tab you closed", icon: "undo", shortcut: "⇧⌘T", group: "Tabs", private: true,
    aliases: ["undo close tab", "restore tab", "bring back tab"], run: ctx => { ctx.win.SessionWindowUI ? ctx.win.SessionWindowUI.undoCloseTab(ctx.win) : ctx.win.undoCloseTab(); } },
  { id: "clear-all", title: "Clear All Tabs", description: "Close temporary tabs in this window; Undo brings them back", icon: "broom", group: "Tabs", private: true, order: 1,
    aliases: ["close temporary tabs", "clear temporary tabs", "close all tabs", "clear tabs"],
    run: ctx => {
      if (ctx.win.limaClearTemporaryTabs) ctx.win.limaClearTemporaryTabs();
      else ctx.win.document.getElementById("cmd_zenCloseUnpinnedTabs")?.doCommand();
    } },
  { id: "clear-all-windows", title: "Close Temporary Tabs in All Windows…", description: "Clear All in every regular window, after you confirm", icon: "broom",
    group: "Tabs", order: 2, aliases: ["clear every window", "clear all windows", "close temporary tabs everywhere"],
    confirm: () => {
      const windows = [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed && !lazy.PrivateBrowsingUtils.isWindowPrivate(win));
      return `Close temporary tabs in ${windows.length === 1 ? "this window" : `all ${windows.length} windows`}? Each window offers Undo.`;
    },
    run: async () => {
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        if (!win.closed && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) await win.limaClearTemporaryTabs?.(true);
      }
    } },
  { id: "undo-cleanup", title: "Undo Last Cleanup or Clear All", description: "Bring back what the last Cleanup or Clear All changed, even after a restart",
    icon: "undo", group: "Tabs", order: 2.5, aliases: ["restore last clear all", "restore cleared tabs", "undo clear all", "bring back cleared tabs"],
    available: ctx => !ctx?.isPrivate,
    run: ctx => ctx.win.limaUndoLastCleanup ? void ctx.win.limaUndoLastCleanup() : { notice: "Open a Lima window first." } },
  { id: "cleanup", title: "Clean Up Tabs", description: "Close duplicates and group related temporary tabs", icon: "broom", group: "Tabs", order: 3,
    aliases: ["tidy", "tidy tabs", "organize tabs", "declutter", "duplicate tabs", "too many tabs", "broom"],
    run: ctx => {
      // The sidebar owns Cleanup; its broom runs it with a toast and Undo.
      if (typeof ctx.win.limaCleanUpTabs === "function") return void ctx.win.limaCleanUpTabs();
      const broom = ctx.win.document.querySelector(".lima-tabs-bar-clean");
      if (broom) return void broom.click();
      lazy.LimaTabs.openOrFocus(ctx.win, "about:lima?view=cleanup");
    } },
  { id: "paste-tab", title: "Paste and Go in New Tab", description: "Open the link you copied, or search for the text", icon: "link", group: "Tabs", private: true, order: 4,
    aliases: ["paste", "paste and go", "paste link", "open copied link", "paste to tab", "search clipboard"],
    run: ctx => ctx.win.limaPasteToTab ? ctx.win.limaPasteToTab().then(done => done ? undefined : { notice: "Copy a link or some text first." })
      : { notice: "Open a Lima window first." } },
  { id: "review-cleanup", title: "Review Cleanup", description: "See every Cleanup change before it happens", icon: "check", group: "Tabs", order: 4,
    aliases: ["preview cleanup", "archive old tabs", "unload tabs"], run: open("about:lima?view=cleanup") },
  { id: "refresh-live-folders", title: "Refresh Live Folders", description: "Check every live folder (feeds, pull requests, issues) for new items now",
    icon: "redo", group: "Tabs", order: 4.3, aliases: ["live folders", "live tabs", "rss", "feeds", "check for new items", "update feeds"],
    available: ctx => !ctx?.isPrivate && lazy.LimaLiveTabs.liveFolders().length > 0,
    run: async () => {
      const count = await lazy.LimaLiveTabs.refreshAll();
      return { notice: count ? `Checked ${count} live folder${count === 1 ? "" : "s"}` : "No live folders yet" };
    } },
  { id: "group-temporary", title: "Group Temporary Tabs", description: "Gather related temporary tabs into named groups, closing nothing", icon: "gather",
    group: "Tabs", order: 4.1, aliases: ["group tabs", "group by topic", "sort tabs"], available: ctx => !ctx?.isPrivate,
    run: ctx => ctx.win.limaGroupTemporaryTabs ? void ctx.win.limaGroupTemporaryTabs() : { notice: "Open a Lima window first." } },
  { id: "archive-inactive", title: "Archive Inactive Tabs", description: "Close temporary tabs you haven't used in two weeks; they stay in Browsing Rewind",
    icon: "archive", group: "Tabs", order: 4.2, aliases: ["archive tabs", "old tabs", "stale tabs"], available: ctx => !ctx?.isPrivate,
    run: ctx => ctx.win.limaArchiveInactiveTabs ? void ctx.win.limaArchiveInactiveTabs() : { notice: "Open a Lima window first." } },
  { id: "cleanup-settings", title: "Cleanup Settings", description: "How Cleanup groups tabs and what Clear All keeps", icon: "sliders",
    group: "Settings", order: 4.3, aliases: ["broom settings", "clear all settings"], run: open("about:lima?view=integrations&section=organization") },
  { id: "find-in-sidebar", title: "Find in Sidebar", description: "Filter tabs and folders as you type; Return switches, ⌘A selects every match", icon: "search",
    group: "Tabs", private: true, order: 4.4, aliases: ["filter tabs", "search tabs", "find tab"],
    run: ctx => ctx.win.limaSidebarFind?.start ? void ctx.win.limaSidebarFind.start("") : { notice: "Open a Lima window first." } },
  { id: "group-selection", title: "Group Selected Tabs", description: "Put the selected tabs in a new group", icon: "folder", shortcut: "", group: "Tabs", private: true, order: 5,
    contexts: ["tabs"], aliases: ["group tabs", "new tab group"],
    run: ctx => ctx.win.limaGroupSelection?.() ? undefined : { notice: "Select at least two ungrouped tabs first." } },
  { id: "new-folder", title: "New Folder", description: "A folder in the sidebar that keeps its tabs", icon: "folder", group: "Tabs", order: 6,
    aliases: ["create folder", "add folder"], available: ctx => !!ctx?.win?.gZenFolders,
    run: ctx => { ctx.win.gZenFolders.createFolder([], { renameFolder: true }); } },
  { id: "new-container", title: "New Container", description: "A folder whose tabs keep their own cookies and sign-ins, for a second account",
    icon: "container", group: "Tabs", order: 6.1, aliases: ["create container", "container tab", "second account", "other account", "sign in twice"],
    available: ctx => !!ctx?.win?.gZenFolders,
    run: ctx => { ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs").LimaContainers.create(ctx.win); } },
  // Zen's and Arc's Spaces: Lima has one sidebar, with folders and containers instead.
  { id: "spaces", title: "Spaces Are Folders and Containers", description: "Lima has one sidebar: a folder keeps pages together, a container also keeps its own sign-ins. Run to make a container",
    icon: "container", group: "Tabs", order: 6.12, aliases: ["space", "spaces", "workspace", "workspaces", "new space", "zen spaces", "arc spaces", "profiles"],
    leadsFor: ["space", "spaces", "workspace", "workspaces"], available: ctx => !!ctx?.win?.gZenFolders,
    run: ctx => { ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs").LimaContainers.create(ctx.win); } },
  { id: "clear-container-data", title: "Clear Container Data", description: "Sign out of everything in this tab's container: its cookies, site data and cache",
    icon: "container", group: "Tabs", order: 6.2, aliases: ["sign out container", "container cookies", "reset container"],
    available: ctx => Number(ctx?.win?.gBrowser?.selectedTab?.getAttribute("usercontextid")) > 0,
    run: ctx => {
      const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
      const id = Number(ctx.win.gBrowser.selectedTab.getAttribute("usercontextid")) || 0;
      const folder = LimaContainers.folderFor(ctx.win, id);
      if (!folder) return { notice: "This tab isn't in one of your containers." };
      LimaContainers.confirmClear(ctx.win, folder);
    } },
  { id: "folder-selection", title: "Move Selected Tabs to New Folder", description: "Keep the selected tabs together in a folder", icon: "folder",
    group: "Tabs", order: 7, contexts: ["tabs"], aliases: ["folder tabs", "keep tabs", "save tabs in folder"],
    available: ctx => !!ctx?.win?.gZenFolders,
    run: ctx => {
      const tabs = ctx.win.gBrowser.selectedTabs.filter(tab => !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab"));
      if (!tabs.length) return { notice: "Select the tabs to keep first." };
      ctx.win.gZenFolders.createFolder(tabs, { renameFolder: true });
    } },
  // Zen's own tab and page commands (its command palette offers the same,
  // ZenUBGlobalActions), under the names Safari and Chrome use.
  { id: "pin-tab", title: "Pin Tab", description: "Keep this tab at the top of the sidebar; Clear All leaves it", icon: "pin", group: "Tabs",
    order: 6.1, private: true, aliases: ["pin", "pin this tab", "keep tab"], leadsFor: ["pin"],
    available: ctx => { const tab = selectedTab(ctx); return !ctx || (realTab(tab) && !tab.pinned); },
    run: windowCommand("cmd_zenTogglePinTab") },
  { id: "unpin-tab", title: "Unpin Tab", description: "Make this pinned tab an ordinary temporary tab again", icon: "pin", group: "Tabs",
    order: 6.1, private: true, aliases: ["unpin", "pin"], leadsFor: ["unpin", "pin"],
    available: ctx => { const tab = selectedTab(ctx); return !!ctx && realTab(tab) && tab.pinned && !tab.hasAttribute("zen-essential"); },
    run: windowCommand("cmd_zenTogglePinTab") },
  { id: "add-to-shelf", title: "Add to Shelf", description: "Keep this site as a tile at the top of the sidebar (Zen calls it Essentials)", icon: "star",
    group: "Tabs", order: 6.15, private: true, aliases: ["essentials", "add to essentials", "shelf", "tile"], leadsFor: ["essentials", "shelf"],
    available: ctx => {
      const tab = selectedTab(ctx);
      if (!ctx) return true;
      try { return realTab(tab) && !tab.hasAttribute("zen-essential") && ctx.win.gZenPinnedTabManager?.canEssentialBeAdded(tab) !== false; } catch { return false; }
    },
    run: ctx => { ctx.win.gZenPinnedTabManager?.addToEssentials(ctx.win.gBrowser.selectedTab); } },
  { id: "remove-from-shelf", title: "Remove from Shelf", description: "Take this tile off the Shelf; the tab stays open", icon: "star",
    group: "Tabs", order: 6.15, private: true, aliases: ["remove from essentials", "essentials", "shelf"], leadsFor: ["essentials", "shelf"],
    available: ctx => !!ctx && !!selectedTab(ctx)?.hasAttribute("zen-essential"),
    run: ctx => { ctx.win.gZenPinnedTabManager?.removeEssentials(ctx.win.gBrowser.selectedTab); } },
  { id: "split-view", title: "Split View", description: "This tab beside another one; with tabs selected, those side by side", icon: "split",
    group: "Window", private: true, aliases: ["split", "split screen", "side by side", "split tabs", "two tabs"], leadsFor: ["split"],
    available: ctx => !ctx || (!!ctx.win?.gZenViewSplitter && !ctx.win.gZenViewSplitter.splitViewActive && realTab(selectedTab(ctx))),
    run: ctx => {
      const tabs = ctx.win.gBrowser.selectedTabs.filter(realTab);
      if (tabs.length > 1) ctx.win.gZenViewSplitter.splitTabs(tabs);
      else ctx.win.document.getElementById("cmd_zenNewEmptySplit")?.doCommand();
    } },
  { id: "unsplit-view", title: "Close Split View", description: "Back to one tab at a time; every tab stays open", icon: "split",
    group: "Window", private: true, aliases: ["unsplit", "split view", "split", "end split view"], leadsFor: ["unsplit", "split"],
    available: ctx => !!ctx?.win?.gZenViewSplitter?.splitViewActive, run: windowCommand("cmd_zenSplitViewUnsplit") },
  { id: "print", title: "Print…", description: "Print this page or save it as a PDF", icon: "print", shortcut: "⌘P", group: "Window", private: true,
    aliases: ["print page", "print to pdf", "printer"], leadsFor: ["print"],
    available: ctx => !ctx || realTab(selectedTab(ctx)), run: windowCommand("cmd_print") },
  { id: "zoom-in", title: "Zoom In", description: "Make this site's pages bigger", icon: "plus", shortcut: "⌘+", group: "Window", private: true,
    aliases: ["bigger", "larger text", "enlarge", "make bigger"], run: windowCommand("cmd_fullZoomEnlarge") },
  { id: "zoom-out", title: "Zoom Out", description: "Make this site's pages smaller", icon: "minus", shortcut: "⌘−", group: "Window", private: true,
    aliases: ["smaller", "smaller text", "make smaller"], run: windowCommand("cmd_fullZoomReduce") },
  { id: "zoom-reset", title: "Actual Size", description: "This site's pages back to the default zoom", icon: "search", shortcut: "⌘0", group: "Window", private: true,
    aliases: ["reset zoom", "zoom reset", "100%", "normal size", "zoom 100"], run: windowCommand("cmd_fullZoomReset") },
  { id: "extensions", title: "Extensions and Themes", description: "Add, turn off or remove extensions and themes", icon: "puzzle", shortcut: "⇧⌘A",
    group: "Window", aliases: ["extensions", "add-ons", "addons", "themes", "plugins", "ad blocker extension"], leadsFor: ["extensions"],
    run: windowCommand("Tools:Addons") },
  // Firefox's Clear Recent History (the History menu's item). Lima's own
  // Delete Data… clears what Lima keeps; this one clears the browser's.
  { id: "clear-history", title: "Clear Recent History…", description: "Delete history, cookies and cached pages for a time range you choose", icon: "trash",
    shortcut: "⇧⌘⌫", group: "Settings", aliases: ["clear history", "clear browsing data", "delete history", "clear cookies", "clear cache", "erase history"], run: windowCommand("Tools:Sanitize") },
  { id: "keyboard-shortcuts", title: "Keyboard Shortcuts", description: "Lima's shortcuts, and the ones you can change", icon: "keyboard", group: "Settings",
    private: true, aliases: ["shortcuts", "hotkeys", "key bindings", "keys", "keyboard"],
    run: open("about:lima?view=integrations&section=shortcuts") },
  { id: "tab-history", title: "Tab History", description: "Every page this tab visited, with pictures; choose one to go back to it", icon: "history",
    group: "Tabs", order: 6.05, private: true, aliases: ["this tab's history", "back history", "pages in this tab", "go back to"],
    available: ctx => !ctx || realTab(selectedTab(ctx)),
    run: ctx => {
      ctx.close();
      ctx.win.setTimeout(() => ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs").LimaBrowsingRewind.openTabHistory(ctx.win)
        .catch(error => console.error("Lima tab history", error)), 0);
    } },
  { id: "rewind", title: "Browsing Rewind", description: "History, recently closed and recently cleared tabs in one timeline", icon: "history",
    group: "Tabs", order: 6, aliases: ["history", "recently closed", "recently cleared", "closed tabs", "restore tabs", "timeline"], leadsFor: ["history"],
    run: open("about:lima?view=rewind") },
  { id: "find", title: "Find in Page", description: "Search the text of this page", icon: "search", shortcut: "⌘F", group: "Window", private: true, contexts: ["page"],
    aliases: ["search page", "find text", "find on page"], run: ctx => { ctx.win.gLazyFindCommand?.("onFindCommand") ?? ctx.win.gBrowser.getFindBar().then(bar => bar.onFindCommand()); } },
  { id: "bookmark", title: "Bookmark This Page", description: "Add the current page to your bookmarks", icon: "bookmark", group: "Window", contexts: ["page"],
    aliases: ["add bookmark", "save bookmark", "favorite"], available: ctx => /^https?:/.test(ctx?.context?.url ?? "https:"), run: ctx => { ctx.win.PlacesCommandHook?.bookmarkPage(); } },
  { id: "import-bookmarks", title: "Import Bookmarks", description: "Bring bookmarks from Safari, Chrome, Arc, Firefox and others", icon: "bookmark",
    group: "Window", aliases: ["import", "import from chrome", "import from safari", "import from arc", "move from another browser"],
    run: open("about:lima?view=import") },
  { id: "downloads", title: "Show Downloads", description: "Files you downloaded", icon: "download", group: "Window", private: true,
    aliases: ["downloads", "downloaded files"], leadsFor: ["downloads"], run: open("about:downloads") },
  { id: "mini", title: "Open Mini Lima", description: "A small floating browser window", icon: "web", group: "Window",
    aliases: ["mini window", "quick view", "floating window"], run: () => { lazy.LimaMini.open(); } },
  { id: "glance-tab", title: "Open Glance as Tab", description: "Keep the page you're previewing as an ordinary tab", icon: "tab", shortcut: "⌘O",
    group: "Window", private: true, aliases: ["glance", "promote glance", "expand glance", "keep preview"],
    available: ctx => !!ctx?.win?.gBrowser?.selectedTab?.hasAttribute("zen-glance-tab"),
    run: ctx => { ctx.win.document.getElementById("cmd_zenExpand")?.doCommand(); } },
  { id: "glance-close", title: "Close Glance", description: "Go back to the page underneath", icon: "close", shortcut: "Esc",
    group: "Window", private: true, aliases: ["glance", "close preview"],
    available: ctx => !!ctx?.win?.gBrowser?.selectedTab?.hasAttribute("zen-glance-tab"),
    run: ctx => { ctx.win.document.getElementById("cmd_zenGlanceClose")?.doCommand(); } },
  { id: "scroll-together", title: "Scroll Split View Together", description: "The pages side by side scroll as one, or separately again",
    icon: "split", group: "Window", private: true, aliases: ["sync scroll", "synchronized scrolling", "scroll sync", "split view", "compare"],
    available: ctx => !!lazy.LimaSplitScroll.splitOf(ctx?.win?.gBrowser?.selectedTab),
    run: ctx => {
      const on = lazy.LimaSplitScroll.toggle(ctx.win.gBrowser.selectedTab);
      return { notice: on ? "Split view scrolls together" : "Split view scrolls separately" };
    } },
  { id: "site-shortcut", title: "Add Website Shortcut…", description: "A word you type in the address field to open a site, like gh for github.com",
    icon: "link", group: "Window", aliases: ["alias", "keyword", "website alias", "site shortcut", "quick address"],
    form: { type: "object", required: ["word", "address"], properties: {
      word: { type: "string", title: "Shortcut", examples: ["gh"] },
      address: { type: "string", title: "Website", examples: ["github.com"] },
    } },
    defaults: ctx => {
      const url = ctx?.context?.url ?? lazy.tabURL(ctx?.win?.gBrowser?.selectedTab) ?? "";
      let host = "";
      try { host = /^https?:/.test(url) ? new URL(url).host.replace(/^www\./, "") : ""; } catch {}
      return host ? { address: host, word: host.split(".")[0].slice(0, 24) } : {};
    },
    run: (_ctx, values) => {
      const { SHORTCUTS_PREF, shortAddress, withShortcut } = ChromeUtils.importESModule("resource://lima/ui/site-shortcuts.sys.mjs");
      const before = Services.prefs.getStringPref(SHORTCUTS_PREF, "{}");
      const next = withShortcut(before, values.word, values.address);
      Services.prefs.setStringPref(SHORTCUTS_PREF, JSON.stringify(next));
      const word = String(values.word).trim().toLowerCase();
      return { notice: `Type ${word} to open ${shortAddress(next[word])}`, undo: async () => Services.prefs.setStringPref(SHORTCUTS_PREF, before) };
    } },
  { id: "reset-site", title: "Reset Site Settings", description: "This site's permissions, zoom and page cleanup back to their defaults",
    icon: "undo", group: "Settings", contexts: ["page"], aliases: ["site permissions", "forget site settings", "reset permissions", "reset zoom"],
    available: ctx => /^https?:/.test(lazy.tabURL(ctx?.win?.gBrowser?.selectedTab) ?? ""),
    run: async ctx => { await lazy.LimaSiteSettings.resetWithToast(ctx.win, ctx.win.gBrowser.selectedTab); } },
  { id: "sync", title: "Sync…", description: "Set up sync between your Macs, and link which containers sync", icon: "cloud", group: "Settings", order: 4.4,
    aliases: ["sync", "sync map", "sync between macs", "other mac", "link spaces", "pair", "join sync", "sync code", "icloud"],
    run: ctx => { lazy.LimaSyncMap.open(ctx.win); } },
  { id: "make-default", title: "Make Lima the Default Browser", description: "Open links from other apps in Lima; macOS asks you first", icon: "web",
    group: "Settings", order: 4.2, aliases: ["default browser", "set as default", "make default"], available: () => !isDefaultBrowser(),
    run: async () => {
      const done = await lazy.LimaWelcome.makeDefaultBrowser().catch(() => false);
      defaultCheck = { at: 0, value: false };
      return done ? { notice: "Lima is your default browser" } : undefined;
    } },
  { id: "settings", title: "Open Settings", description: "All of Lima's settings", icon: "sliders", shortcut: "⌘,", group: "Settings", private: true,
    aliases: ["preferences", "options"], leadsFor: ["settings", "preferences"], run: open("about:lima?view=integrations") },
  // The one Lock (LimaAppLock, LimaCensor): blur and lock until your PIN,
  // Touch ID or your Mac's password. Censor Mode's words still find it.
  { id: "lock-lima", title: "Lock Lima", description: "Blur the screen and lock it until your PIN, Touch ID or Mac password", icon: "lock", shortcut: "⌃⌘H",
    group: "Window", private: true, aliases: ["lock", "pin", "lock browser", "censor mode", "censor", "hide text", "blur screen", "scramble text",
      "screen share", "privacy screen", "presentation mode", "app lock"],
    run: ctx => { lazy.LimaCensor.toggle({ win: ctx?.win }); } },
  // Help: the Welcome Tour, coach marks on the real controls (LimaTour).
  { id: "report-issue", title: "Report Issue", description: "Tell Lima's maker what went wrong. You see every line before you send it",
    icon: "send", group: "Window", order: 31, aliases: ["report a bug", "bug report", "report a problem", "send feedback", "feedback", "something went wrong"],
    leadsFor: ["report", "bug", "report a bug", "report issue"],
    run: ctx => { ctx.close?.(); lazy.LimaOps.openReportIssue(ctx.win); } },
  { id: "welcome-tour", title: "Show the Welcome Tour", description: "A short tour of Lima Search, the sidebar, the broom and the Notebook",
    icon: "help", group: "Window", order: 30, private: true, aliases: ["tutorial", "tour", "onboarding", "welcome", "help", "getting started", "how to use lima"],
    leadsFor: ["tutorial", "tour", "onboarding", "welcome", "help"],
    run: ctx => {
      ctx.close();
      ctx.win.setTimeout(() => { if (!lazy.LimaTour.start(ctx.win)) lazy.showSidebarNotice(ctx.win, { title: "Open the sidebar to take the tour" }); }, 0);
    } },
  // Every Lima action with Undo, the last 20 (LimaUndoHistory).
  { id: "undo-history", title: "Undo History", description: "The last 20 things Lima did, each with its own Undo", icon: "undo", group: "Tabs", order: 2.4,
    private: true, aliases: ["undo", "recent actions", "what did lima do", "undo list", "undo clear all", "undo cleanup"], leadsFor: ["undo"],
    run: ctx => { ctx.openSearch("undo", ""); return { keepOpen: true }; } },
  // Firefox's on-device translation (LimaTranslate).
  { id: "translate-page", title: "Translate This Page", description: "Into your language, on this Mac; nothing is sent to a translation service",
    icon: "globe", group: "Window", private: true, contexts: ["page"], aliases: ["translate", "translation", "in english", "language"],
    available: ctx => /^https?:/.test(ctx?.win?.gBrowser?.selectedBrowser?.currentURI?.spec ?? "") && !lazy.LimaTranslate.translated(ctx.win.gBrowser.selectedBrowser),
    run: ctx => lazy.LimaTranslate.translate(ctx.win) },
  { id: "translate-restore", title: "Show Original Page", description: "Undo the translation of this page", icon: "undo", group: "Window", private: true,
    contexts: ["page"], aliases: ["untranslate", "original language", "stop translating"],
    available: ctx => !!ctx?.win && lazy.LimaTranslate.translated(ctx.win.gBrowser.selectedBrowser),
    run: ctx => { lazy.LimaTranslate.restore(ctx.win); } },

  // Notes
  { id: "note", title: "New Note", description: "A blank page in your Notebook", icon: "note", shortcut: "⌥⌘N", group: "Notes", order: 1,
    aliases: ["write a note", "quick note", "create note"], run: ctx => lazy.LimaNotebook.quickNote(ctx.win).then(() => undefined) },
  { id: "today-note", title: "Open Today's Note", description: "Today's page in your Notebook, from your template", icon: "note", group: "Notes", order: 2,
    aliases: ["daily note", "today", "journal", "diary"], run: ctx => lazy.LimaNotebook.openToday(ctx.win).then(() => undefined) },
  { id: "canvas", title: "New Canvas", description: "A freeform board for notes, images and links", icon: "canvas", group: "Notes", order: 2,
    aliases: ["whiteboard", "diagram", "board"], run: ctx => capability(ctx, "canvas.new", "") },
  { id: "notebook", title: "Open Notebook", description: "All your notes", icon: "note", group: "Notes", order: 3, aliases: ["notes", "all notes"],
    run: open("about:lima?view=notes") },
  { id: "save-page", title: "Save Page to Notebook", description: "The selection, the article or the page's link, in a new note", icon: "note", shortcut: "⌥⌘S", group: "Notes", order: 4,
    contexts: ["page"], aliases: ["save to notebook", "clip page", "keep page"],
    available: ctx => !ctx || /^https?:/.test(ctx.context?.url ?? "https:"),
    run: async ctx => {
      if (!/^https?:/.test(pageOf(ctx.win).url)) return { notice: "Open a web page to save it." };
      await lazy.LimaNotebook.capturePage(ctx.win);
    } },
  { id: "append-page", title: "Append Page to Note…", description: "Add the selection or this page to a note you pick", icon: "note", group: "Notes", order: 4.5,
    contexts: ["page"], aliases: ["append to note", "add to note"],
    available: ctx => !ctx || /^https?:/.test(ctx.context?.url ?? "https:"),
    run: async ctx => {
      if (!/^https?:/.test(pageOf(ctx.win).url)) return { notice: "Open a web page to save it." };
      await lazy.LimaNotebook.capturePage(ctx.win, { append: true });
    } },
  { id: "remind-tab", title: "Remind Me About This Tab", description: "A reminder in the Reminders app, with a link back to this page (or the selected text)",
    icon: "bell", group: "Tabs", order: 20, contexts: ["text"], aliases: ["reminder", "remind me", "reminders", "follow up", "todo"], quick: true,
    form: { type: "object", properties: { when: { type: "string", format: "date-time", title: "When", description: "Leave empty for no due time" } } },
    run: async (ctx, values) => {
      const page = pageOf(ctx.win);
      const selected = String(ctx.context?.text ?? "").trim();
      const due = values.when ? Date.parse(values.when) : NaN;
      const added = await lazy.LimaBridge.request("reminders.add", { title: (selected || page.title || page.url).slice(0, 300),
        notes: selected ? `${page.title}\n${page.url}` : "", url: /^https?:/.test(page.url) ? page.url : undefined,
        due: Number.isFinite(due) ? due : undefined });
      return { notice: `Added to ${added.list}` };
    } },
  { id: "add-to-calendar", title: "Add Selection to Calendar", description: "An event at the date and time in the selected text, in your default calendar",
    icon: "calendar", group: "Tabs", order: 21, contexts: ["text"], aliases: ["calendar", "event", "schedule", "add event", "meeting"],
    available: ctx => !ctx || !!ctx.context?.text,
    run: async ctx => {
      const text = String(ctx.context?.text ?? "").trim();
      if (!text) return { notice: "Select text with a date or time first." };
      const page = pageOf(ctx.win);
      const added = await lazy.LimaBridge.request("calendar.addEvent", { text, url: /^https?:/.test(page.url) ? page.url : undefined });
      const when = new Date(added.startsAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      return { notice: `“${added.title}” added to ${added.calendar}, ${when}` };
    } },
  { id: "save-selection", title: "Save Selection to Notebook", description: "Quote the selected text, with its source, in a new note", icon: "paragraph",
    group: "Notes", order: 5, contexts: ["text"], aliases: ["save selection", "quote", "clip text"],
    available: ctx => !ctx || !!ctx.context?.text,
    run: async ctx => {
      const page = pageOf(ctx.win);
      const text = String(ctx.context?.text ?? "").slice(0, 40000);
      if (!text) return { notice: "Select some text on the page first." };
      await saveToNotebook(ctx.win, page.title || "Selection", [text.split("\n").map(line => `> ${line}`).join("\n"),
        /^https?:/.test(page.url) ? markdownURL(page.url) : ""].filter(Boolean).join("\n\n"));
    } },
  { id: "save-image", title: "Save Image to Notebook", description: "Keep the image under the pointer in a new note", icon: "image", group: "Notes", order: 6,
    contexts: ["image"], available: ctx => !ctx || /^https?:/.test(ctx.context?.image ?? ""),
    run: async ctx => {
      const page = pageOf(ctx.win);
      const image = await lazy.LimaBridge.request("notes.image.add", { source: ctx.context.image, alt: page.title });
      await saveToNotebook(ctx.win, page.title || "Saved image", [image.markdown, markdownURL(ctx.context.image),
        /^https?:/.test(page.url) ? markdownURL(page.url) : ""].filter(Boolean).join("\n\n"));
    } },
  { id: "highlight", title: "Highlight Selection", description: "Keep the selected text highlighted on this page, there when you come back", icon: "rule",
    group: "Notes", order: 5.5, contexts: ["text"], aliases: ["highlight", "mark", "annotate", "underline"],
    available: ctx => !ctx || !!ctx.context?.text,
    run: async ctx => { await lazy.LimaWebNotes.highlightSelection(ctx.win); } },
  { id: "save-highlights", title: "Save Highlights to Notebook", description: "This page's highlights and your notes on them, with links back", icon: "rule",
    group: "Notes", order: 5.6, contexts: ["page"], aliases: ["highlights", "annotations", "export highlights"],
    run: async ctx => { await lazy.LimaWebNotes.saveHighlights(ctx.win); } },
  { id: "save-screenshot", title: "Save Screenshot to Notebook", description: "What you see of this page, as a picture in a new note", icon: "camera",
    group: "Notes", order: 6.2, contexts: ["page"], aliases: ["screenshot to note", "capture page", "picture of page"],
    run: async ctx => { await lazy.LimaWebNotes.saveScreenshot(ctx.win); } },
  { id: "append-screenshot", title: "Append Screenshot to Note…", description: "What you see of this page, added to a note you pick", icon: "camera",
    group: "Notes", order: 6.3, contexts: ["page"], aliases: ["screenshot to note"],
    run: async ctx => { await lazy.LimaWebNotes.saveScreenshot(ctx.win, { append: true }); } },
  { id: "save-snapshot", title: "Save Page Snapshot to Notebook", description: "The whole page as a PDF that opens offline", icon: "download",
    group: "Notes", order: 6.4, contexts: ["page"], aliases: ["offline copy", "archive page", "snapshot", "save page offline"],
    run: async ctx => { await lazy.LimaWebNotes.saveSnapshot(ctx.win); } },
  { id: "note-from-template", title: "New Note from Template…", description: "Meeting, project, budget, comparison, planning and your own", icon: "note",
    group: "Notes", order: 1.5, aliases: ["template", "budget", "meeting notes", "comparison", "planning"],
    run: open("about:lima?view=notes&templates=1") },
  { id: "notes-graph", title: "Notebook Graph", description: "How your notes link to each other", icon: "note", group: "Notes", order: 3.5,
    aliases: ["graph", "links between notes", "connections", "map of notes"], run: open("about:lima?view=graph") },
  { id: "research", title: "New Research Board", description: "Sources and comparisons on one canvas", icon: "canvas", group: "Notes", order: 7,
    aliases: ["research", "compare options"],
    form: { type: "object", properties: { topic: { type: "string", title: "What you're researching" } } },
    run: (ctx, values) => capability(ctx, "research.new", values.topic ?? "") },
  { id: "recipe", title: "Save Recipe to Cookbook", description: "Ingredients, steps, timers and Cook along, in your Cookbook", icon: "recipe", group: "Cookbook", order: 1,
    contexts: ["page"], aliases: ["import recipe", "save recipe", "cooking", "recipe timer", "save to cookbook"],
    run: async ctx => { const result = await lazy.LimaRecipes.importFrom(ctx.win); return result?.error ? { notice: result.error } : undefined; } },
  { id: "cookbook", title: "Open Cookbook", description: "Your saved recipes, by chapter", icon: "cookbook", group: "Cookbook", order: 2,
    aliases: ["cookbook", "recipes", "my recipes", "cook"], run: ctx => { lazy.LimaCookbook.open(ctx.win); } },
  { id: "cookbook-search", title: "Search Cookbook", description: "Find a recipe by its name, an ingredient or your notes", icon: "search", group: "Cookbook", order: 3,
    aliases: ["find recipe", "recipe search", "recipes with"],
    form: { type: "object", required: ["query"], properties: { query: { type: "string", title: "Recipe or ingredient" } } },
    run: (ctx, values) => { lazy.LimaCookbook.open(ctx.win, { query: values.query ?? "" }); } },
  { id: "cookbook-cooking", title: "Back to Cooking", description: "The recipe you're cooking, in Cook along", icon: "clock", group: "Cookbook", order: 4,
    aliases: ["cook along", "cooking now", "current recipe", "kitchen timer"],
    run: async ctx => {
      const now = await lazy.LimaCookbook.cookingNow();
      if (!now) return { notice: "Nothing's cooking. Open a recipe and choose Cook along." };
      lazy.LimaCookbook.open(ctx.win, { recipeId: now.id, cookAlong: true });
      return undefined;
    } },
  { id: "cookbook-move-notes", title: "Move Recipes to Cookbook", description: "Recipe notes from the Notebook become Cookbook recipes, with Undo", icon: "recipe", group: "Cookbook", order: 5,
    aliases: ["migrate recipes", "recipes from notebook", "import recipe notes"],
    run: async ctx => {
      const { moved } = await lazy.LimaCookbook.migrate(ctx.win, { force: true });
      return moved ? undefined : { notice: "No recipe notes to move." };
    } },
  { id: "recipe-timer-sound", title: "Recipe Timer Sound", description: "Turn the chime for finished recipe timers on or off", icon: "volume", group: "Notes", order: 9,
    aliases: ["kitchen timer", "timer chime", "timer sound"],
    run: () => {
      const on = !Services.prefs.getBoolPref("lima.recipes.timerSound", true);
      Services.prefs.setBoolPref("lima.recipes.timerSound", on);
      return { notice: on ? "Recipe timers chime when they finish" : "Recipe timers finish quietly" };
    } },

  // Tools
  // The calculator answers in Search as you type; "=" shows your recent
  // calculations under the answer.
  { id: "calculator", title: "Calculator", description: "Sums, units, currencies, time zones, dates and colours, with recent answers",
    icon: "calc", group: "Tools", order: 1, aliases: ["calculate", "math", "convert units", "unit conversion", "recent calculations", "percent"],
    run: ctx => {
      const selected = String(ctx?.context?.text ?? "").trim();
      ctx.openSearch(null, `= ${/\d/.test(selected) && selected.length <= 200 && nativeTool(selected) ? selected : ""}`);
      return { keepOpen: true };
    } },
  { id: "password", title: "Generate Password", description: "One strong password, copied", icon: "key", group: "Tools", order: 3, quick: true,
    aliases: ["new password", "random password", "passphrase", "secret"],
    form: { type: "object", properties: {
      length: { type: "integer", title: "Length", minimum: 8, maximum: 128, default: 20 },
      symbols: { type: "boolean", title: "Include symbols", default: true },
      passphrase: { type: "boolean", title: "Use words (passphrase)", default: false },
    } },
    run: (ctx, values) => {
      const value = generatePassword(ctx.win, values);
      Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(value);
      return { text: value, title: "Copied to the clipboard", code: true, secret: true, notebook: false };
    } },
  { id: "uuid", title: "Generate UUID", description: "A random identifier", icon: "hash", group: "Tools", order: 4, aliases: ["guid", "random id"],
    run: () => ({ text: Services.uuid.generateUUID().toString().slice(1, -1), code: true, notebook: false }) },
  { id: "emoji", title: "Emoji & Symbols", description: "Find an emoji or symbol by name", icon: "smile", group: "Tools", order: 5,
    aliases: ["emoji", "emoticon", "symbols", "smiley"],
    run: ctx => { if (ctx.win.limaEmoji?.open) ctx.win.limaEmoji.open(); else ctx.win.document.getElementById("cmd_CharacterMenu")?.doCommand?.(); } },
  { id: "clipboard", title: "Clipboard History", description: "What you copied, kept on this Mac when you turn it on", icon: "copy", shortcut: "⌃⌘V",
    group: "Tools", order: 6, aliases: ["paste", "copied", "pasteboard"], run: ctx => { ctx.openSearch("clipboard", ""); return { keepOpen: true }; } },
  { id: "scan-text", title: "Scan Text on Screen", description: "Drag over any part of the screen to copy the text there", icon: "screen", shortcut: extractShortcut(),
    group: "Tools", order: 6.5, aliases: ["ocr", "extract text", "read text", "text from screen", "screen text", "copy text from image", "scanner"],
    run: ctx => { lazy.scanScreenText(ctx.win).catch(error => lazy.showSidebarNotice(ctx.win, { title: "Couldn't scan", detail: String(error?.message ?? error), tone: "bad" })); } },
  { id: "screenshot-area", title: "Take Screenshot of an Area", description: "Drag over part of the screen, then mark it up, copy or save it", icon: "screen",
    group: "Tools", order: 6.55, aliases: ["screenshot", "capture", "snip", "screen grab", "screen shot", "annotate", "redact"],
    run: ctx => screenshot(ctx, "region") },
  { id: "screenshot-window", title: "Take Screenshot of a Window", description: "Click a window to capture it", icon: "screen", group: "Tools", order: 6.56,
    aliases: ["screenshot window", "capture window"], run: ctx => screenshot(ctx, "window") },
  { id: "screenshot-screen", title: "Take Screenshot of the Screen", description: "The whole display; choose which one when you have several", icon: "screen",
    group: "Tools", order: 6.57, aliases: ["screenshot display", "capture screen", "full screen", "second monitor"], quick: true,
    form: { type: "object", properties: { display: { type: "integer", title: "Display", minimum: 1, maximum: 8, default: 1, description: "1 is the main display" } } },
    run: (ctx, values) => screenshot(ctx, "display", values.display ?? 1) },
  { id: "capture-page", title: "Capture Full Page", description: "The whole page you're on, top to bottom, ready to mark up", icon: "screen", group: "Tools", order: 6.58,
    aliases: ["full page screenshot", "scrolling screenshot", "capture page", "page screenshot"], run: ctx => capturePage(ctx) },
  { id: "pick-color", title: "Pick Colour from Screen", description: "Point at any pixel on any display to get its hex, RGB and HSL", icon: "pipette",
    group: "Tools", order: 6.6, aliases: ["color picker", "colour picker", "eyedropper", "eye dropper", "hex colour", "pick color"],
    run: ctx => capability(ctx, "color.pick") },
  { id: "paste-plain", title: "Paste as Plain Text", description: "Paste without formatting, Markdown or hidden characters", icon: "paragraph", shortcut: "⇧⌘V",
    group: "Tools", order: 6.7, private: true, aliases: ["paste plain", "paste without formatting", "paste and match style", "strip formatting"],
    run: ctx => { lazy.LimaPastePlain.paste(ctx.win).catch(() => {}); } },
  { id: "world-clock", title: "World Clock", description: "The time in another city", icon: "globe", group: "Tools", order: 7,
    aliases: ["time zones", "timezone", "what time is it"], quick: true,
    form: { type: "object", properties: { place: { type: "string", title: "City or time zone", examples: ["Tokyo"] } } },
    run: (ctx, values) => capability(ctx, "time.zones", values.place ?? "") },

  // Audio
  { id: "output", title: "Change Audio Output", description: "Choose where sound plays", icon: "audio", group: "Audio", order: 1,
    aliases: ["speakers", "headphones", "airpods", "sound output", "audio device"],
    form: async () => {
      const devices = await lazy.LimaBridge.request("audio.outputs").catch(() => []);
      const current = devices.find(device => device.isDefault || device.default);
      return { type: "object", required: ["device"], properties: { device: { title: "Output",
        oneOf: devices.map(device => ({ const: device.name, title: device.name })), default: current?.name } } };
    },
    run: (ctx, values) => capability(ctx, "audio.output", values.device) },
  { id: "volume", title: "Set Volume", description: "System volume, 0 to 100", icon: "volume", group: "Audio", order: 2,
    aliases: ["volume", "louder", "quieter", "turn it up", "turn it down"],
    form: { type: "object", required: ["level"], properties: { level: { type: "integer", title: "Volume", minimum: 0, maximum: 100, default: 50 } } },
    run: (ctx, values) => capability(ctx, "audio.volume", String(values.level)) },
  { id: "mute", title: "Mute Sound", description: "Set the system volume to zero", icon: "mute", group: "Audio", order: 3,
    aliases: ["mute", "silence", "quiet", "shh"], run: ctx => capability(ctx, "audio.volume", "mute") },
  { id: "playpause", title: "Play or Pause Music", description: "Spotify or Music", icon: "play", group: "Audio", order: 4,
    aliases: ["play", "pause", "music", "resume"], run: ctx => capability(ctx, "media.playpause") },
  { id: "next", title: "Next Track", description: "Skip to the next song", icon: "next", group: "Audio", order: 5, aliases: ["skip", "next song"],
    run: ctx => capability(ctx, "media.next") },
  { id: "previous", title: "Previous Track", description: "Go back a song", icon: "previous", group: "Audio", order: 6, aliases: ["previous song", "back a song"],
    run: ctx => capability(ctx, "media.previous") },

  // Appearance
  { id: "dark", title: "Use Dark Appearance", description: "Charcoal windows and pages", icon: "moon", group: "Appearance", aliases: ["dark mode", "night mode"], run: THEME("dark") },
  { id: "light", title: "Use Light Appearance", description: "White windows and pages", icon: "moon", group: "Appearance", aliases: ["light mode", "day mode"], run: THEME("light") },
  { id: "system", title: "Match macOS Appearance", description: "Follow the system's light or dark setting", icon: "moon", group: "Appearance",
    aliases: ["auto theme", "system theme"], run: THEME("system") },

  // Automations and connections
  { id: "new-automation", title: "New Automation", description: "Steps Lima runs for you from Lima Search, a shortcut, a schedule or a site", icon: "bolt",
    group: "Automations", order: 1, aliases: ["automate", "macro", "routine", "workflow", "record", "schedule"],
    run: open("about:lima?view=automations&automation=new") },
  { id: "site-automation", title: "New Automation for This Site", description: "Runs from a bolt in the address field on this site", icon: "bolt",
    group: "Automations", order: 3, contexts: ["page"], aliases: ["automate this site", "site automation"],
    available: ctx => !ctx || /^https?:/.test(ctx.context?.url ?? "https:"),
    run: ctx => {
      let host = "";
      try { host = new URL(ctx.context?.url ?? ctx.win.gBrowser.currentURI.spec).host.replace(/^www\./, ""); } catch {}
      return open(`about:lima?view=automations&automation=new${host ? `&site=${encodeURIComponent(host)}` : ""}`)(ctx);
    } },
  { id: "today", title: "Open Today", description: "Your day: weather, meetings, mail, notes and the tabs you left open", icon: "sun",
    group: "Window", aliases: ["today", "my day", "briefing", "daily briefing", "weather", "agenda", "morning"], run: open("about:lima?view=today") },
  { id: "design-system", title: "Design System", description: "Lima's tokens, icons, toast, motion and components, in light and dark", icon: "spark",
    group: "Window", aliases: ["design tokens", "icons", "theme tokens", "style guide", "components"], run: open("about:lima?page=design") },
  { id: "google", title: "Google Mail & Calendar", description: "Unread mail and next meetings from your open Gmail and Calendar tabs", icon: "inbox",
    group: "Connections", aliases: ["gmail", "google calendar", "mail", "calendar", "meetings", "unread"],
    run: open("about:lima?view=integrations&section=google") },
  // Privacy and data (Settings → Privacy & Security, Data & Backup).
  { id: "site-permissions", title: "Site Permissions", description: "Every site's camera, notifications, location and other permissions, with Remove",
    icon: "lock", group: "Settings", aliases: ["permissions", "all site permissions", "notification permissions", "revoke permission", "autoplay",
      "tracking protection", "cookies"], run: open("about:lima?view=integrations&section=permissions") },
  { id: "blocked-sites", title: "Blocked Sites", description: "Sites Lima won't open, and the ones you've allowed for now",
    icon: "lock", group: "Settings", aliases: ["block site", "block a website", "site blocker", "distracting sites"], run: open("about:lima?view=integrations&section=blocked") },
  { id: "forget-site", title: "Forget This Site…", description: "Delete this site's cookies, storage and caches; history and permissions stay",
    icon: "trash", group: "Settings", contexts: ["page"], aliases: ["clear site data", "delete cookies", "sign out of site", "forget about this site"],
    available: ctx => /^https?:/.test(ctx?.win?.gBrowser?.selectedBrowser?.currentURI?.spec ?? "") && !ctx?.isPrivate,
    confirm: ctx => `Forget ${ctx.win.gBrowser.selectedBrowser.currentURI.host}? Its cookies, storage and caches are deleted, so you'll be signed out there.`,
    run: async ctx => {
      const { LimaPrivacy } = ChromeUtils.importESModule("resource://lima/LimaPrivacy.sys.mjs");
      const host = ctx.win.gBrowser.selectedBrowser.currentURI.host;
      await LimaPrivacy.forgetSite(host);
      return { notice: `Forgot ${host}` };
    } },
  { id: "forget-on-close", title: "Forget This Site When Closed", description: "Clear this site's cookies and history when its last tab closes, or stop",
    icon: "trash", group: "Settings", contexts: ["page"], aliases: ["forget on close", "auto delete cookies", "one-time sign in", "shopping site"],
    available: ctx => /^https?:/.test(ctx?.win?.gBrowser?.selectedBrowser?.currentURI?.spec ?? "") && !ctx?.isPrivate,
    run: async ctx => {
      const { LimaForgetOnClose } = ChromeUtils.importESModule("resource://lima/LimaForgetOnClose.sys.mjs");
      const url = ctx.win.gBrowser.selectedBrowser.currentURI.spec;
      const { site, on } = LimaForgetOnClose.set(url, !LimaForgetOnClose.forgets(url));
      return { notice: on ? `Lima forgets ${site} when you close it` : `Lima keeps ${site} when you close it` };
    } },
  { id: "delete-data", title: "Delete Data…", description: "Delete one kind of data Lima keeps: notes, Rewind, clipboard, histories, caches",
    icon: "trash", group: "Settings", aliases: ["delete clipboard history", "clear rewind", "erase data", "clear caches"],
    run: open("about:lima?view=integrations&section=data") },
  { id: "verify-backups", title: "Back Up and Verify", description: "Lima's backups, each with Verify and Restore", icon: "archive", group: "Settings",
    aliases: ["backups", "restore backup", "check backup"], run: open("about:lima?view=integrations&section=data") },
  { id: "automations", title: "Automations", description: "Your automations: what runs when, and new ones", icon: "bolt", group: "Automations", order: 2,
    aliases: ["edit automations", "automations", "macros", "routines", "recipes", "schedules"], run: open("about:lima?view=automations") },
  { id: "copy-link", title: "Copy Link", description: "The address of this page, or of the selected tabs", icon: "copy", shortcut: "⇧⌘C", group: "Tabs",
    private: true, contexts: ["page", "tabs"], aliases: ["copy url", "copy address", "share link"],
    run: ctx => {
      const tabs = ctx.win.gBrowser.selectedTabs?.length > 1 ? ctx.win.gBrowser.selectedTabs : null;
      if (!tabs && ctx.win.gZenCommonActions?.copyCurrentURLToClipboard) { ctx.win.gZenCommonActions.copyCurrentURLToClipboard(); return undefined; }
      const links = (tabs ?? [ctx.win.gBrowser.selectedTab]).map(tab => tab.linkedBrowser?.currentURI?.spec).filter(url => /^https?:/.test(url ?? ""));
      if (!links.length) return { notice: "This page has no link to copy." };
      Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(links.join("\n"));
      return { notice: links.length === 1 ? "Link copied" : `${links.length} links copied` };
    } },
  { id: "save-tabs", title: "Save Tabs to Notebook", description: "Links to the selected tabs, or this folder's, in a new note", icon: "note", group: "Notes", order: 5.5,
    contexts: ["tabs", "group"], aliases: ["save tabs", "tabs to note", "save folder", "save session"],
    run: async ctx => {
      const { gBrowser } = ctx.win;
      const folder = currentFolder(ctx.win);
      const tabs = gBrowser.selectedTabs.length > 1 ? gBrowser.selectedTabs : folder?.tabs ?? [gBrowser.selectedTab];
      await lazy.saveTabsToNotebook(ctx.win, tabs, gBrowser.selectedTabs.length > 1 ? "Selected tabs" : folder?.label ?? gBrowser.selectedTab.label);
    } },
  { id: "save-article", title: "Save Readable Article", description: "The article on this page, without menus or ads, in a new note", icon: "note", group: "Notes", order: 4.2,
    contexts: ["page"], aliases: ["save article", "reader view to note", "archive article", "read later offline", "clip article"],
    available: ctx => !ctx?.isPrivate,
    run: ctx => { lazy.LimaNotebook.captureFromMenu(ctx.win, { browser: ctx.win.gBrowser.selectedBrowser, article: true }); } },
  { id: "move-to-folder", title: "Move Tab to Folder…", description: "Put this tab, or the selected tabs, in a folder", icon: "folder", group: "Tabs", order: 6.5,
    contexts: ["page", "tabs"], aliases: ["move to folder", "file tab", "put in folder"],
    available: ctx => !!ctx?.win && folderChoices(ctx.win).length > 0,
    form: ctx => ({ type: "object", required: ["folder"], properties: { folder: { title: "Folder",
      oneOf: folderChoices(ctx.win).map(({ folder, name }) => ({ const: folder.id, title: name })) } } }),
    run: async (ctx, values) => {
      const { win } = ctx;
      const into = folderChoices(win).find(({ folder }) => folder.id === values.folder)?.folder;
      if (!into) throw new Error("That folder is gone.");
      const tabs = win.gBrowser.selectedTabs.length > 1 ? win.gBrowser.selectedTabs : [win.gBrowser.selectedTab];
      const before = new Map(tabs.map(tab => [tab, tab.group?.isZenFolder ? tab.group.id : null]));
      await lazy.act(win, "Move to Folder", () => cleanupModule().moveRows(win, tabs, { parent: into.id, space: lazy.LimaZen.activeSpaceId(win), pinned: true }),
        () => ({ title: tabs.length === 1 ? "Tab moved" : `${tabs.length} tabs moved`, detail: `into ${into.label}` }));
      lazy.LimaLearning.moved(win, tabs, before);
    } },
  { id: "folder-rules-current", title: "Edit Folder Rules…", description: "Which sites this tab's folder collects on its own", icon: "rule", group: "Tabs", order: 7,
    aliases: ["folder rules", "auto file", "rules"], available: ctx => !!ctx?.win && !!currentFolder(ctx.win),
    run: ctx => { lazy.openFolderRules(ctx.win, currentFolder(ctx.win)); } },
  { id: "cleanup-folder", title: "Clean Up This Folder…", description: "Copies and finished tabs in the folder this tab is in", icon: "broom", group: "Tabs", order: 3.5,
    aliases: ["clean folder", "tidy folder"], available: ctx => !!ctx?.win && !!currentFolder(ctx.win),
    run: ctx => { lazy.LimaCleanupPanel.open(ctx.win, currentFolder(ctx.win)); } },
  { id: "undo-cleanup", title: "Undo Last Cleanup", description: "Put back what the last Cleanup or Clear All changed", icon: "undo", group: "Tabs", order: 4.5,
    aliases: ["undo clear all", "restore cleanup", "bring tabs back"], available: ctx => !!ctx?.win && cleanupModule().recent(ctx.win).length > 0,
    run: async ctx => { const [last] = cleanupModule().recent(ctx.win); if (last) await lazy.undoCleanup(ctx.win, last.id); } },
  { id: "undo-grouping", title: "Undo Tab Grouping", description: "Take apart the group you just made", icon: "undo", group: "Tabs", order: 5.2,
    aliases: ["ungroup"], available: ctx => !!ctx?.win?.limaUndoGrouping?.available(),
    run: ctx => ctx.win.limaUndoGrouping.run().then(() => undefined) },
  { id: "sidebar-settings", title: "Sidebar Settings", description: "Tab size, folder guides, close buttons and the utility bar", icon: "sliders", group: "Settings",
    aliases: ["sidebar", "utility bar", "tab density"], run: open("about:lima?view=integrations&section=sidebar") },
  { id: "mcp", title: "Manage Connected Apps", description: "Apps whose tools you can run from Lima Search", icon: "integrations", group: "Connections",
    aliases: ["integrations", "mcp", "connect app", "add connection", "connections"], run: open("about:lima?view=integrations&section=integrations") },
];

let installed = false;
/** Scan Text's global shortcut as Lima Search shows it (⇧⌘2 by default;
 * Settings → Shortcuts changes it, and LimaParent keeps this pref in step). */
function extractShortcut() {
  return shortcutLabel(Services.prefs.getStringPref("lima.shortcuts.extract", "cmd+shift+2"));
}

function installBuiltins() {
  if (installed) return;
  installed = true;
  registerCommands(BUILTINS);
  Services.prefs.addObserver("lima.shortcuts.extract", () => {
    const scan = getCommand("scan-text");
    if (scan) registerCommand({ ...scan, shortcut: extractShortcut() || undefined });
  });
  // Snooze's choices and its list (LimaSnooze).
  try { registerCommands(lazy.LimaSnooze.commands()); } catch (error) { Services.console.logStringMessage(`[lima] snooze commands: ${error}`); }
  try { registerCommands(ChromeUtils.importESModule("resource://lima/LimaShelf.sys.mjs").LimaShelf.commands()); } catch (error) { Services.console.logStringMessage(`[lima] shelf commands: ${error}`); }
  registerCommands(formatterCommands());
  registerCommands(readingCommands());
  // Focus sessions (LimaFocus) and ad blocking's switches (LimaAdBlock).
  try { registerCommands(lazy.LimaFocus.commands()); } catch (error) { Services.console.logStringMessage(`[lima] focus commands: ${error}`); }
  try { registerCommands(lazy.LimaAdBlock.commands()); } catch (error) { Services.console.logStringMessage(`[lima] ad blocking commands: ${error}`); }
  try { registerCommands(lazy.LimaSiteHealth.commands()); } catch (error) { Services.console.logStringMessage(`[lima] site health commands: ${error}`); }
  // Check Connection and Reset Fingerprint Noise (LimaSiteSecurity).
  try { registerCommands(ChromeUtils.importESModule("resource://lima/LimaSiteSecurity.sys.mjs").LimaSiteSecurity.commands()); } catch (error) { Services.console.logStringMessage(`[lima] site security commands: ${error}`); }
  // Inspect Page (⌘I, LimaPageInspector).
  try { registerCommands(ChromeUtils.importESModule("resource://lima/LimaPageInspector.sys.mjs").LimaPageInspector.commands()); } catch (error) { Services.console.logStringMessage(`[lima] page inspector commands: ${error}`); }
}

// MARK: MCP tools

/* What each connection offers, from its last inspection. Kept in the
 * profile so tools show at once; a connection without a catalog is
 * inspected the first time Lima Search or @mcp opens in a session. */
const catalog = new Map();
let catalogLoaded = null;
const inspected = new Set();
const inspections = new Map();
const catalogPath = () => PathUtils.join(PathUtils.profileDir, "lima-mcp-tools.json");

async function loadCatalog() {
  catalogLoaded ??= IOUtils.readJSON(catalogPath()).then(saved => {
    for (const [id, entry] of Object.entries(saved ?? {})) if (Array.isArray(entry?.tools)) catalog.set(id, entry);
  }).catch(() => {});
  return catalogLoaded;
}

function saveCatalog() {
  IOUtils.writeJSON(catalogPath(), Object.fromEntries(catalog), { tmpPath: `${catalogPath()}.tmp` }).catch(() => {});
}

function mcpResult(output) {
  const text = (output?.content ?? []).filter(part => part?.type === "text").map(part => part.text).join("\n\n").trim();
  if (output?.isError) throw new Error(oneLine(text, 200) || "The connected app reported a problem.");
  const structured = output?.structuredContent;
  const rows = Array.isArray(structured) ? structured
    : structured && typeof structured === "object" ? Object.values(structured).find(value => Array.isArray(value) && value.every(item => item && typeof item === "object")) : null;
  const cell = value => value === null || value === undefined ? "" : typeof value === "object" ? Object.values(value).filter(item => typeof item !== "object").join(", ") : String(value);
  if (rows?.length && rows.every(item => item && typeof item === "object" && !Array.isArray(item))) {
    const columns = [...new Set(rows.flatMap(row => Object.keys(row)))].slice(0, 5);
    return { table: { columns: columns.map(column => column.replace(/[_-]+/g, " ")), rows: rows.slice(0, 200).map(row => columns.map(column => cell(row[column]))) } };
  }
  if (structured && typeof structured === "object" && !text) {
    return { table: { columns: ["Name", "Value"], rows: Object.entries(structured).map(([key, value]) => [key.replace(/[_-]+/g, " "), cell(value)]) } };
  }
  const image = (output?.content ?? []).find(part => part?.type === "image" && part.data);
  if (image) return { image: `data:${image.mimeType || "image/png"};base64,${image.data}`, title: text || "Image" };
  return { text: text || "Done." };
}

function registerConnectionTools(connection, tools) {
  unregisterPrefix(`mcp:${connection.id}:`);
  for (const tool of tools) {
    if (!tool?.name) continue;
    const schema = tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object", properties: {} };
    const required = Array.isArray(schema.required) ? schema.required.length : 0;
    registerCommand({
      id: `mcp:${connection.id}:${tool.name}`, title: tool.title || tool.annotations?.title || sentenceTitle(tool.name), suffix: connection.name,
      description: oneLine(tool.description) || `A tool from ${connection.name}`, icon: "integrations", group: "Connections",
      aliases: [tool.name, tool.name.replace(/[_-]+/g, " ")], mcp: { connection: connection.id, tool: tool.name },
      // A pinned tool known only by name waits for its connection's
      // catalog before showing a form.
      form: !tool.inputSchema ? async () => {
        await inspections.get(connection.id)?.catch(() => {});
        const found = catalog.get(connection.id)?.tools.find(item => item.name === tool.name);
        return found?.inputSchema ?? null;
      } : Object.keys(schema.properties ?? {}).length ? schema : null,
      quick: !!tool.inputSchema && !required,
      run: async (_ctx, values) => mcpResult(await lazy.LimaBridge.request("mcp.connection.tool",
        { id: connection.id, name: tool.name, arguments: values, requestId: Services.uuid.generateUUID().toString().slice(1, -1) })),
      openFull: ctx => { lazy.LimaTabs.openOrFocus(ctx.win, `about:lima?view=integrations&section=integrations&connection=${encodeURIComponent(connection.id)}&mcpTool=${encodeURIComponent(tool.name)}`); },
    });
  }
}

/* Lima's own read capabilities, from the typed registry the MCP server
 * serves (`capabilities.typed`): one description per capability, so Lima Search and
 * apps connected to Lima never keep separate lists. Only reads come here;
 * creating notes and canvases keeps its own commands. */
const LIMA_DATA = ["history_search", "timeline_search", "bookmarks_search"];
let limaDataLoaded = null;
const forYou = text => String(text ?? "").replace(/\bthe user's\b/g, "your").replace(/\bthe user\b/g, "you");

function syncLimaData() {
  limaDataLoaded ??= lazy.LimaBridge.request("capabilities.typed").then(registry => {
    for (const entry of registry ?? []) {
      if (entry?.kind !== "read" || !LIMA_DATA.includes(entry.name)) continue;
      const properties = { ...(entry.inputSchema?.properties ?? {}) };
      delete properties.cursor;
      const schema = { ...entry.inputSchema, properties };
      registerCommand({
        id: `lima-data:${entry.name}`, title: entry.title, suffix: "Lima data", description: oneLine(forYou(entry.description)),
        icon: "history", group: "Lima data", aliases: [entry.name.replace(/_/g, " ")],
        form: Object.keys(properties).length ? schema : null, quick: !(schema.required ?? []).length,
        run: async (_ctx, values) => {
          const result = await lazy.LimaBridge.request("capabilities.read", { name: entry.name, arguments: values });
          return mcpResult({ content: [{ type: "text", text: result?.summary ?? "" }], structuredContent: result?.data ?? null });
        },
      });
    }
  }).catch(() => { limaDataLoaded = null; });
  return limaDataLoaded;
}

/** Refreshes connected tools. Uses saved catalogs at once; inspects a
 * connection only when it has none (or `refresh`), once per session.
 * Resolves when everything that was started has finished. */
async function syncMCP({ refresh = false } = {}) {
  syncLimaData();
  await loadCatalog();
  const connections = await lazy.LimaBridge.request("mcp.connection.list").catch(() => []);
  const live = new Set(connections.map(connection => connection.id));
  for (const id of [...catalog.keys()]) if (!live.has(id)) { catalog.delete(id); unregisterPrefix(`mcp:${id}:`); saveCatalog(); }
  const work = [];
  for (const connection of connections) {
    const saved = catalog.get(connection.id);
    // Pinned tools show by name even before the catalog arrives.
    const known = saved?.tools ?? (connection.pinned ?? []).map(name => ({ name }));
    registerConnectionTools(connection, known);
    if ((saved && !refresh) || inspected.has(connection.id)) continue;
    inspected.add(connection.id);
    const inspection = lazy.LimaBridge.request("mcp.connection.inspect", { id: connection.id, requestId: Services.uuid.generateUUID().toString().slice(1, -1) })
      .then(result => {
        const tools = (result?.tools ?? []).map(tool => ({ name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations }));
        catalog.set(connection.id, { name: connection.name, tools, at: Date.now() });
        saveCatalog();
        registerConnectionTools(connection, tools);
      }).catch(() => { inspected.delete(connection.id); }).finally(() => inspections.delete(connection.id));
    inspections.set(connection.id, inspection);
    work.push(inspection);
  }
  await Promise.all(work);
}

// MARK: Public API

export const LimaCommands = {
  register(spec) { installBuiltins(); return registerCommand(spec); },
  registerAll(specs) { installBuiltins(); return registerCommands(specs); },
  unregister: unregisterCommand,
  unregisterPrefix,
  get(id) { installBuiltins(); return getCommand(id); },
  /** Commands that can run in `ctx.win` with `ctx.context`. */
  list(ctx) {
    installBuiltins();
    return listCommands({ isPrivate: !!ctx?.isPrivate, ctx });
  },
  onChange: onCommandsChanged,

  pinned: () => readList(PINNED),
  recent: () => readList(RECENT),
  isPinned: id => readList(PINNED).includes(id),
  setPinned(id, pinned) {
    const list = readList(PINNED).filter(item => item !== id);
    writeList(PINNED, pinned ? [...list, id] : list);
  },
  /** Called after a command runs (never in private windows). */
  remember(id) { writeList(RECENT, remember(readList(RECENT), id)); },

  syncMCP,
  saveToNotebook,
  /** For tests: the tool catalog's location. */
  catalogPath,
};
