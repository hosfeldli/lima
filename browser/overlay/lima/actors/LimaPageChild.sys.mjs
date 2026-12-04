const recipes = () => ChromeUtils.importESModule("resource://lima/ui/recipe-detect.sys.mjs");
const anchors = () => ChromeUtils.importESModule("resource://lima/ui/web-anchor.sys.mjs");

/* Web highlights: the page's text as one string (text nodes in order,
 * outside scripts and styles), so a passage has stable offsets to anchor. */
const SKIP_TEXT = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA"]);
function textModel(doc) {
  const nodes = [];
  let text = "";
  if (!doc.body) return { text, nodes };
  const walker = doc.createTreeWalker(doc.body, 4 /* SHOW_TEXT */, {
    acceptNode: node => SKIP_TEXT.has(node.parentNode?.nodeName) ? 2 /* REJECT */ : 1,
  });
  for (let node = walker.nextNode(); node && text.length < 3_000_000; node = walker.nextNode()) {
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  return { text, nodes };
}
function offsetIn(model, container, offset) {
  if (container.nodeType === 3) {
    const entry = model.nodes.find(item => item.node === container);
    return entry ? entry.start + offset : null;
  }
  // A boundary between elements: the first text after it.
  const after = container.childNodes[offset] ?? null;
  for (const item of model.nodes) {
    if (!after) { if (container.contains(item.node) || container.compareDocumentPosition(item.node) & 4) return item.start; continue; }
    if (after === item.node || after.contains(item.node) || after.compareDocumentPosition(item.node) & 4) return item.start;
  }
  return model.text.length;
}
function rangeIn(doc, model, start, end) {
  const locate = at => {
    let low = 0, high = model.nodes.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (model.nodes[mid].start <= at) low = mid; else high = mid - 1;
    }
    const entry = model.nodes[low];
    return entry ? [entry.node, Math.min(entry.node.data.length, at - entry.start)] : null;
  };
  const a = locate(start), b = locate(end);
  if (!a || !b) return null;
  const range = doc.createRange();
  range.setStart(...a);
  range.setEnd(...b);
  return range;
}
const HIGHLIGHT_STYLE = "data:text/css," + encodeURIComponent(
  "::highlight(lima-highlight){background-color:rgba(203,224,110,.55);color:inherit}" +
  "::highlight(lima-highlight-note){background-color:rgba(203,224,110,.55);color:inherit;text-decoration:underline dotted rgba(110,140,30,.9);text-decoration-thickness:2px}" +
  "::highlight(lima-highlight-yellow){background-color:rgba(255,224,102,.55);color:inherit}" +
  "::highlight(lima-highlight-blue){background-color:rgba(130,190,255,.45);color:inherit}" +
  "::highlight(lima-highlight-pink){background-color:rgba(255,150,200,.45);color:inherit}");

/* The recipe on the page (its structured data, or its own Ingredients and
 * Method sections), read only when you ask to save it. */
function recipeData(doc) {
  if (!/^https?:$/.test(doc.location.protocol)) return null;
  return recipes().detectRecipe(doc, { url: doc.location.href });
}

/* Parent-initiated requests about the visible page: recipe data, the palette's
 * context, a saved article or selection, and pages an app may read. */
export class LimaPageChild extends JSWindowActorChild {
  handleEvent(event) {
    // A site with separate light and dark icons: the tab shows the one for Lima's theme.
    // Where you got to in a long page, kept for Continue Reading (LimaReading).
    if (event.type === "pagehide") {
      if (!this.browsingContext.parent) this.#reportProgress();
      return;
    }
    if (event.type === "pageshow") {
      if (!this.browsingContext.parent) {
        // Highlights you made on this page come back (asked only when there are some).
        try {
          const key = anchors().pageKey(this.document.location.href);
          const pages = Services.cpmm.sharedData.get("lima.highlightPages");
          if (key && !this.browsingContext.usePrivateBrowsing && pages?.includes?.(key)) this.sendAsyncMessage("highlights:want", { page: key });
        } catch {}
        this.#offerResume(event.persisted);
        // A recipe page offers Save Recipe in its menu (a quick look, no parsing).
        try { if (recipes().recipeHint(this.document)) this.sendAsyncMessage("recipe:found", { url: this.document.location.href }); } catch {}
        const icons = pageIcons(this.document);
        if (icons.some(icon => /prefers-color-scheme/i.test(icon.media))) {
          try { this.sendAsyncMessage("icons:themed", icons); } catch {}
        }
      }
      return;
    }
    // The one-time ⌥⌘S tip (LimaTips) waits for your first copy from a page.
    if (event.type !== "copy") return;
    if (!this.browsingContext.parent && Services.cpmm.sharedData.get("lima.tips.copyPending")) {
      try { this.sendAsyncMessage("tips:copied"); } catch {}
    }
  }

