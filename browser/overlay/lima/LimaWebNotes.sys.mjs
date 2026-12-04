/* Notes about the web page you're on:
 *
 *   Highlights        select text and choose Highlight (page menu, ⌘K):
 *                     it's kept on this Mac and painted again whenever you
 *                     come back, found by its words and their context even
 *                     after the page changes (ui/web-anchor.sys.mjs). Click
 *                     one to write a note on it, recolour or remove it.
 *   Notes about this page
 *                     a note icon in the address field when notes mention
 *                     the page; it opens them.
 *   Screenshots and snapshots
 *                     the visible page as a picture, or the whole page as a
 *                     PDF that opens offline, saved to the Notebook.
 *
 * Nothing here runs in private windows, and pages with no highlights are
 * never asked about them. */
import { fragmentLink, pageKey } from "resource://lima/ui/web-anchor.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  sidebarCard: "resource://lima/LimaSidebar.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const BUTTON = "lima-page-notes-button";
const MENU = "lima-page-notes-menu";
const COLORS = [["lime", "Lime"], ["yellow", "Yellow"], ["blue", "Blue"], ["pink", "Pink"]];
const noteURL = id => `about:lima?note=${encodeURIComponent(id)}`;
const isPrivate = win => lazy.PrivateBrowsingUtils.isWindowPrivate(win);

function log(message) { Services.console.logStringMessage(`[lima] web notes: ${message}`); }

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

// MARK: Highlights

let pagesReady = null;
let listening = false;
/** Tells every page process which addresses have highlights, so a page
 * asks for them only when it has some. */
async function refreshPages() {
  const pages = await lazy.LimaBridge.request("highlights.pages").catch(() => []);
  Services.ppmm.sharedData.set("lima.highlightPages", Array.isArray(pages) ? pages : []);
  Services.ppmm.sharedData.flush();
  return pages;
}

function ensurePages() {
  pagesReady ??= refreshPages();
  if (!listening) {
    listening = true;
    lazy.LimaBridge.onEvent(message => { if (message?.event === "highlights.changed") refreshPages(); });
  }
  return pagesReady;
}

const actorOf = browser => browser?.browsingContext?.currentWindowGlobal?.getActor?.("LimaPage") ?? null;
const windowOf = browser => browser?.ownerDocument?.defaultView ?? null;

async function highlightsFor(page) {
  return page ? lazy.LimaBridge.request("highlights.list", { page }).catch(() => []) : [];
}

async function paint(browser) {
  const win = windowOf(browser);
  const page = pageKey(browser?.currentURI?.spec ?? "");
  if (!win || !page || isPrivate(win)) return null;
  const highlights = await highlightsFor(page);
  const actor = actorOf(browser);
  if (!actor) return null;
  const result = await actor.sendQuery("highlights:apply", { highlights }).catch(error => { log(error); return null; });
  // Some couldn't be placed: the page changed too much. Say so once per visit.
  if (result?.missing?.length && browser.limaHighlightsWarned !== page) {
    browser.limaHighlightsWarned = page;
    const missing = highlights.filter(item => result.missing.includes(item.id));
    lazy.showSidebarNotice(win, { title: `${missing.length} ${missing.length === 1 ? "highlight isn't" : "highlights aren't"} on this page any more`,
      detail: "The page changed. They're kept, and you can save them to a note.", tone: "ask",
      actions: [["Save to Notebook", () => saveHighlights(win, { only: missing })]] });
  }
  return result;
}

