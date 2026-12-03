/* A small, forgiving HTML parser for Node tests: enough of the DOM
 * (childNodes, nodeType, localName, getAttribute, parentNode, nodeValue)
 * for modules that walk a page, such as recipe detection. Handles void
 * elements, raw-text elements, comments and the implied end tags real
 * pages lean on (p, li, dt/dd, tr/td, option). */
import { decodeEntities } from "../overlay/lima/ui/recipe.sys.mjs";

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title"]);
const CLOSES_P = new Set(["address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);
const IMPLIED = { li: ["li"], dt: ["dt", "dd"], dd: ["dt", "dd"], tr: ["tr", "td", "th"], td: ["td", "th"], th: ["td", "th"], option: ["option"] };
// An implied end stops at these (a nested list's li doesn't close the outer one).
const SCOPE = { li: ["ul", "ol"], dt: ["dl"], dd: ["dl"], tr: ["table", "tbody", "thead"], td: ["tr"], th: ["tr"], option: ["select"] };

class Node {
  constructor(nodeType, name = "", value = null) {
    this.nodeType = nodeType;
    this.localName = name;
    this.nodeName = name.toUpperCase();
    this.nodeValue = value;
    this.attributes = new Map();
    this.childNodes = [];
    this.parentNode = null;
  }
  get data() { return this.nodeValue; }
  get tagName() { return this.nodeName; }
  getAttribute(name) { return this.attributes.has(name.toLowerCase()) ? this.attributes.get(name.toLowerCase()) : null; }
  hasAttribute(name) { return this.attributes.has(name.toLowerCase()); }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(node => node.textContent).join(""); }
  append(node) { node.parentNode = this; this.childNodes.push(node); }
}

function attributes(source) {
  const out = new Map();
  for (const match of source.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    out.set(match[1].toLowerCase(), decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""));
  }
  return out;
}

/** A document for `html`, with `documentElement`. */
export function parseHTML(html) {
  const doc = new Node(9, "#document");
  const root = new Node(1, "html");
  doc.append(root);
  doc.documentElement = root;
  const stack = [root];
  const current = () => stack.at(-1);
  const closeTo = name => {
    const index = stack.map(node => node.localName).lastIndexOf(name);
    if (index > 0) stack.length = index;
  };
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) { const end = html.indexOf("-->", i + 4); i = end < 0 ? html.length : end + 3; continue; }
    if (html.startsWith("<!", i) || html.startsWith("<?", i)) { const end = html.indexOf(">", i); i = end < 0 ? html.length : end + 1; continue; }
    const tag = html.slice(i).match(/^<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/);
    if (!tag) {
      const next = html.indexOf("<", i + 1);
      const text = html.slice(i, next < 0 ? html.length : next);
      if (text) current().append(new Node(3, "#text", decodeEntities(text)));
      i = next < 0 ? html.length : next;
      continue;
    }
    i += tag[0].length;
    const name = tag[2].toLowerCase();
    if (tag[1]) { if (!["html", "head", "body"].includes(name) || stack.some(node => node.localName === name)) closeTo(name); continue; }
    if (name === "html") { for (const [key, value] of attributes(tag[3])) root.attributes.set(key, value); continue; }
    if (CLOSES_P.has(name) && stack.some(node => node.localName === "p")) closeTo("p");
    if (IMPLIED[name]) {
      for (let j = stack.length - 1; j > 0; j--) {
        const open = stack[j].localName;
        if (SCOPE[name].includes(open)) break;
        if (IMPLIED[name].includes(open)) { stack.length = j; break; }
      }
    }
    const node = new Node(1, name);
    node.attributes = attributes(tag[3]);
    current().append(node);
    if (RAW.has(name)) {
      const end = html.toLowerCase().indexOf(`</${name}`, i);
      const text = html.slice(i, end < 0 ? html.length : end);
      if (text) node.append(new Node(3, "#text", name === "title" || name === "textarea" ? decodeEntities(text) : text));
      i = end < 0 ? html.length : html.indexOf(">", end) + 1;
      continue;
    }
    if (!VOID.has(name) && !/\/\s*$/.test(tag[3])) stack.push(node);
  }
  return doc;
}