  receiveMessage({ name, data }) {
    if (name === "essentialStatus") return essentialStatus(this.document, data);
    if (name === "recipe") return recipeData(this.document);
    if (name === "icons") return pageIcons(this.document);
    if (name === "notebook:article") return this.#article(data.url);
    if (name === "notebook:selection") return String(this.contentWindow?.getSelection?.() ?? "").slice(0, 40000);
    if (name === "notebook:capture") return this.#capture(data);
    if (name === "reading:offline") return this.#offlineCopy(data.url);
    if (name === "highlights:create") return this.#createHighlight();
    if (name === "highlights:apply") return this.#paintHighlights(data?.highlights ?? []);
    if (name === "palette:context") return paletteContext(this.contentWindow);
    if (name === "mcp:read") return this.#read(data);
    // Capture Full Page: how big the whole page is, in CSS pixels.
    if (name === "page:size") {
      const root = this.document.documentElement, body = this.document.body;
      return { width: Math.max(root?.scrollWidth ?? 0, body?.scrollWidth ?? 0, this.contentWindow.innerWidth),
               height: Math.max(root?.scrollHeight ?? 0, body?.scrollHeight ?? 0, this.contentWindow.innerHeight) };
    }
    // Cleanup's duplicates: the address the page names for itself and a
    // fingerprint of its article's words, worked out only when asked.
    if (name === "page:identity") return this.#identity();
    if (name === "reading:position") return this.#position();
    if (name === "reading:outline") return headingsOf(this.document).map((heading, index) => ({ ...heading, index }));
    if (name === "reading:heading") return this.#scrollToHeading(data);
    if (name === "reading:scroll") return this.#scrollTo(data);
    if (name === "reading:links") return selectionLinks(this.contentWindow);
    if (name === "reading:speak") return this.#speak(data);
    if (name === "reading:stop") { this.contentWindow?.speechSynthesis?.cancel(); return true; }
    if (name === "reading:speaking") return !!this.contentWindow?.speechSynthesis?.speaking;
    throw new Error("Unknown page request.");
  }