async function highlightSelection(win, { color = "lime" } = {}) {
  const browser = win.gBrowser.selectedBrowser;
  const page = pageKey(browser?.currentURI?.spec ?? "");
  if (!page || isPrivate(win)) {
    lazy.showSidebarNotice(win, { title: "Only web pages can be highlighted", tone: "ask" });
    return null;
  }
  const selector = await actorOf(browser)?.sendQuery("highlights:create").catch(() => null);
  if (!selector) {
    lazy.showSidebarNotice(win, { title: "Select some text on the page first", tone: "ask" });
    return null;
  }
  const highlight = await lazy.LimaBridge.request("highlights.put", { highlight: {
    id: Services.uuid.generateUUID().toString().slice(1, -1), page, title: String(browser.contentTitle || selector.title || "").slice(0, 300),
    exact: selector.exact, prefix: selector.prefix, suffix: selector.suffix, start: selector.start, end: selector.end,
    color, note: "", createdAt: 0, modifiedAt: 0,
  } });
  await refreshPages();
  await paint(browser);
  lazy.showSidebarNotice(win, { title: "Highlighted", detail: "Click it to add a note. It'll be here when you come back.",
    actions: [["Undo", async () => { await lazy.LimaBridge.request("highlights.delete", { id: highlight.id }); await paint(browser); }],
      ["Add Note", () => showHighlight(browser, highlight.id)]] });
  return highlight;
}

/** A highlight's card: its words, your note on them, colour, and what to do with it. */
async function showHighlight(browser, id) {
  const win = windowOf(browser);
  if (!win || isPrivate(win)) return;
  const page = pageKey(browser.currentURI?.spec ?? "");
  const highlight = (await highlightsFor(page)).find(item => item.id === id);
  if (!highlight) return;
  const card = lazy.sidebarCard(win, { label: "Highlight" });
  if (!card) return;
  const doc = win.document;
  const quote = el(doc, "blockquote", { class: "lima-highlight-quote", text: highlight.exact.length > 280 ? `${highlight.exact.slice(0, 279)}…` : highlight.exact });
  const note = el(doc, "textarea", { class: "lima-highlight-note", rows: "3", placeholder: "Your note on this", "aria-label": "Your note on this highlight" });
  note.value = highlight.note ?? "";
  let color = highlight.color || "lime";
  const swatches = el(doc, "div", { class: "lima-highlight-colors", role: "radiogroup", "aria-label": "Colour" },
    ...COLORS.map(([value, label]) => el(doc, "button", { type: "button", class: `lima-highlight-swatch swatch-${value}`, role: "radio", title: label, "aria-label": label,
      "aria-checked": String(value === color), onclick: event => {
        color = value;
        for (const swatch of swatches.children) swatch.setAttribute("aria-checked", String(swatch === event.currentTarget));
      } })));
  const save = async () => {
    await lazy.LimaBridge.request("highlights.put", { highlight: { ...highlight, note: note.value.slice(0, 20000), color } });
    card.close();
    await paint(browser);
  };
  const remove = async () => {
    await lazy.LimaBridge.request("highlights.delete", { id });
    card.close();
    await refreshPages();
    await paint(browser);
    lazy.showSidebarNotice(win, { title: "Highlight removed", actions: [["Undo", async () => {
      await lazy.LimaBridge.request("highlights.put", { highlight });
      await refreshPages();
      await paint(browser);
    }]] });
  };
  const toNote = async () => {
    card.close();
    await lazy.LimaNotebook.saveCapture(win, browser, highlight.title || "Highlight", highlightMarkdown([{ ...highlight, note: note.value }], page), { append: true });
  };
  card.paint(el(doc, "strong", { text: "Highlight" }), quote, note, swatches,
    el(doc, "div", { class: "lima-sheet-actions" },
      el(doc, "button", { type: "button", class: "lima-toast-primary", onclick: save }, "Save"),
      el(doc, "button", { type: "button", onclick: toNote }, "Add to Note…"),
      el(doc, "button", { type: "button", onclick: remove }, "Remove")));
  card.popIn();
  note.focus();
}

/** Highlights as Markdown: each passage quoted, your note under it, and a
 * link that opens the page at the passage. */
