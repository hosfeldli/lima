/* The Notebook in the browser window:
 *
 *   Quick Note (⌥⌘N)        a new note, beside the page you're reading in a
 *                           Zen split ("Open Quick Notes beside the page").
 *   Save to Notebook (⌥⌘S)  the selection with its formatting and source, the
 *                           page's article (Reader mode) or its title, link
 *                           and description, an image or a PDF as an
 *                           attachment. ⇧ while choosing the menu item, or
 *                           "Append to Note…", picks a note to add it to.
 *   Open Today's Note       one note a day, from a template (⌘K).
 *   Note tabs               pin a note to the sidebar; export it as a PDF.
 *
 * Also retires the generated Notebook folder of earlier versions. */
import { tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { MOTION } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
import { dailyDate, dailyNote, shiftDay } from "resource://lima/ui/notebook.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaMini: "resource://lima/LimaMini.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  sidebarCard: "resource://lima/LimaSidebar.sys.mjs",
  ask: "resource://lima/LimaToast.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const NOTE_PREFIX = "about:lima?note=";
const QUICK_NOTE_BESIDE = "notesQuickNoteBeside";
/** Where ⌥⌘N's note opens: "beside" the page, a floating "window", or a "tab". */
const QUICK_NOTE_PLACE = "notesQuickNotePlace";
const APPEND_RECENT = "lima.notebook.appendRecent";
const DAILY_TEMPLATE = "notesDailyTemplate";
const system = () => Services.scriptSecurityManager.getSystemPrincipal();
const noteURL = id => `${NOTE_PREFIX}${encodeURIComponent(id)}`;
const isWeb = url => /^https?:/.test(url ?? "");
const markdownURL = url => `<${String(url).replace(/[<>\s]/g, encodeURIComponent)}>`;

function log(message) {
  dump(`[lima] notebook: ${message}\n`);
}

/** A setting Lima's pages keep (Settings → Notes), or `fallback`. */
async function pagePref(key, fallback) {
  try { return (await lazy.LimaBridge.request("pages.pref", { key })) ?? fallback; } catch { return fallback; }
}

// MARK: Split view

/** Zen's split view, through one helper: the two tabs side by side with
 * `focus` selected, or false when Zen can't split them. A split is
 * gZenViewSplitter's, not a Spaces call, so it doesn't go through
 * LimaZenAdapter. */
export function splitBeside(win, page, focus) {
  const splitter = win.gZenViewSplitter;
  if (typeof splitter?.splitTabs !== "function" || !splitter.canSplit) return false;
  try {
    return !!splitter.splitTabs([page, focus], "vsep", 1);
  } catch (error) {
    log(`split: ${error}`);
    return false;
  }
}

/** Whether a tab is already part of a split. */
const inSplit = tab => !!tab?.splitView || !!tab?.group?.hasAttribute?.("split-view-group");

// MARK: Capturing

/* A page's HTML as the Notebook's Markdown: headings, lists, quotes, code,
 * tables, links and text styles. Marks never nest in the format, so the
 * outermost one wins; site styling, scripts and images are dropped (an
 * image saves on its own, as an attachment). */
const BLOCKS = new Set(["p", "div", "section", "article", "main", "header", "footer", "aside", "figure", "figcaption", "details", "summary",
  "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "table", "hr", "dl", "dt", "dd", "nav", "form", "fieldset", "address"]);
const SKIP = new Set(["script", "style", "noscript", "template", "iframe", "object", "embed", "svg", "canvas", "button", "input", "select", "textarea", "img", "picture", "video", "audio", "source", "head", "meta", "link"]);
const MARKS = { strong: "**", b: "**", em: "*", i: "*", s: "~~", del: "~~", strike: "~~" };

export function htmlToMarkdown(root) {
  const out = [];
  const space = text => text.replace(/[\s ]+/g, " ");
  function inline(node) {
    let text = "";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { text += space(child.data); continue; }
      if (child.nodeType !== 1) continue;
      const tag = child.localName;
      if (SKIP.has(tag)) continue;
      if (tag === "br") { text += "\n"; continue; }
      const words = space(child.textContent).trim();
      if (tag === "code" || tag === "kbd" || tag === "samp") { if (words) text += `\`${words.replace(/`/g, "'")}\``; continue; }
      if (tag === "a") {
        const href = child.getAttribute("href") ?? "";
        text += words && /^https?:\/\//.test(href) ? `[${words.replace(/[[\]]/g, "")}](${href.replace(/[()\s]/g, encodeURIComponent)})` : inline(child);
        continue;
      }
      if (MARKS[tag]) {
        const lead = /^\s/.test(child.textContent) ? " " : "";
        const tail = /\s$/.test(child.textContent) ? " " : "";
        text += words ? `${lead}${MARKS[tag]}${words}${MARKS[tag]}${tail}` : lead;
        continue;
      }
      text += inline(child);
    }
    return text;
  }
  const line = text => text.split("\n").map(part => part.trim()).filter(Boolean).join("\n");
  function list(node, depth, lines) {
    let n = 1;
    const ordered = node.localName === "ol";
    for (const item of node.children) {
      if (item.localName !== "li") continue;
      const nested = [...item.children].filter(child => child.localName === "ul" || child.localName === "ol");
      const copy = item.cloneNode(true);
      for (const child of [...copy.children]) if (child.localName === "ul" || child.localName === "ol") child.remove();
      const box = copy.querySelector("input[type=checkbox]");
      const words = line(inline(copy)).replace(/\n/g, " ");
      if (words) lines.push(`${"  ".repeat(depth)}${ordered ? `${n++}.` : "-"} ${box ? `[${box.checked ? "x" : " "}] ` : ""}${words}`);
      for (const child of nested) list(child, depth + 1, lines);
    }
  }
  function table(node) {
    const rows = [...node.querySelectorAll("tr")].map(row => [...row.children].filter(cell => /^t[hd]$/.test(cell.localName))
      .map(cell => line(inline(cell)).replace(/\n/g, " ").replace(/\|/g, "\\|")));
    const width = Math.max(0, ...rows.map(row => row.length));
    if (!width) return "";
    const pad = row => [...row, ...Array(width - row.length).fill("")];
    return [`| ${pad(rows[0]).join(" | ")} |`, `| ${Array(width).fill("---").join(" | ")} |`, ...rows.slice(1).map(row => `| ${pad(row).join(" | ")} |`)].join("\n");
  }
  function blocks(node) {
    let run = "";
    const flush = () => { const words = line(run).replace(/\n/g, " "); if (words) out.push(words); run = ""; };
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { run += space(child.data); continue; }
      if (child.nodeType !== 1 || SKIP.has(child.localName)) continue;
      const tag = child.localName;
      if (!BLOCKS.has(tag)) { run += child.localName === "br" ? "\n" : inline({ childNodes: [child] }); continue; }
      flush();
      if (/^h[1-6]$/.test(tag)) { const words = line(inline(child)).replace(/\n/g, " "); if (words) out.push(`${"#".repeat(Number(tag[1]))} ${words}`); }
      else if (tag === "ul" || tag === "ol") { const lines = []; list(child, 0, lines); if (lines.length) out.push(lines.join("\n")); }
      else if (tag === "blockquote") { const words = line(inline(child)); if (words) out.push(words.split("\n").map(text => `> ${text}`).join("\n")); }
      else if (tag === "pre") {
        const code = child.textContent.replace(/\n$/, "");
        const language = /(?:^|\s)(?:language|lang)-([\w+-]{1,40})/.exec(`${child.className} ${child.querySelector("code")?.className ?? ""}`)?.[1] ?? "";
        if (code.trim()) out.push(["```" + language.toLowerCase(), code.replace(/```/g, "ˋˋˋ"), "```"].join("\n"));
      } else if (tag === "table") { const text = table(child); if (text) out.push(text); }
      else if (tag === "hr") out.push("---");
      else blocks(child);
    }
    flush();
  }
  blocks(root);
  return out.join("\n\n").trim();
}

/** Whether Markdown carries structure or formatting a plain quote would lose. */
const formatted = markdown => /^(?:#{1,6} |[-*] |\d+\. |\| |```|---$)/m.test(markdown) || /\*\*|\*[^*\s]|~~|`|\]\(https?:/.test(markdown);

/** What the page can tell about itself (selection with its HTML, the
 * article, its description). Pages that can't answer get title and URL. */
async function pageFacts(browser, { article = false } = {}) {
  const url = browser?.currentURI?.spec ?? "";
  const facts = { url, title: String(browser?.contentTitle || browser?.currentURI?.host || "").slice(0, 200) };
  const actor = browser?.browsingContext?.currentWindowGlobal?.getActor?.("LimaPage");
  if (!actor || !isWeb(url)) return facts;
  try { return { ...facts, ...(await actor.sendQuery("notebook:capture", { url, article })) }; }
  catch (error) { log(`page facts: ${error}`); return facts; }
}

function parseHTML(win, html) {
  return new win.DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
}

/** Where a capture came from, in one quiet line under its link: the site,
 * who wrote it, when it was published and when you saved it. */
export function sourceLine(facts, now = new Date()) {
  const day = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  };
  const site = String(facts.site || "").trim() || hostOf(facts.url);
  const parts = [site, facts.author ? `by ${String(facts.author).replace(/^@/, "")}` : null,
    facts.published && day(facts.published) ? `published ${day(facts.published)}` : null, `saved ${day(now)}`]
    .filter(Boolean).map(part => part.replace(/[*_`[\]]/g, ""));
  return `*${parts.join(" · ")}*`;
}

/** The note a capture makes: { title, markdown }. */
export function captureMarkdown(win, facts, selectionText = "") {
  const pages = facts.pdfPages ? `#page=${String(facts.pdfPages).split("–")[0]}` : "";
  const source = `${markdownURL(facts.url + (pages && !facts.url.includes("#") ? pages : ""))}\n\n${sourceLine(facts)}`;
  const text = String(selectionText || facts.selectionText || "").trim().slice(0, 40000);
  if (text) {
    const rich = facts.selectionHTML && !facts.pdfPages ? htmlToMarkdown(parseHTML(win, facts.selectionHTML)) : "";
    const quote = text.split("\n").map(part => `> ${part}`).join("\n");
    // A PDF's passage says which page it's on.
    const body = rich && formatted(rich) ? rich : facts.pdfPages ? `${quote}\n>\n> — p. ${facts.pdfPages}` : quote;
    return { title: facts.title || "Selection", markdown: `${body}\n\n${source}` };
  }
  if (facts.article?.html) {
    const body = htmlToMarkdown(parseHTML(win, facts.article.html)).slice(0, 190000);
    if (body) return { title: facts.article.title || facts.title, markdown: `${body}\n\n${source}` };
  }
  if (facts.article?.text) return { title: facts.article.title || facts.title, markdown: `${facts.article.text}\n\n${source}` };
  return { title: facts.title || hostOf(facts.url), markdown: [facts.title, facts.description, source].filter(Boolean).join("\n\n") };
}

const hostOf = url => { try { return new URL(url).hostname; } catch { return "Saved page"; } };

/** ⌥⌘S: what you selected, or the page (as an article when it reads as one),
 * an image tab or a PDF, saved to the Notebook. */
export async function capturePage(win, { append = false } = {}) {
  const browser = win.gBrowser.selectedBrowser;
  const url = browser?.currentURI?.spec ?? "";
  if (!isWeb(url) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    lazy.showSidebarNotice(win, { title: "Only web pages can be saved to the Notebook", tone: "ask" });
    return null;
  }
  const type = browser.documentContentType ?? "";
  const title = String(browser.contentTitle || hostOf(url)).slice(0, 200);
  if (type === "application/pdf" || /\.pdf(?:[?#]|$)/i.test(url) && !type.startsWith("text/")) {
    // A passage selected in the PDF is saved with its page number.
    const facts = await pageFacts(browser);
    if (String(facts.selectionText ?? "").trim()) {
      const note = captureMarkdown(win, { ...facts, title: facts.title || title });
      return saveCapture(win, browser, note.title, note.markdown, { append });
    }
    return capturePDF(win, browser, { url, title }, { append });
  }
  if (type.startsWith("image/")) return captureImage(win, browser, { url, title }, url, { append });
  // Reader mode decides what reads as an article (the reader-view button).
  const facts = await pageFacts(browser, { article: !!browser.isArticle });
  const note = captureMarkdown(win, facts);
  return saveCapture(win, browser, note.title, note.markdown, { append });
}

/** The page menu's Save to Notebook (and Append to Note…): the image, the
 * PDF, the selection or the page you right-clicked. */
export async function captureFromMenu(win, { browser, selection = "", image = null, pdf = false, article = false, append = false }) {
  const url = browser?.currentURI?.spec ?? "";
  if (!isWeb(url) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
  const page = { url, title: String(browser?.contentTitle || browser?.currentURI?.host || "").slice(0, 200) };
  if (image) return captureImage(win, browser, page, image, { append });
  if (pdf && !selection) return capturePDF(win, browser, page, { append });
  if (pdf && selection) {
    const facts = await pageFacts(browser);
    const note = captureMarkdown(win, { ...page, ...facts, title: facts.title || page.title }, selection);
    return saveCapture(win, browser, note.title, note.markdown, { append });
  }
  const facts = selection || article ? await pageFacts(browser, { article: article && !selection }) : page;
  if (article && !selection && !facts.article) throw new Error("This page has no readable article.");
  const note = captureMarkdown(win, { ...page, ...facts, title: facts.title || page.title }, selection);
  return saveCapture(win, browser, note.title, note.markdown, { append });
}

async function captureImage(win, browser, page, source, options) {
  if (!isWeb(source)) return null;
  const image = await lazy.LimaBridge.request("notes.image.add", { source, alt: page.title });
  const markdown = [image.markdown, markdownURL(source), source !== page.url && markdownURL(page.url)].filter(Boolean).join("\n\n");
  return saveCapture(win, browser, page.title || "Saved image", markdown, options);
}

async function capturePDF(win, browser, page, options) {
  const file = await lazy.LimaBridge.request("notes.attachment.capturePDF", { url: page.url });
  const label = (page.title || "Document").replace(/[[\]\r\n]+/g, " ").slice(0, 100).trim() || "Document";
  return saveCapture(win, browser, label, `[${label}](lima-attachment:${file.id}.pdf)\n\n${markdownURL(page.url)}`, options);
}

/** The words of a capture, without its source lines, for spotting one
 * that's already saved. */
export function captureBody(markdown) {
  return String(markdown ?? "").split("\n")
    .filter(line => !/^<https?:[^>]*>$/.test(line.trim()) && !/^\*[^*]+· saved [^*]+\*$/.test(line.trim()))
    .join("\n").replace(/\s+/g, " ").trim();
}

/** A note that already holds this capture (same page, same words), or null. */
async function alreadySaved(browser, markdown) {
  const url = browser?.currentURI?.spec ?? "";
  const body = captureBody(markdown);
  if (!/^https?:/.test(url) || body.length < 8) return null;
  const candidates = await lazy.LimaBridge.request("notes.forURL", { url }).catch(() => []);
  for (const candidate of candidates ?? []) {
    const note = await lazy.LimaBridge.request("notes.get", { id: candidate.id }).catch(() => null);
    if (note && !note.trashedAt && captureBody(note.markdown).includes(body)) return note;
  }
  return null;
}

/** Saves into a new note in the Notebook, or appends to one you pick. */
export async function saveCapture(win, browser, title, markdown, { append = false } = {}) {
  // The same thing saved from the same page before: say so instead of a copy.
  const existing = await alreadySaved(browser, markdown);
  if (existing) {
    const again = await lazy.ask(win, { title: "Already in your Notebook", detail: `It's in “${existing.title}”.`, confirm: "Save Again" });
    if (!again) {
      lazy.showSidebarNotice(win, { title: "Kept the one you have", detail: existing.title,
        actions: [["Open Note", () => lazy.LimaTabs.openOrFocus(win, noteURL(existing.id))]] });
      return existing;
    }
  }
  if (append) {
    const notes = (await lazy.LimaBridge.request("notes.list")).filter(note => note.kind === "classic" && !note.trashed && !note.archived && !note.secured);
    if (!notes.length) { lazy.showSidebarNotice(win, { title: "No notes to append to" }); return null; }
    const id = await chooseNote(win, notes);
    if (!id) return null;
    rememberAppend(id);
    const note = await lazy.LimaBridge.request("notes.get", { id });
    const updated = [note.markdown.replace(/\s+$/, ""), markdown].filter(Boolean).join("\n\n");
    const saved = await lazy.LimaBridge.request("notes.apply", { id: note.id, baseRevision: note.revision, author: "user",
      edits: [{ setMarkdown: { _0: updated } }] });
    captured(win, browser, saved, "Added to Notebook");
    return saved;
  }
  const note = await lazy.LimaNotesBookmarks.createNote({ title: String(title || "Saved").slice(0, 120), kind: "classic", markdown });
  captured(win, browser, note, "Saved to Notebook");
  return note;
}

function captured(win, browser, note, title) {
  playCapture(win, browser).catch(error => log(`capture motion: ${error}`));
  lazy.showSidebarNotice(win, { title, detail: note.title,
    actions: [["Open Note", () => lazy.LimaTabs.openOrFocus(win, noteURL(note.id))]] });
}

/* A small picture of the page travels to the Notes button, which pulses
 * once in the accent. Under Reduce Motion nothing travels; the button's
 * pulse is a plain fade. */
export async function playCapture(win, browser) {
  const doc = win.document;
  const button = doc.getElementById("lima-notes-shortcut");
  const target = button?.isConnected && button.getBoundingClientRect();
  const visible = target && target.width > 0 && target.height > 0;
  const still = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (visible && !still && browser?.browsingContext?.currentWindowGlobal) {
    const frame = browser.getBoundingClientRect();
    let bitmap = null;
    try { bitmap = await browser.browsingContext.currentWindowGlobal.drawSnapshot(null, 0.25, "white"); } catch {}
    if (bitmap && !win.closed) {
      const width = 168;
      const height = Math.round(width * Math.min(1.2, bitmap.height / Math.max(1, bitmap.width)));
      const canvas = doc.createElementNS(HTML, "canvas");
      canvas.className = "lima-capture-thumb";
      canvas.setAttribute("aria-hidden", "true");
      canvas.width = width * win.devicePixelRatio;
      canvas.height = height * win.devicePixelRatio;
      canvas.getContext("2d").drawImage(bitmap, 0, 0, bitmap.width, Math.min(bitmap.height, bitmap.width * height / width), 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      const left = frame.left + frame.width / 2 - width / 2;
      const top = frame.top + frame.height / 2 - height / 2;
      Object.assign(canvas.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      doc.documentElement.append(canvas);
      const dx = target.left + target.width / 2 - (left + width / 2);
      const dy = target.top + target.height / 2 - (top + height / 2);
      const travel = canvas.animate([
        { translate: "0 0", scale: "1", opacity: 1 },
        { translate: `${dx}px ${dy}px`, scale: "0.12", opacity: 0.4 },
      ], { duration: MOTION.gather + 160, easing: SETTLE, fill: "forwards" });
      await travel.finished.catch(() => {});
      canvas.remove();
    }
  }
  if (visible) {
    button.animate(still
      ? [{ opacity: 1 }, { opacity: 0.5 }, { opacity: 1 }]
      : [{ scale: "1", boxShadow: "0 0 0 0 transparent" }, { scale: "1.16", boxShadow: "0 0 0 4px var(--lima-signal-fill, rgba(170, 190, 80, .35))", offset: 0.4 },
        { scale: "1", boxShadow: "0 0 0 0 transparent" }],
    { duration: MOTION.return + 80, easing: SETTLE });
  }
}

/** A small searchable list of notes; resolves to the chosen id or null. */
export function chooseNote(win, notes) {
  const card = lazy.sidebarCard(win, { label: "Append to Note" });
  if (!card) return Promise.resolve(null);
  const doc = win.document;
  const el = (tag, props = {}, ...children) => {
    const node = doc.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "text") node.textContent = value;
      else if (key === "class") node.className = value;
      else node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.filter(Boolean));
    return node;
  };
  const input = el("input", { type: "search", placeholder: "Find a note", "aria-label": "Find a note", autocomplete: "off",
    "aria-controls": "lima-note-choices", "aria-autocomplete": "list" });
  const list = el("div", { class: "lima-note-choices", id: "lima-note-choices", role: "listbox", "aria-label": "Notes" });
  // Notes you added to lately come first, then the latest edited.
  const recent = appendRecent();
  const rank = note => { const at = recent.indexOf(note.id); return at === -1 ? Infinity : at; };
  const sorted = [...notes].sort((a, b) => rank(a) - rank(b) || (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0));
  let shown = [];
  let index = 0;
  return new Promise(resolve => {
    const pick = id => { resolve(id); card.close(); };
    const highlight = next => {
      index = Math.max(0, Math.min(shown.length - 1, next));
      [...list.children].forEach((node, at) => node.setAttribute("aria-selected", String(at === index)));
      const current = list.children[index];
      if (current) { input.setAttribute("aria-activedescendant", current.id); current.scrollIntoView({ block: "nearest" }); }
    };
    const paint = () => {
      const query = input.value.trim().toLowerCase();
      // Titles that start with what you type, then titles and text that contain it.
      const score = note => {
        const title = (note.title ?? "").toLowerCase();
        return title.startsWith(query) ? 0 : title.includes(query) ? 1 : (note.excerpt ?? "").toLowerCase().includes(query) ? 2 : -1;
      };
      shown = (query ? sorted.map(note => [score(note), note]).filter(([value]) => value >= 0).sort((a, b) => a[0] - b[0]).map(([, note]) => note) : sorted).slice(0, 8);
      list.replaceChildren(...shown.map((note, at) => {
        const row = el("button", { type: "button", role: "option", id: `lima-note-choice-${at}`, class: "lima-note-choice", title: note.excerpt ?? "" },
          el("span", { text: note.title || "Untitled" }), !query && recent.includes(note.id) ? el("small", { class: "lima-note-choice-recent", text: "Recent" }) : null);
        row.addEventListener("click", () => pick(note.id));
        return row;
      }));
      if (!shown.length) list.append(el("p", { class: "lima-note-choices-empty", text: "No notes match" }));
      highlight(0);
    };
    input.addEventListener("input", paint);
    input.addEventListener("keydown", event => {
      if (event.isComposing) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); highlight(index + (event.key === "ArrowDown" ? 1 : -1)); }
      else if (event.key === "Enter") { event.preventDefault(); if (shown[index]) pick(shown[index].id); }
      else if (event.key === "Escape") { event.preventDefault(); card.close(); }
    });
    card.paint(el("strong", { text: "Append to Note" }), input, list);
    card.closed.then(() => resolve(null));
    card.popIn();
    paint();
    input.focus();
  });
}

function appendRecent() {
  try { const list = JSON.parse(Services.prefs.getStringPref(APPEND_RECENT, "[]")); return Array.isArray(list) ? list.filter(id => typeof id === "string") : []; } catch { return []; }
}
function rememberAppend(id) {
  Services.prefs.setStringPref(APPEND_RECENT, JSON.stringify([id, ...appendRecent().filter(entry => entry !== id)].slice(0, 5)));
}

let summonsHeard = false;
/** Quick Note from any app (Settings → Shortcuts, off until you pick
 * keys): you pressed it, so Lima has come forward; the note opens in the
 * front window. */
export function listenForQuickNoteShortcut() {
  if (summonsHeard) return;
  summonsHeard = true;
  lazy.LimaBridge.onEvent(message => {
    if (message?.event !== "ui.quickNote") return;
    const win = lazy.BrowserWindowTracker.getTopWindow({ private: false });
    if (win) LimaNotebook.quickNote(win, { summoned: true }).catch(error => log(`quick note: ${error}`));
  });
}

// MARK: Quick Note and Today's Note

export const LimaNotebook = {
  listenForQuickNoteShortcut,
  splitBeside,
  capturePage,
  captureFromMenu,
  saveCapture,
  chooseNote,

  /** ⌥⌘N: a blank note with the cursor ready. Beside the web page you're
   * reading when the setting is on; in a tab of its own when the current
   * tab is a note or already split. */
  async quickNote(win, { summoned = false } = {}) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
    const current = win.gBrowser.selectedTab;
    const place = await pagePref(QUICK_NOTE_PLACE, "") || ((await pagePref(QUICK_NOTE_BESIDE, "on")) === "off" ? "tab" : "beside");
    // A small floating window (Mini Lima, pinned above other apps).
    if (place === "window" || (summoned && place !== "tab")) {
      const note = await lazy.LimaNotesBookmarks.createNote({ kind: "classic" });
      const mini = await lazy.LimaMini.open(noteURL(note.id), { triggeringPrincipal: system(), pinned: place === "window" });
      if (mini) return note;
      win.gBrowser.selectedTab = win.gBrowser.addTab(noteURL(note.id), { triggeringPrincipal: system() });
      return note;
    }
    const beside = place === "beside" && isWeb(tabURL(current)) && !inSplit(current) && !current.pinned && !current.hasAttribute("zen-essential");
    const note = await lazy.LimaNotesBookmarks.createNote({ kind: "classic" });
    const tab = win.gBrowser.addTab(noteURL(note.id), { triggeringPrincipal: system(), inBackground: beside });
    if (current.group?.isZenFolder && beside) { try { current.group.addTabs([tab]); } catch {} }
    if (!beside || !splitBeside(win, current, tab)) win.gBrowser.selectedTab = tab;
    // The cursor goes to the note (the page focuses its editor once shown).
    tab.linkedBrowser.focus();
    return note;
  },

  /** Today's note: opened if it exists, otherwise made from the template. */
  async openToday(win, now = new Date(), { replace = null } = {}) {
    const template = await pagePref(DAILY_TEMPLATE, "");
    const { title, markdown } = dailyNote(template, now);
    // A note with today's title that Lima made as a daily note (tagged so).
    let id = null;
    for (const row of (await lazy.LimaBridge.request("notes.list")).filter(note => !note.trashed && note.kind === "classic" && note.title === title)) {
      const note = await lazy.LimaBridge.request("notes.get", { id: row.id }).catch(() => null);
      if (note?.tags?.includes("daily")) { id = note.id; break; }
    }
    if (!id) {
      const note = await lazy.LimaNotesBookmarks.createNote({ title, kind: "classic", markdown });
      id = note.id;
      try {
        const saved = await lazy.LimaBridge.request("notes.get", { id });
        await lazy.LimaBridge.request("notes.apply", { id, baseRevision: saved.revision, author: "user",
          edits: [{ setTags: { _0: [...new Set([...(saved.tags ?? []), "daily"])] } }] });
      } catch (error) { log(`daily tag: ${error}`); }
    }
    // Stepping from a daily note reuses its tab.
    if (replace && !replace.closing) replace.linkedBrowser.fixupAndLoadURIString(noteURL(id), { triggeringPrincipal: system() });
    else lazy.LimaTabs.openOrFocus(win, noteURL(id));
    return id;
  },

  /** A note page asked for something done to its own tab. */
  async fromPage(win, browser, details = {}) {
    const { action, title } = details;
    const tab = browser && win.gBrowser.getTabForBrowser(browser);
    if (!tab || !tabURL(tab).startsWith(NOTE_PREFIX)) throw new Error("This only works in a note.");
    if (action === "pin") {
      if (!tab.pinned) win.gBrowser.pinTab(tab);
      return { pinned: true };
    }
    if (action === "pdf") return exportPDF(browser, title);
    // macOS Share (the share sheet): the note as a PDF, offered to AirDrop,
    // Messages, Mail and Notes by the system's own picker, beside the button.
    if (action === "share") return shareThroughMac(win, browser, title, details.rect);
    // A daily note steps a day back or forward (0 is today).
    if (action === "daily") {
      const offset = Math.max(-366, Math.min(366, Number(details.offset) || 0));
      const from = offset ? dailyDate(String(title ?? "")) ?? new Date() : new Date();
      const id = await this.openToday(win, offset ? shiftDay(from, offset) : new Date(), { replace: tab });
      return { id };
    }
    // The note's web links, opened together as a temporary group.
    if (action === "openLinks") {
      const urls = (Array.isArray(details.urls) ? details.urls : []).filter(url => /^https?:\/\//.test(url)).slice(0, 40);
      if (!urls.length) return { opened: 0 };
      const principal = Services.scriptSecurityManager.createNullPrincipal({});
      const tabs = urls.map(url => win.gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true }));
      try { win.gBrowser.addTabGroup(tabs, { label: String(details.title || "Note links").slice(0, 60), color: "gray", insertBefore: tabs[0] }); } catch (error) { log(`link group: ${error}`); }
      win.gBrowser.selectedTab = tabs[0];
      return { opened: tabs.length };
    }
    throw new Error("Unknown Notebook request.");
  },

  async retire(win) {
    let id;
    try { id = JSON.parse(Services.prefs.getStringPref("lima.notebook.sidebar", "{}")).folder; } catch {}
    const root = win.document.querySelector("zen-folder[lima-notebook]") ?? (id && win.document.getElementById(id));
    if (!root?.isZenFolder) return;
    root.setAttribute("lima-notebook", "true");
    const tabs = () => root.allItemsRecursive.filter(item => item.localName === "tab" && !item.hasAttribute("zen-empty-tab"));
    for (const tab of tabs()) {
      if (!tab.selected && tab.hasAttribute("pending") && tabURL(tab)?.startsWith("about:lima?note=")) {
        win.gBrowser.removeTab(tab, { animate: false });
      } else {
        let group = tab.group;
        while (group?.isZenFolder && root.contains(tab)) {
          win.gBrowser.ungroupTab(tab);
          if (tab.group === group) break;
          group = tab.group;
        }
      }
    }
    if (!tabs().length) {
      await root.delete();
      Services.prefs.clearUserPref("lima.notebook.sidebar");
    }
  },
};

/** The note as a PDF in a folder of Lima's own in the Mac's temporary
 * folder (emptied each time), handed to the macOS Share menu anchored where
 * the sheet's Share button was. The system picker sends it on; Lima sends
 * nothing anywhere itself. */
async function shareThroughMac(win, browser, title, rect = {}) {
  const service = Cc["@mozilla.org/widget/macsharingservice;1"]?.getService(Ci.nsIMacSharingService);
  if (!service?.shareUrlWithPicker) throw new Error("The macOS Share menu isn't available here.");
  const folder = PathUtils.join(PathUtils.tempDir, "lima-share");
  await IOUtils.remove(folder, { recursive: true, ignoreAbsent: true }).catch(() => {});
  await IOUtils.makeDirectory(folder, { ignoreExisting: true });
  const { path, name } = await exportPDF(browser, title, folder);
  const doc = win.document;
  const box = browser.getBoundingClientRect();
  const anchor = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
  const number = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  Object.assign(anchor.style, { position: "fixed", pointerEvents: "none", opacity: "0",
    left: `${box.left + number(rect.left, box.width / 2)}px`, top: `${box.top + number(rect.top, box.height / 2)}px`,
    width: `${Math.max(1, number(rect.width, 1))}px`, height: `${Math.max(1, number(rect.height, 1))}px` });
  (doc.getElementById("browser") ?? doc.documentElement).append(anchor);
  try {
    service.shareUrlWithPicker(anchor, [PathUtils.toFileURI(path)], [name], String(title || "Untitled"), [], null);
  } finally { win.setTimeout(() => anchor.remove(), 1500); }
  return { name };
}

/** The note as a PDF in Downloads (or `into`), printed from its own page
 * (the toolbar and other controls are left out by the page's print style). */
async function exportPDF(browser, title, into = null) {
  const folder = into ?? await lazy.Downloads.getPreferredDownloadsDirectory();
  const base = String(title || "Untitled").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").trim().slice(0, 100) || "Untitled";
  let name = `${base}.pdf`;
  for (let n = 2; await IOUtils.exists(PathUtils.join(folder, name)) && n < 100; n++) name = `${base} ${n}.pdf`;
  const path = PathUtils.join(folder, name);
  const service = Cc["@mozilla.org/gfx/printsettings-service;1"].getService(Ci.nsIPrintSettingsService);
  const settings = service.createNewPrintSettings();
  settings.printSilent = true;
  settings.outputDestination = Ci.nsIPrintSettings.kOutputDestinationFile;
  settings.outputFormat = Ci.nsIPrintSettings.kOutputFormatPDF;
  settings.toFileName = path;
  settings.printBGColors = false;
  settings.printBGImages = false;
  for (const part of ["headerStrLeft", "headerStrCenter", "headerStrRight", "footerStrLeft", "footerStrCenter", "footerStrRight"]) settings[part] = "";
  await browser.browsingContext.print(settings);
  return { name, path };
}