  #identity() {
    const doc = this.document;
    if (!doc?.body || !/^https?:$/.test(doc.location.protocol)) return null;
    const attr = (selector, name) => doc.querySelector(selector)?.getAttribute(name)?.trim().slice(0, 2000) ?? "";
    const main = doc.querySelector("article") ?? doc.querySelector("main, [role=main]") ?? doc.body;
    const text = String(main.innerText ?? main.textContent ?? "").slice(0, 60_000);
    const { simhash } = ChromeUtils.importESModule("resource://lima/ui/page-identity.sys.mjs");
    return { url: doc.location.href, canonical: attr("link[rel~='canonical' i][href]", "href"),
      ogURL: attr("meta[property='og:url' i][content]", "content"), fingerprint: simhash(text), textLength: text.length };
  }

  #position() {
    const win = this.contentWindow, doc = this.document;
    const scrollHeight = doc?.documentElement?.scrollHeight ?? 0, viewport = win?.innerHeight ?? 0;
    if (!win || !/^https?:/.test(doc.location.href) || scrollHeight < viewport * 3) return null;
    return { url: doc.location.href, title: doc.title, y: win.scrollY, fraction: Math.min(1, (win.scrollY + viewport) / scrollHeight) };
  }

  #reportProgress() {
    const position = this.#position();
    if (position && position.y > 0) try { this.sendAsyncMessage("reading:progress", position); } catch {}
  }

  /** A long page opened fresh (not from the back button, not restored with
   * its scroll position) asks whether you were partway through it. */
  #offerResume(persisted) {
    const win = this.contentWindow;
    if (persisted || !win) return;
    win.setTimeout(() => {
      if (this.document?.location?.href && win.scrollY < 50) {
        const position = this.#position();
        if (position) try { this.sendAsyncMessage("reading:shown", { url: position.url }); } catch {}
      }
    }, 1200);
  }

  #scrollTo({ fraction, y }) {
    const win = this.contentWindow, doc = this.document;
    if (!win) return false;
    const height = doc.documentElement.scrollHeight;
    const top = Number.isFinite(fraction) ? Math.max(0, fraction * height - win.innerHeight) : Math.max(0, y ?? 0);
    win.scrollTo({ top, behavior: win.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    return true;
  }

  #scrollToHeading({ index }) {
    const heading = [...this.document.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter(node => node.textContent.replace(/\s+/g, " ").trim())[index];
    if (!heading) return false;
    const win = this.contentWindow;
    heading.scrollIntoView({ block: "start", behavior: win.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    return true;
  }

  /** Read Aloud with the Mac's voices (the Web Speech API): the selection,
   * or the article as Reader view sees it. */
  async #speak() {
    const win = this.contentWindow, doc = this.document;
    const synth = win?.speechSynthesis;
    if (!synth) throw new Error("Speech isn't available on this page.");
    synth.cancel();
    let text = String(win.getSelection?.() ?? "").trim();
    if (!text) {
      try {
        const { ReaderMode } = ChromeUtils.importESModule("moz-src:///toolkit/components/reader/ReaderMode.sys.mjs");
        const article = await ReaderMode.parseDocument(doc);
        text = article?.textContent?.trim() ?? "";
      } catch {}
    }
    if (!text) text = (doc.body?.innerText ?? "").trim();
    if (!text) throw new Error("There's no text on this page to read.");
    // Short utterances: long ones stop early on some voices.
    const parts = text.replace(/\s+/g, " ").slice(0, 200000).match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
    const chunks = [];
    for (const part of parts) {
      if (chunks.length && (chunks.at(-1) + part).length < 600) chunks[chunks.length - 1] += part;
      else chunks.push(part);
    }
    const lang = doc.documentElement.lang || undefined;
    for (const chunk of chunks) {
      const utterance = new win.SpeechSynthesisUtterance(chunk.trim());
      if (lang) utterance.lang = lang;
      synth.speak(utterance);
    }
    return { chunks: chunks.length, words: text.split(/\s+/).length };
  }

  /** A page's text for an app the user allowed to read this site. Only
   * the page that was allowed: a different address is refused. The article
   * is Reader view's, as light Markdown, with its headings. */
  async #read({ url, part }) {
    const doc = this.document;
    const changed = () => new Error("The page changed before it could be read. Call page_read again.");
    if (!/^https?:/.test(url) || doc.location.href !== url) throw changed();
    if (part === "selection") {
      return { url, title: doc.title, part, headings: [], text: String(this.contentWindow?.getSelection?.() ?? "").trim().slice(0, MAX_READ) };
    }
    if (part === "article") {
      const { ReaderMode } = ChromeUtils.importESModule("moz-src:///toolkit/components/reader/ReaderMode.sys.mjs");
      const article = await ReaderMode.parseDocument(doc).catch(() => null);
      if (this.document !== doc || doc.location.href !== url) throw changed();
      if (article?.content && article.textContent?.trim()) {
        const parsed = new this.contentWindow.DOMParser().parseFromString(article.content, "text/html");
        const text = readableText(parsed.body) || article.textContent.trim();
        return { url, title: article.title || doc.title, byline: article.byline || null, siteName: article.siteName || null,
          part: "article", headings: headingsOf(parsed), text: text.slice(0, MAX_READ) };
      }
    }
    return { url, title: doc.title, part: "text", headings: headingsOf(doc), text: (doc.body?.innerText ?? "").trim().slice(0, MAX_READ) };
  }

  /** The selection as a highlight's selector, or null. */
  #createHighlight() {
    const doc = this.document;
    const selection = this.contentWindow?.getSelection?.();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const model = textModel(doc);
    const start = offsetIn(model, range.startContainer, range.startOffset);
    const end = offsetIn(model, range.endContainer, range.endOffset);
    if (start === null || end === null || end <= start || end - start > 10000) return null;
    const selector = anchors().describe(model.text, start, end);
    if (!selector.exact.trim()) return null;
    selection.removeAllRanges();
    return { page: anchors().pageKey(doc.location.href), title: doc.title, ...selector };
  }

  /** Paints highlights with the CSS Highlight API (the page's DOM is left
   * alone) and reports the ones that couldn't be found. A click on one
   * asks the browser to show its note. */
  #paintHighlights(highlights) {
    const doc = this.document;
    const win = this.contentWindow;
    if (!win?.CSS?.highlights) return { found: [], missing: highlights.map(item => item.id) };
    if (!this.styled) {
      try { win.windowUtils.loadSheetUsingURIString(HIGHLIGHT_STYLE, win.windowUtils.AUTHOR_SHEET); this.styled = true; } catch {}
    }
    const model = textModel(doc);
    const groups = new Map();
    const found = [], missing = [], painted = [];
    for (const item of highlights) {
      const spot = anchors().anchor(model.text, item);
      const range = spot && rangeIn(doc, model, spot.start, spot.end);
      if (!range) { missing.push(item.id); continue; }
      const name = item.note ? "lima-highlight-note" : item.color && item.color !== "lime" ? `lima-highlight-${item.color}` : "lima-highlight";
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(range);
      painted.push({ id: item.id, range });
      found.push({ id: item.id, how: spot.how, start: spot.start, end: spot.end });
    }
    for (const name of ["lima-highlight", "lima-highlight-note", "lima-highlight-yellow", "lima-highlight-blue", "lima-highlight-pink"]) win.CSS.highlights.delete(name);
    for (const [name, ranges] of groups) win.CSS.highlights.set(name, new win.Highlight(...ranges));
    this.painted = painted;
    if (painted.length && !this.listening) {
      this.listening = true;
      win.addEventListener("click", event => {
        if (!this.painted?.length || event.button !== 0 || !win.getSelection()?.isCollapsed) return;
        const caret = doc.caretPositionFromPoint?.(event.clientX, event.clientY);
        if (!caret) return;
        const hit = this.painted.find(({ range }) => range.isPointInRange(caret.offsetNode, caret.offset));
        if (hit) { try { this.sendAsyncMessage("highlights:clicked", { id: hit.id }); } catch {} }
      }, { mozSystemGroup: true });
    }
    return { found, missing };
  }

  /** Save to Notebook: the selection as text and as HTML (links made
   * absolute), the page's description, and its article as HTML when the
   * page reads as one and nothing is selected. */
  async #capture({ url, article = false }) {
    const doc = this.document;
    const win = this.contentWindow;
    if (!/^https?:/.test(url) || doc.location.href !== url) throw new Error("The page changed before it could be saved.");
    const selection = win?.getSelection?.();
    let selectionHTML = "";
    if (selection && !selection.isCollapsed) {
      const holder = doc.createElement("div");
      for (let i = 0; i < selection.rangeCount; i++) holder.append(selection.getRangeAt(i).cloneContents());
      for (const link of holder.querySelectorAll("a[href]")) link.setAttribute("href", new URL(link.getAttribute("href"), doc.baseURI).href);
      // Code selected inside a code block keeps being code, with its language.
      const start = selection.getRangeAt(0).commonAncestorContainer;
      const pre = (start.nodeType === 1 ? start : start.parentElement)?.closest?.("pre");
      if (pre && !holder.querySelector("pre")) {
        const wrapper = doc.createElement("pre");
        const owner = pre.closest("[class*='language-'], [class*='lang-'], [data-lang], [data-language], [class*='highlight-source-']");
        const language = codeLanguage(pre) || codeLanguage(owner);
        if (language) wrapper.className = `language-${language}`;
        wrapper.textContent = holder.textContent;
        holder.replaceChildren(wrapper);
      } else {
        for (const block of holder.querySelectorAll("pre")) {
          const language = codeLanguage(block) || codeLanguage(block.closest("[class*='highlight-source-'], [data-lang]"));
          if (language && !/language-/.test(block.className)) block.className += ` language-${language}`;
        }
      }
      selectionHTML = holder.innerHTML.slice(0, 400000);
    }
    const meta = name => doc.querySelector(`meta[name="${name}"], meta[property="${name}"]`)?.getAttribute("content")?.trim() ?? "";
    const result = { title: doc.title, selectionText: String(selection ?? "").slice(0, 40000), selectionHTML,
      description: (meta("description") || meta("og:description")).replace(/\s+/g, " ").slice(0, 600),
      // Where it came from: the site, who wrote it and when.
      site: (meta("og:site_name") || meta("application-name")).slice(0, 120),
      author: (meta("author") || meta("article:author") || meta("twitter:creator") || doc.querySelector("[rel=author], [itemprop=author]")?.textContent?.trim() || "").replace(/\s+/g, " ").slice(0, 120),
      published: (meta("article:published_time") || meta("date") || meta("pubdate") || doc.querySelector("time[datetime]")?.getAttribute("datetime") || "").slice(0, 40) };
    // A PDF in Lima's viewer: the pages the selection is on.
    if (selection && !selection.isCollapsed && doc.getElementById("viewerContainer")) {
      const page = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.(".page[data-page-number]")?.dataset.pageNumber;
      const range = selection.getRangeAt(0);
      const first = page(range.startContainer), last = page(range.endContainer);
      if (first) result.pdfPages = last && last !== first ? `${first}–${last}` : first;
    }
    if (article && !selectionHTML && doc.contentType === "text/html") {
      try {
        const { ReaderMode } = ChromeUtils.importESModule("moz-src:///toolkit/components/reader/ReaderMode.sys.mjs");
        const parsed = await ReaderMode.parseDocument(doc);
        if (this.document === doc && parsed?.textContent?.trim()) {
          result.article = { title: parsed.title || doc.title, html: String(parsed.content ?? "").slice(0, 400000), text: parsed.textContent.trim().slice(0, 40000) };
        }
      } catch {}
    }
    return result;
  }

  /** Read Later's copy for reading offline: the article as Reader view
   * sees it (or the page's main text), with its pictures taken from what
   * the page already loaded (the cache), as data: URIs. */
  async #offlineCopy(url) {
    const doc = this.document;
    const win = this.contentWindow;
    if (!/^https?:/.test(url) || doc.location.href !== url || doc.contentType !== "text/html") return null;
    let html = "", title = doc.title, byline = null, siteName = null;
    try {
      const { ReaderMode } = ChromeUtils.importESModule("moz-src:///toolkit/components/reader/ReaderMode.sys.mjs");
      const article = await ReaderMode.parseDocument(doc);
      if (article?.content && article.textContent?.trim()) {
        html = String(article.content); title = article.title || title; byline = article.byline || null; siteName = article.siteName || null;
      }
    } catch {}
    if (this.document !== doc) return null;
    const holder = new win.DOMParser().parseFromString(html || (doc.querySelector("main, article, [role=main]") ?? doc.body)?.innerHTML || "", "text/html");
    for (const node of holder.querySelectorAll("script, style, iframe, object, embed, form, link, noscript, video, audio")) node.remove();
    for (const node of holder.querySelectorAll("*")) {
      for (const attr of [...node.attributes]) if (/^on/i.test(attr.name) || attr.name === "srcset" || attr.name === "style") node.removeAttribute(attr.name);
    }
    for (const link of holder.querySelectorAll("a[href]")) {
      try { link.setAttribute("href", new URL(link.getAttribute("href"), doc.baseURI).href); } catch { link.removeAttribute("href"); }
    }
    let budget = 12_000_000;
    for (const img of [...holder.querySelectorAll("img")].slice(0, 40)) {
      let source;
      try { source = new URL(img.getAttribute("src") ?? "", doc.baseURI); } catch { img.remove(); continue; }
      if (!/^https?:$/.test(source.protocol)) { if (source.protocol !== "data:") img.remove(); continue; }
      try {
        const response = await win.fetch(source.href, { cache: "force-cache", credentials: "same-origin" });
        const blob = await response.blob();
        if (!response.ok || !/^image\//.test(blob.type) || blob.size > Math.min(3_000_000, budget)) throw new Error("skip");
        budget -= blob.size;
        img.setAttribute("src", await new Promise((resolve, reject) => {
          const reader = new win.FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        }));
      } catch { img.remove(); }
    }
    const text = holder.body.textContent.replace(/\s+/g, " ").trim();
    if (!text) return null;
    return { url, title, byline, siteName, lang: doc.documentElement.lang || null, html: holder.body.innerHTML.slice(0, 20_000_000), words: text.split(" ").length };
  }

  async #article(url) {
    const doc = this.document;
    if (!/^https?:/.test(url) || doc.location.href !== url) throw new Error("The page changed before it could be saved.");
    const { ReaderMode } = ChromeUtils.importESModule("moz-src:///toolkit/components/reader/ReaderMode.sys.mjs");
    const article = await ReaderMode.parseDocument(doc);
    if (this.document !== doc || doc.location.href !== url) throw new Error("The page changed before it could be saved.");
    if (!article?.textContent?.trim()) return null;
    return { title: article.title || doc.title, text: article.textContent.trim().slice(0, 40000) };
  }
}