export function highlightMarkdown(highlights, page) {
  return highlights.map(item => [
    item.exact.trim().split("\n").map(line => `> ${line}`).join("\n"),
    item.note?.trim() ? item.note.trim() : "",
    `[Open at this passage](${fragmentLink(page, item.exact).replace(/[()\s]/g, encodeURIComponent)})`,
  ].filter(Boolean).join("\n\n")).join("\n\n---\n\n");
}

async function saveHighlights(win, { append = false, only = null } = {}) {
  const browser = win.gBrowser.selectedBrowser;
  const page = pageKey(browser?.currentURI?.spec ?? "");
  if (!page || isPrivate(win)) return null;
  const highlights = only ?? await highlightsFor(page);
  if (!highlights.length) {
    lazy.showSidebarNotice(win, { title: "This page has no highlights", detail: "Select text, then choose Highlight in the page menu or ⌘K.", tone: "ask" });
    return null;
  }
  const title = String(browser.contentTitle || highlights[0].title || page).slice(0, 110);
  return lazy.LimaNotebook.saveCapture(win, browser, `Highlights: ${title}`, `${highlightMarkdown(highlights, page)}\n\n<${page.replace(/[<>\s]/g, encodeURIComponent)}>`, { append });
}

// MARK: Screenshots and snapshots

function base64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

async function saveScreenshot(win, { append = false } = {}) {
  const browser = win.gBrowser.selectedBrowser;
  const url = browser?.currentURI?.spec ?? "";
  if (!/^https?:/.test(url) || isPrivate(win)) {
    lazy.showSidebarNotice(win, { title: "Only web pages can be saved to the Notebook", tone: "ask" });
    return null;
  }
  const bitmap = await browser.browsingContext.currentWindowGlobal.drawSnapshot(null, win.devicePixelRatio || 1, "white");
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
  const canvas = win.document.createElementNS(HTML, "canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const data = canvas.toDataURL("image/png").split(",")[1];
  const { id } = await lazy.LimaBridge.request("notes.attachment.put", { data });
  const title = String(browser.contentTitle || new URL(url).host).slice(0, 110);
  const alt = `Screenshot of ${title}`.replace(/[\]|\n]/g, " ");
  return lazy.LimaNotebook.saveCapture(win, browser, alt, `![${alt}](lima-attachment:${id})\n\n<${url.replace(/[<>\s]/g, encodeURIComponent)}>`, { append, kind: "screenshot" });
}

/** The whole page as a PDF in the note: it opens offline, as the page was. */
async function saveSnapshot(win, { append = false } = {}) {
  const browser = win.gBrowser.selectedBrowser;
  const url = browser?.currentURI?.spec ?? "";
  if (!/^https?:/.test(url) || isPrivate(win)) {
    lazy.showSidebarNotice(win, { title: "Only web pages can be saved to the Notebook", tone: "ask" });
    return null;
  }
  const path = PathUtils.join(PathUtils.tempDir, `lima-snapshot-${Date.now()}.pdf`);
  const service = Cc["@mozilla.org/gfx/printsettings-service;1"].getService(Ci.nsIPrintSettingsService);
  const settings = service.createNewPrintSettings();
  settings.printSilent = true;
  settings.outputDestination = Ci.nsIPrintSettings.kOutputDestinationFile;
  settings.outputFormat = Ci.nsIPrintSettings.kOutputFormatPDF;
  settings.toFileName = path;
  settings.printBGColors = true;
  settings.printBGImages = true;
  for (const part of ["headerStrLeft", "headerStrCenter", "headerStrRight", "footerStrLeft", "footerStrCenter", "footerStrRight"]) settings[part] = "";
  lazy.showSidebarNotice(win, { title: "Saving a snapshot…", duration: 2500 });
  try {
    await browser.browsingContext.print(settings);
    const bytes = await IOUtils.read(path);
    if (bytes.length > 30_000_000) throw new Error("That page is too large to keep as a snapshot.");
    const { id } = await lazy.LimaBridge.request("notes.attachment.put", { data: base64(bytes) });
    const title = String(browser.contentTitle || new URL(url).host).replace(/[[\]\r\n]+/g, " ").slice(0, 100);
    const day = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    return await lazy.LimaNotebook.saveCapture(win, browser, `Snapshot: ${title}`,
      `[${title} (${day}).pdf](lima-attachment:${id}.pdf)\n\n<${url.replace(/[<>\s]/g, encodeURIComponent)}>`, { append, kind: "snapshot" });
  } finally {
    await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
  }
}

