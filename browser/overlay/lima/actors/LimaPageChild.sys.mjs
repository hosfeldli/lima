/* Recipe data the page publishes for search engines (schema.org JSON-LD,
 * or microdata), read only when you ask to import a recipe. */
function recipeData(doc) {
  if (!/^https?:$/.test(doc.location.protocol)) return null;
  const jsonld = [];
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    const text = script.textContent ?? "";
    if (text.length > 400_000 || !/recipe/i.test(text)) continue;
    try { jsonld.push(JSON.parse(text)); } catch {}
    if (jsonld.length >= 8) break;
  }
  let microdata = null;
  const scope = doc.querySelector('[itemtype*="schema.org/Recipe" i]');
  if (scope) {
    const props = name => [...scope.querySelectorAll(`[itemprop="${name}"]`)];
    const value = node => node?.getAttribute("content") ?? node?.getAttribute("datetime") ?? node?.textContent?.trim() ?? "";
    microdata = {
      "@type": "Recipe", name: value(props("name")[0]), author: value(props("author")[0]),
      recipeYield: value(props("recipeYield")[0]), totalTime: value(props("totalTime")[0]), prepTime: value(props("prepTime")[0]), cookTime: value(props("cookTime")[0]),
      recipeIngredient: [...props("recipeIngredient"), ...props("ingredients")].map(value).slice(0, 80),
      recipeInstructions: props("recipeInstructions").map(value).slice(0, 60),
      image: props("image")[0]?.getAttribute("src") ?? value(props("image")[0]),
    };
  }
  return { url: doc.location.href, title: doc.title, jsonld, microdata };
}

/* Parent-initiated requests about the visible page: recipe data, the palette's
 * context, a saved article or selection, and pages an app may read. */
export class LimaPageChild extends JSWindowActorChild {
  handleEvent(event) {
    // A site with separate light and dark icons: the tab shows the one for Lima's theme.
    if (event.type === "pageshow") {
      if (!this.browsingContext.parent) {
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
    if (name === "palette:context") return paletteContext(this.contentWindow);
    if (name === "mcp:read") return this.#read(data);
    throw new Error("Unknown page request.");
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
      selectionHTML = holder.innerHTML.slice(0, 400000);
    }
    const meta = name => doc.querySelector(`meta[name="${name}"], meta[property="${name}"]`)?.getAttribute("content")?.trim() ?? "";
    const result = { title: doc.title, selectionText: String(selection ?? "").slice(0, 40000), selectionHTML,
      description: (meta("description") || meta("og:description")).replace(/\s+/g, " ").slice(0, 600) };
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