/** A code block's language from its classes or data attributes. */
function codeLanguage(node) {
  if (!node) return "";
  const text = `${node.className ?? ""} ${node.querySelector?.("code")?.className ?? ""}`;
  const match = /(?:^|\s)(?:language|lang|highlight-source)-([\w+#-]{1,30})/.exec(text);
  return (match?.[1] ?? node.dataset?.lang ?? node.dataset?.language ?? "").toLowerCase().replace(/^(javascript)$/, "js");
}

/** The page's icon links: address, media query and type (for Lima's theme). */
function pageIcons(doc) {
  return [...doc.querySelectorAll('link[rel~="icon" i]')].slice(0, 12).map(link => ({
    href: link.href, media: link.getAttribute("media") ?? "", type: link.getAttribute("type") ?? "",
  })).filter(icon => /^(https?|data):/.test(icon.href));
}

const MAX_READ = 2000000;
const BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,figcaption,dt,dd,td,th";

/** The page's headings in order: the outline page_read returns. */
function headingsOf(doc) {
  return [...doc.querySelectorAll("h1,h2,h3,h4,h5,h6")].slice(0, 200)
    .map(heading => ({ level: Number(heading.localName[1]), text: heading.textContent.replace(/\s+/g, " ").trim().slice(0, 300) }))
    .filter(heading => heading.text);
}

/** An article's blocks as light Markdown: headings, list items, quotes,
 * code and paragraphs. */
function readableText(root) {
  if (!root) return "";
  const blocks = [];
  for (const node of root.querySelectorAll(BLOCKS)) {
    if (node.parentElement?.closest(BLOCKS)) continue;
    const name = node.localName;
    const text = name === "pre" ? node.textContent.replace(/\s+$/, "") : node.textContent.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (/^h[1-6]$/.test(name)) blocks.push(`${"#".repeat(Number(name[1]))} ${text}`);
    else if (name === "li") blocks.push(`- ${text}`);
    else if (name === "blockquote") blocks.push(`> ${text}`);
    else if (name === "pre") blocks.push("```\n" + text + "\n```");
    else blocks.push(text);
  }
  // Consecutive list items stay together.
  return blocks.join("\n\n").replace(/^(- .*)\n\n(?=- )/gm, "$1\n");
}

/** The links inside the selection, for ⌘K → Copy Links in Selection. */
function selectionLinks(win) {
  const selection = win?.getSelection?.();
  if (!selection || selection.isCollapsed) return [];
  const out = [];
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    const root = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    const enclosing = root?.closest?.("a[href]");
    if (enclosing) out.push(enclosing);
    for (const link of root?.querySelectorAll?.("a[href]") ?? []) if (range.intersectsNode(link)) out.push(link);
  }
  return out.slice(0, 1000).map(link => ({ href: link.href, text: link.textContent }));
}

/** What ⌘K ranks commands by: the selected text and the image under the
 * pointer. Read only when the palette opens. */
function paletteContext(win) {
  if (!win) return null;
  const text = String(win.getSelection?.() ?? "").trim().slice(0, 4000);
  const hovered = [...win.document.querySelectorAll(":hover")].at(-1);
  const image = hovered?.localName === "img" ? hovered : hovered?.closest?.("picture")?.querySelector("img") ?? null;
  const source = image?.currentSrc || image?.src || "";
  return { text, image: /^https?:/.test(source) ? source : null };
}

/** The inbox or the next meetings, read by ui/google-readers.sys.mjs. The
 * browser asks only while the Google connection is on (Settings → Integrations). */
function essentialStatus(doc, { origin, service }) {
  if (doc.location.origin !== origin) return null;
  const { GOOGLE_ORIGINS, readCalendar, readMail } = ChromeUtils.importESModule("resource://lima/ui/google-readers.sys.mjs");
  if (origin !== GOOGLE_ORIGINS[service]) return null;
  return service === "mail" ? readMail(doc) : readCalendar(doc);
}