// MARK: Notes about this page

async function paintButton(win) {
  const button = win.document.getElementById(BUTTON);
  if (!button) return;
  const url = win.gBrowser.selectedBrowser?.currentURI?.spec ?? "";
  const ticket = (button.limaTicket = (button.limaTicket ?? 0) + 1);
  if (!/^https?:/.test(url) || isPrivate(win)) { button.hidden = true; button.limaNotes = []; return; }
  const notes = await lazy.LimaBridge.request("notes.forURL", { url }).catch(() => []);
  if (ticket !== button.limaTicket) return;
  button.limaNotes = Array.isArray(notes) ? notes : [];
  button.hidden = !button.limaNotes.length;
  const label = button.limaNotes.length === 1 ? `Open “${button.limaNotes[0].title}”, a note about this page` : `${button.limaNotes.length} notes about this page`;
  button.setAttribute("tooltiptext", label);
  button.setAttribute("aria-label", label);
}

function installButton(win) {
  const doc = win.document;
  if (doc.getElementById(BUTTON)) return;
  const host = doc.getElementById("page-action-buttons");
  if (!host) return;
  const button = doc.createXULElement("hbox");
  button.id = BUTTON;
  button.className = "urlbar-page-action";
  button.setAttribute("role", "button");
  button.setAttribute("tabindex", "0");
  button.hidden = true;
  const image = doc.createXULElement("image");
  image.className = "urlbar-icon";
  button.append(image);
  const popup = doc.createXULElement("menupopup");
  popup.id = MENU;
  (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(popup);
  const activate = event => {
    const notes = button.limaNotes ?? [];
    if (!notes.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (notes.length === 1) return lazy.LimaTabs.openOrFocus(win, noteURL(notes[0].id));
    popup.replaceChildren(...notes.map(note => {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", note.title || "Untitled");
      item.addEventListener("command", () => lazy.LimaTabs.openOrFocus(win, noteURL(note.id)));
      return item;
    }));
    popup.openPopup(button, "bottomright topright", 0, 4, false, false);
  };
  button.addEventListener("click", event => { if (event.button === 0) activate(event); });
  button.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") activate(event); });
  host.prepend(button);
  const listener = {
    onLocationChange(browser, webProgress) {
      if (webProgress?.isTopLevel && browser === win.gBrowser.selectedBrowser) paintButton(win);
    },
  };
  win.gBrowser.addTabsProgressListener(listener);
  const select = () => paintButton(win);
  win.gBrowser.tabContainer.addEventListener("TabSelect", select);
  let timer = null;
  const off = lazy.LimaBridge.onEvent(message => {
    if (!["notes.changed", "notes.deleted"].includes(message?.event)) return;
    win.clearTimeout(timer);
    timer = win.setTimeout(() => paintButton(win), 400);
  });
  win.addEventListener("unload", () => {
    win.gBrowser.removeTabsProgressListener(listener);
    win.gBrowser.tabContainer.removeEventListener("TabSelect", select);
    off();
  }, { once: true });
}

export const LimaWebNotes = {
  install(win) {
    if (isPrivate(win)) return;
    installButton(win);
    ensurePages().catch(error => log(error));
    lazy.LimaNotebook.listenForQuickNoteShortcut();
  },
  paint,
  highlightSelection,
  showHighlight,
  saveHighlights,
  saveScreenshot,
  saveSnapshot,
  highlightMarkdown,
  refreshPages,
};
