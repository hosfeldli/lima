/* A Markdown file on the web, shown formatted (Gecko shows its source): a
 * View / Source switch at the top, and the formatted page beside Gecko's own
 * <pre>, which stays as it was. Everything is made as elements from
 * ui/markdown-page.sys.mjs's blocks, so the file's own HTML and scripts
 * never run, and links and pictures only go to web addresses. */
import { isMarkdownPage, MARKDOWN_LIMIT, markdownBlocks, markdownHref } from "resource://lima-ui/markdown-page.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const SHEETS = ["resource://lima-ui/theme.css", "resource://lima-ui/markdown-page.css"];
const TAGS = { strong: "strong", em: "em", strike: "s", link: "a" };

export class LimaMarkdownChild extends JSWindowActorChild {
  handleEvent(event) {
    const doc = this.document;
    if (event.target !== doc || this.browsingContext.parent || !isMarkdownPage(doc.documentURI, doc.contentType)) return;
    this.dress(doc);
  }

  el(tag, props = {}, ...children) {
    const node = this.document.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "text") node.textContent = value; else node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.flat());
    return node;
  }

  dress(doc) {
    const source = doc.querySelector("body > pre");
    if (!source || doc.getElementById("lima-markdown") || source.textContent.length > MARKDOWN_LIMIT) return;
    const utils = this.contentWindow.windowUtils;
    for (const sheet of SHEETS) utils.loadSheetUsingURIString(sheet, utils.AUTHOR_SHEET);
    const root = doc.documentElement;
    // The mark theme.css gives its tokens to.
    root.setAttribute("data-lima-page", "markdown");
    root.setAttribute("lima-markdown", "");
    const dark = this.contentWindow.matchMedia("(prefers-color-scheme: dark)");
    const theme = () => { if (dark.matches) root.setAttribute("lima-theme", "dark"); else root.removeAttribute("lima-theme"); };
    theme();
    dark.addEventListener("change", theme);

    const page = this.el("main", { id: "lima-markdown" }, this.blocks(markdownBlocks(source.textContent)));
    const buttons = ["View", "Source"].map(name => this.el("button", { type: "button", text: name }));
    const show = name => {
      page.hidden = name !== "View";
      source.hidden = name === "View";
      for (const button of buttons) button.setAttribute("aria-pressed", String(button.textContent === name));
    };
    for (const button of buttons) button.addEventListener("click", () => show(button.textContent));
    doc.body.prepend(this.el("div", { id: "lima-markdown-bar", role: "group", "aria-label": "Show this Markdown file as" }, buttons), page);
    show("View");
    const title = page.querySelector("h1")?.textContent.trim();
    if (title && !doc.title) doc.title = title;
    // #a-heading in the address, as on GitHub.
    let hash = "";
    try { hash = decodeURIComponent(this.contentWindow.location.hash.slice(1)); } catch {}
    if (hash) doc.getElementById(hash)?.scrollIntoView();
  }

  inline(pieces) {
    return pieces.map(piece => {
      if (typeof piece === "string") return piece;
      if (piece.type === "break") return this.el("br");
      if (piece.type === "code") return this.el("code", { text: piece.text });
      if (piece.type === "image") {
        const src = markdownHref(piece.src, this.document.baseURI, { image: true });
        return src ? this.el("img", { src, alt: piece.alt, loading: "lazy" }) : piece.alt;
      }
      const href = piece.type === "link" ? markdownHref(piece.href, this.document.baseURI) : null;
      return this.el(piece.type === "link" && !href ? "span" : TAGS[piece.type], { href, rel: href ? "noopener" : null }, this.inline(piece.inline));
    });
  }

  blocks(list) {
    return list.map(block => {
      switch (block.type) {
        case "heading": return this.el(`h${block.level}`, { id: block.id || null }, this.inline(block.inline));
        case "code": return this.el("pre", {}, this.el("code", { text: block.text }));
        case "quote": return this.el("blockquote", {}, this.blocks(block.blocks));
        case "rule": return this.el("hr");
        case "table": {
          const row = (cells, tag) => this.el("tr", {}, cells.map((cell, column) => this.el(tag, { "data-align": block.align[column] }, this.inline(cell))));
          return this.el("div", { class: "table" }, this.el("table", {}, this.el("thead", {}, row(block.head, "th")), this.el("tbody", {}, block.rows.map(cells => row(cells, "td")))));
        }
        case "list": return this.el(block.ordered ? "ol" : "ul", { start: block.ordered && block.start !== 1 ? block.start : null }, block.items.map(item => {
          const task = "checked" in item;
          const box = task ? [this.el("input", { type: "checkbox", disabled: true, checked: item.checked })] : [];
          // A one-paragraph item reads as a line, not a paragraph.
          const [first, ...rest] = item.blocks;
          const body = first?.type === "paragraph" ? [...this.inline(first.inline), ...this.blocks(rest)] : this.blocks(item.blocks);
          return this.el("li", { class: task ? "task" : null }, box, body);
        }));
        default: return this.el("p", {}, this.inline(block.inline));
      }
    });
  }
}
