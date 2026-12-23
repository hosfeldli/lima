/* Lima's formatter and text utilities: one engine behind ⌘K, selected
 * text, Search, clipboard history, the Notebook and MCP. Pure functions (no
 * Gecko or DOM APIs), so `browser/tests` runs them in Node.
 *
 * Nothing here runs code it's given or reaches the network: SQL is only
 * re-indented, HTML is only re-indented, a regular expression runs against
 * text you give it (chrome runs it in a worker with a time limit).
 *
 *   runTransform(id, input, options) → result
 *
 * A result has the shape ⌘K shows (ui/commands.sys.mjs): { text, code?,
 * title? } or { table: { columns, rows } } or { tree } (JSON inspector) or
 * { diff: [{ op, text }] } or { image } (QR codes), plus `copyText` when what
 * Copy takes differs from what's shown. Invalid input throws an Error whose
 * message says what's wrong and where, in plain words. */

export const LIMITS = { text: 2_000_000, regexText: 200_000, regexPattern: 2_000, regexMatches: 500, diffCells: 25_000_000, qrBytes: 2_331 };

const tooLong = (text, limit = LIMITS.text) => {
  if (String(text ?? "").length > limit) throw new Error(`That's too long (more than ${limit.toLocaleString("en-US")} characters).`);
};

// MARK: Positions

/** 1-based { line, column } of character `index` in `text`. */
export function lineColumn(text, index) {
  const before = String(text).slice(0, Math.max(0, index));
  const lines = before.split("\n");
  return { line: lines.length, column: lines.at(-1).length + 1 };
}

// MARK: JSON

/** Parses JSON, or throws with the line and column of the problem. Works
 * from either engine's message (SpiderMonkey gives line and column, V8 a
 * position). */
export function parseJSON(text) {
  tooLong(text);
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  if (!source.trim()) throw new Error("There's no JSON to read.");
  try { return JSON.parse(source); } catch (error) {
    const message = String(error?.message ?? "");
    let where = message.match(/line (\d+) column (\d+)/);
    if (!where) {
      const position = message.match(/position (\d+)/);
      if (position) { const at = lineColumn(source, Number(position[1])); where = [null, at.line, at.column]; }
      else if (/end of (?:JSON|data) input|unexpected end/i.test(message)) { const at = lineColumn(source, source.length); where = [null, at.line, at.column]; }
    }
    const hint = /[{,]\s*'[^'\n]*'\s*:/.test(source) ? " Strings need double quotes."
      : /,\s*[}\]]/.test(source) ? " A trailing comma isn't allowed." : "";
    throw new Error(where ? `That isn't valid JSON (line ${where[1]}, column ${where[2]}).${hint}` : `That isn't valid JSON.${hint}`);
  }
}

const sortKeys = value => Array.isArray(value) ? value.map(sortKeys)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])])) : value;

export function formatJSON(text, { sortKeys: sorted = true, indent = "2", minify = false } = {}) {
  let value = parseJSON(text);
  if (sorted) value = sortKeys(value);
  return JSON.stringify(value, null, minify ? 0 : indent === "tab" ? "\t" : Number(indent) || 2);
}

/** A short description of a JSON value for the inspector and validator. */
export function describeJSON(value) {
  if (Array.isArray(value)) return `Array · ${value.length} item${value.length === 1 ? "" : "s"}`;
  if (value && typeof value === "object") { const n = Object.keys(value).length; return `Object · ${n} key${n === 1 ? "" : "s"}`; }
  return value === null ? "null" : typeof value;
}

// MARK: YAML

const YAML_RESERVED = /^(?:~|null|Null|NULL|true|True|TRUE|false|False|FALSE|yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF|y|n|Y|N)$/;
const YAML_NUMBER = /^[-+]?(?:\d[\d_]*(?:\.\d*)?(?:e[-+]?\d+)?|\.\d+(?:e[-+]?\d+)?|0x[0-9a-f]+|0o[0-7]+|\.inf|\.nan)$/i;

function yamlString(value) {
  if (value === "") return '""';
  const plain = !YAML_RESERVED.test(value) && !YAML_NUMBER.test(value) && !/^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(value)
    && !/[\s]$/.test(value) && !/:\s|\s#|:$|[\n\r\t]/.test(value) && !/^\d{4}-\d\d-\d\d/.test(value);
  return plain ? value : JSON.stringify(value);
}

function yamlKey(key) {
  return yamlString(String(key));
}

/** A JSON value as block-style YAML. */
export function toYAML(value, indent = 0) {
  const pad = " ".repeat(indent);
  const scalar = item => item === null || item === undefined ? "null" : typeof item === "string" ? yamlString(item) : typeof item === "number" ? (Number.isFinite(item) ? String(item) : item > 0 ? ".inf" : item < 0 ? "-.inf" : ".nan") : String(item);
  const isBlock = item => item && typeof item === "object" && (Array.isArray(item) ? item.length : Object.keys(item).length);
  const multiline = item => typeof item === "string" && item.includes("\n") && !/[\r\t]/.test(item) && !/^\s/.test(item);
  const literal = (item, depth) => {
    const body = item.endsWith("\n") ? item.slice(0, -1) : item;
    return `|${item.endsWith("\n") ? "" : "-"}\n${body.split("\n").map(line => line ? " ".repeat(depth) + line : "").join("\n")}`;
  };
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return value.map(item => {
      if (isBlock(item)) {
        const inner = toYAML(item, indent + 2);
        return Array.isArray(item) ? `${pad}-\n${inner}` : `${pad}- ${inner.slice(indent + 2)}`;
      }
      if (item && typeof item === "object") return `${pad}- ${Array.isArray(item) ? "[]" : "{}"}`;
      return `${pad}- ${multiline(item) ? literal(item, indent + 2) : scalar(item)}`;
    }).join("\n");
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (!keys.length) return "{}";
    return keys.map(key => {
      const item = value[key];
      if (isBlock(item)) return `${pad}${yamlKey(key)}:\n${toYAML(item, indent + 2)}`;
      if (item && typeof item === "object") return `${pad}${yamlKey(key)}: ${Array.isArray(item) ? "[]" : "{}"}`;
      return `${pad}${yamlKey(key)}: ${multiline(item) ? literal(item, indent + 2) : scalar(item)}`;
    }).join("\n");
  }
  return pad + scalar(value);
}

/** Plain YAML (block and flow collections, quoted and block scalars,
 * comments, several documents) as a JSON value. Anchors, aliases and tags
 * are refused rather than guessed. */
export function parseYAML(text) {
  tooLong(text);
  const source = String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const raw = source.split("\n");
  const lines = [];
  const documents = [];
  const flush = () => { if (lines.length) { documents.push(parseLines(lines.splice(0))); } };
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i];
    if (/^---(\s|$)/.test(line)) { flush(); const rest = line.slice(3).trim(); if (rest && !rest.startsWith("#")) lines.push({ indent: 0, text: rest, no: i + 1 }); continue; }
    if (/^\.\.\.(\s|$)/.test(line)) { flush(); continue; }
    if (/^\s*%/.test(line) && !lines.length) continue;
    const content = stripComment(line);
    if (!content.trim()) { lines.push({ indent: -1, text: "", no: i + 1, raw: line }); continue; }
    if (/^\t/.test(line)) throw new Error(`YAML can't indent with tabs (line ${i + 1}).`);
    lines.push({ indent: line.length - line.trimStart().length, text: content.trim(), no: i + 1, raw: line });
  }
  flush();
  if (!documents.length) return null;
  return documents.length === 1 ? documents[0] : documents;
}

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:[{,-]/.test(line[i - 1])) quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).replace(/\s+$/, "");
  }
  return line.replace(/\s+$/, "");
}

function parseLines(all) {
  // Blank lines matter only inside block scalars; keep them for those.
  const lines = all;
  let pos = 0;
  const skipBlank = () => { while (pos < lines.length && lines[pos].indent < 0) pos++; };
  const fail = (line, what) => { throw new Error(`${what} (YAML line ${line?.no ?? "?"}).`); };

  function block(indent) {
    skipBlank();
    const line = lines[pos];
    if (!line) return null;
    if (/^[&*!]/.test(line.text)) fail(line, "Lima reads plain YAML: anchors, aliases and tags aren't supported");
    if (line.text === "-" || line.text.startsWith("- ")) return sequence(line.indent);
    if (splitKey(line.text)) return mapping(line.indent);
    // A plain scalar, possibly folded over several lines.
    pos++;
    let text = line.text;
    while (pos < lines.length && lines[pos].indent > indent - 1 && lines[pos].indent >= 0 && lines[pos].indent > line.indent - 1 && !splitKey(lines[pos].text) && !lines[pos].text.startsWith("- ")) {
      if (lines[pos].indent <= indent - 1) break;
      text += ` ${lines[pos].text}`; pos++;
    }
    return scalar(text, line);
  }

  function sequence(indent) {
    const out = [];
    for (;;) {
      skipBlank();
      const line = lines[pos];
      if (!line || line.indent !== indent || !(line.text === "-" || line.text.startsWith("- "))) break;
      const rest = line.text === "-" ? "" : line.text.slice(2).trimStart();
      const offset = line.text.length - rest.length;
      if (!rest) { pos++; skipBlank(); out.push(lines[pos] && lines[pos].indent > indent ? block(lines[pos].indent) : null); continue; }
      if (rest === "-" || rest.startsWith("- ") || (splitKey(rest) && !/^[[{]/.test(rest))) {
        // "- key: value" opens a mapping (or "- - x" a sequence) indented to the item's text.
        lines[pos] = { ...line, indent: indent + offset, text: rest };
        out.push(block(indent + offset));
        continue;
      }
      pos++;
      out.push(value(rest, line, indent));
    }
    return out;
  }

  function mapping(indent) {
    const out = {};
    for (;;) {
      skipBlank();
      const line = lines[pos];
      if (!line || line.indent !== indent) break;
      const pair = splitKey(line.text);
      if (!pair) {
        if (line.text.startsWith("- ")) break;
        fail(line, "Expected “key: value”");
      }
      if (/^[&*!]/.test(pair.rest)) fail(line, "Lima reads plain YAML: anchors, aliases and tags aren't supported");
      if (pair.key === "<<") fail(line, "Lima reads plain YAML: merge keys (<<) aren't supported");
      pos++;
      if (!pair.rest) {
        skipBlank();
        const next = lines[pos];
        if (next && next.indent > indent) out[pair.key] = block(next.indent);
        else if (next && next.indent === indent && (next.text === "-" || next.text.startsWith("- "))) out[pair.key] = sequence(indent);
        else out[pair.key] = null;
      } else out[pair.key] = value(pair.rest, line, indent);
    }
    return out;
  }

  function value(text, line, indent) {
    const head = text.match(/^([|>])([+-]?)(\d?)([+-]?)$/);
    if (head) return blockScalar(head[1], head[2] || head[4], indent);
    if (/^[[{]/.test(text)) {
      // A flow collection may continue on the following, deeper lines.
      let source = text;
      while (!balanced(source) && pos < lines.length) { source += ` ${lines[pos].text}`; pos++; }
      return flow(source, line);
    }
    if (/^["']/.test(text) && !closedQuote(text)) {
      let source = text;
      while (!closedQuote(source) && pos < lines.length) { source += lines[pos].indent < 0 ? "\n" : ` ${lines[pos].text}`; pos++; }
      return scalar(source, line);
    }
    return scalar(text, line);
  }

  function blockScalar(style, chomp, indent) {
    const body = [];
    let width = null;
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent >= 0 && line.indent <= indent) break;
      if (line.indent >= 0) width ??= line.indent;
      body.push(line.indent < 0 ? "" : (line.raw ?? "").slice(width ?? 0).replace(/\s+$/, m => m.includes("\n") ? m : ""));
      pos++;
    }
    while (chomp !== "+" && body.length && body.at(-1) === "") body.pop();
    let out = style === "|" ? body.join("\n")
      : body.reduce((acc, line, i) => i === 0 ? line : line === "" ? `${acc}\n` : acc.endsWith("\n") || /^\s/.test(line) ? acc + line : `${acc} ${line}`, "");
    if (chomp !== "-" && out) out += "\n";
    return out;
  }

  const result = block(0);
  skipBlank();
  if (pos < lines.length) fail(lines[pos], "This line doesn't fit the indentation above it");
  return result;
}

const closedQuote = text => {
  const q = text[0];
  for (let i = 1; i < text.length; i++) {
    if (q === '"' && text[i] === "\\") { i++; continue; }
    if (text[i] === q) { if (q === "'" && text[i + 1] === "'") { i++; continue; } return true; }
  }
  return false;
};

function balanced(text) {
  let depth = 0, quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === "\\" && quote === '"') i++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
  }
  return depth <= 0;
}

/** "key: rest" → { key, rest }, or null when the line isn't a mapping entry. */
function splitKey(text) {
  if (/^["']/.test(text)) {
    const q = text[0];
    let i = 1;
    for (; i < text.length; i++) {
      if (q === '"' && text[i] === "\\") { i++; continue; }
      if (text[i] === q) { if (q === "'" && text[i + 1] === "'") { i++; continue; } break; }
    }
    const after = text.slice(i + 1).match(/^\s*:(?:\s+(.*)|$)/);
    if (!after) return null;
    return { key: String(scalar(text.slice(0, i + 1))), rest: (after[1] ?? "").trim() };
  }
  if (/^[[{]/.test(text)) return null;
  const match = text.match(/^(.*?):(?:\s+(.*)|$)/);
  if (!match || !match[1].trim() || /^-(\s|$)/.test(match[1])) return null;
  return { key: match[1].trim(), rest: (match[2] ?? "").trim() };
}

function scalar(text, line) {
  const value = String(text).trim();
  if (value.startsWith('"')) {
    if (!closedQuote(value)) throw new Error(`A quote isn't closed (YAML line ${line?.no ?? "?"}).`);
    try { return JSON.parse(value.replace(/\n/g, "\\n").replace(/\\x([0-9a-f]{2})/gi, "\\u00$1").replace(/\\'/g, "'")); }
    catch { throw new Error(`A quoted string isn't valid (YAML line ${line?.no ?? "?"}).`); }
  }
  if (value.startsWith("'")) return value.slice(1, value.lastIndexOf("'")).replace(/''/g, "'");
  if (/^(?:~|null|Null|NULL)?$/.test(value)) return null;
  if (/^(?:true|True|TRUE)$/.test(value)) return true;
  if (/^(?:false|False|FALSE)$/.test(value)) return false;
  if (/^[-+]?(?:0|[1-9][\d_]*)$/.test(value)) return Number(value.replace(/_/g, ""));
  if (/^0x[0-9a-f]+$/i.test(value)) return parseInt(value, 16);
  if (/^0o[0-7]+$/i.test(value)) return parseInt(value.slice(2), 8);
  if (/^[-+]?(?:\d[\d_]*)?\.\d+(?:e[-+]?\d+)?$|^[-+]?\d[\d_]*(?:\.\d*)?e[-+]?\d+$|^[-+]?\d[\d_]*\.$/i.test(value)) return Number(value.replace(/_/g, ""));
  if (/^[-+]?\.(?:inf|Inf|INF)$/.test(value)) return value.startsWith("-") ? -Infinity : Infinity;
  if (/^\.(?:nan|NaN|NAN)$/.test(value)) return NaN;
  return value;
}

function flow(source, line) {
  let i = 0;
  const fail = what => { throw new Error(`${what} (YAML line ${line?.no ?? "?"}).`); };
  const space = () => { while (i < source.length && /\s/.test(source[i])) i++; };
  function item() {
    space();
    const c = source[i];
    if (c === "[") {
      i++; const out = [];
      for (;;) {
        space();
        if (source[i] === "]") { i++; return out; }
        out.push(item()); space();
        if (source[i] === ",") { i++; continue; }
        if (source[i] === "]") { i++; return out; }
        fail("A list in [ ] isn't closed");
      }
    }
    if (c === "{") {
      i++; const out = {};
      for (;;) {
        space();
        if (source[i] === "}") { i++; return out; }
        const key = item(); space();
        let val = null;
        if (source[i] === ":") { i++; val = item(); space(); }
        out[String(key)] = val;
        if (source[i] === ",") { i++; continue; }
        if (source[i] === "}") { i++; return out; }
        fail("A mapping in { } isn't closed");
      }
    }
    if (c === '"' || c === "'") {
      const start = i; i++;
      for (; i < source.length; i++) {
        if (c === '"' && source[i] === "\\") { i++; continue; }
        if (source[i] === c) { if (c === "'" && source[i + 1] === "'") { i++; continue; } break; }
      }
      i++;
      return scalar(source.slice(start, i), line);
    }
    const start = i;
    while (i < source.length && !/[,\]}]/.test(source[i]) && !(source[i] === ":" && /[\s,\]}]/.test(source[i + 1] ?? " "))) i++;
    return scalar(source.slice(start, i), line);
  }
  const out = item();
  space();
  if (i < source.length) fail("Unexpected text after a closing bracket");
  return out;
}

// MARK: CSV

/** Which of comma, tab, semicolon or pipe separates the columns. */
export function detectDelimiter(text) {
  const sample = String(text ?? "").split(/\r?\n/).filter(line => line.trim()).slice(0, 10);
  let best = ",", bestScore = -1;
  for (const delimiter of [",", "\t", ";", "|"]) {
    const counts = sample.map(line => splitCSV(line, delimiter)[0]?.length ?? 1);
    if (!counts.length || counts[0] < 2) continue;
    const steady = counts.filter(count => count === counts[0]).length;
    const score = steady * 100 + counts[0];
    if (score > bestScore) { best = delimiter; bestScore = score; }
  }
  return best;
}

/** RFC 4180: quoted fields, doubled quotes, newlines inside quotes. */
export function splitCSV(text, delimiter = ",") {
  const rows = [];
  let row = [], field = "", quoted = false, i = 0;
  const source = String(text ?? "");
  while (i < source.length) {
    const c = source[i];
    if (quoted) {
      if (c === '"') { if (source[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field === "") { quoted = true; i++; continue; }
    if (c === delimiter) { row.push(field); field = ""; i++; continue; }
    if (c === "\n" || c === "\r") {
      row.push(field); rows.push(row); row = []; field = "";
      i += c === "\r" && source[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += c; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter(cells => cells.length > 1 || cells[0] !== "");
}

export function csvTable(text, { header = true, delimiter = null } = {}) {
  tooLong(text);
  const rows = splitCSV(text, delimiter || detectDelimiter(text));
  if (!rows.length) throw new Error("There's no table in that text.");
  const width = Math.max(...rows.map(row => row.length));
  const pad = row => [...row, ...Array(width - row.length).fill("")];
  const columns = header ? pad(rows[0]).map((name, i) => name.trim() || `Column ${i + 1}`) : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  return { columns, rows: (header ? rows.slice(1) : rows).map(pad) };
}

// MARK: XML and HTML

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "pre", "textarea"]);
const IMPLIED = { li: ["li"], p: ["p"], dt: ["dt", "dd"], dd: ["dt", "dd"], tr: ["tr", "td", "th"], td: ["td", "th"], th: ["td", "th"], option: ["option"] };
const BLOCK = new Set(["address", "article", "aside", "blockquote", "div", "dl", "fieldset", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);

/** Tokens: { type: "open"|"close"|"self"|"text"|"comment"|"cdata"|"decl"|"pi", name?, text, at }. */
export function tokenizeMarkup(source, { html = false } = {}) {
  const tokens = [];
  let i = 0;
  const text = String(source ?? "");
  while (i < text.length) {
    if (text[i] !== "<") {
      const end = text.indexOf("<", i);
      const stop = end < 0 ? text.length : end;
      tokens.push({ type: "text", text: text.slice(i, stop), at: i });
      i = stop;
      continue;
    }
    const rest = text.slice(i, i + 9);
    const until = (marker, type) => {
      const end = text.indexOf(marker, i);
      if (end < 0) throw markupError(text, i, `A ${type === "comment" ? "comment" : type === "cdata" ? "CDATA section" : "declaration"} isn't closed`);
      tokens.push({ type, text: text.slice(i, end + marker.length), at: i });
      i = end + marker.length;
    };
    if (rest.startsWith("<!--")) { until("-->", "comment"); continue; }
    if (rest.startsWith("<![CDATA[")) { until("]]>", "cdata"); continue; }
    if (rest.startsWith("<?")) { until("?>", "pi"); continue; }
    if (rest.startsWith("<!")) { until(">", "decl"); continue; }
    const tag = text.slice(i).match(/^<\/?([A-Za-z_:][\w:.-]*)/);
    if (!tag) {
      if (html) { tokens.push({ type: "text", text: "<", at: i }); i++; continue; }
      throw markupError(text, i, "A “<” doesn't start a tag");
    }
    // Find the closing ">", skipping quoted attribute values.
    let j = i + tag[0].length, quote = null;
    for (; j < text.length; j++) {
      const c = text[j];
      if (quote) { if (c === quote) quote = null; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (j >= text.length) throw markupError(text, i, `The tag <${tag[1]}> isn't closed`);
    const raw = text.slice(i, j + 1);
    const name = tag[1];
    const lower = html ? name.toLowerCase() : name;
    if (raw.startsWith("</")) tokens.push({ type: "close", name: lower, text: raw, at: i });
    else if (/\/\s*>$/.test(raw) || (html && VOID.has(lower))) tokens.push({ type: "self", name: lower, text: raw, at: i });
    else {
      tokens.push({ type: "open", name: lower, text: raw, at: i });
      if (html && RAW.has(lower)) {
        const close = text.slice(j + 1).search(new RegExp(`</${lower}\\s*>`, "i"));
        const end = close < 0 ? text.length : j + 1 + close;
        if (end > j + 1) tokens.push({ type: "raw", text: text.slice(j + 1, end), at: j + 1 });
        i = end;
        continue;
      }
    }
    i = j + 1;
  }
  return tokens;
}

function markupError(text, index, what) {
  const { line, column } = lineColumn(text, index);
  return new Error(`${what} (line ${line}, column ${column}).`);
}

/** Checks that every tag closes in order: XML must, HTML is forgiving. */
export function checkXML(text) {
  const stack = [];
  let roots = 0;
  for (const token of tokenizeMarkup(text)) {
    if (token.type === "open") { if (!stack.length) roots++; stack.push(token); }
    else if (token.type === "self") { if (!stack.length) roots++; }
    else if (token.type === "close") {
      const open = stack.pop();
      if (!open) throw markupError(text, token.at, `</${token.name}> closes a tag that isn't open`);
      if (open.name !== token.name) throw markupError(text, token.at, `</${token.name}> should be </${open.name}>`);
    } else if (token.type === "text" && !stack.length && token.text.trim()) throw markupError(text, token.at, "Text outside the root element");
  }
  if (stack.length) throw markupError(text, stack.at(-1).at, `<${stack.at(-1).name}> is never closed`);
  if (roots > 1) throw new Error("XML has one root element; this has several.");
  if (!roots) throw new Error("There's no XML element in that text.");
  return true;
}

/** Re-indents XML (validated first) or HTML (forgiving). Text stays as it
 * was; an element holding only short text stays on one line. */
export function formatMarkup(text, { html = false, indent = 2 } = {}) {
  tooLong(text);
  if (!String(text ?? "").trim()) throw new Error(`There's no ${html ? "HTML" : "XML"} to format.`);
  if (!html) checkXML(text);
  const tokens = tokenizeMarkup(text, { html }).filter(token => token.type !== "text" || token.text.trim());
  const pad = depth => " ".repeat(indent * Math.max(0, depth));
  const out = [];
  let depth = 0;
  const open = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const clean = value => value.replace(/\s+/g, " ").trim();
    if (token.type === "open") {
      const next = tokens[i + 1], after = tokens[i + 2];
      if (next?.type === "text" && after?.type === "close" && after.name === token.name && clean(next.text).length <= 80 && !next.text.includes("\n\n")) {
        out.push(pad(depth) + token.text + clean(next.text) + after.text);
        i += 2;
        continue;
      }
      if (next?.type === "close" && next.name === token.name) { out.push(pad(depth) + token.text + next.text); i++; continue; }
      if (next?.type === "raw") {
        const close = tokens[i + 2];
        const body = token.name === "pre" || token.name === "textarea" ? next.text : reindentBlock(next.text, pad(depth + 1));
        out.push(pad(depth) + token.text + (token.name === "pre" || token.name === "textarea" ? body : `\n${body}\n${pad(depth)}`) + (close?.type === "close" ? close.text : ""));
        i += close?.type === "close" ? 2 : 1;
        continue;
      }
      if (html) {
        // <li>, <p>, <tr> and friends close themselves when the next one starts.
        while (open.length && (IMPLIED[token.name]?.includes(open.at(-1)) || (open.at(-1) === "p" && BLOCK.has(token.name)))) { open.pop(); depth--; }
      }
      out.push(pad(depth) + token.text);
      open.push(token.name);
      depth++;
    } else if (token.type === "close") {
      // HTML forgives a missing close (<p>, <li>): unwind to the matching tag.
      const at = open.lastIndexOf(token.name);
      if (at >= 0) { depth -= open.length - at; open.length = at; }
      out.push(pad(depth) + token.text);
    } else if (token.type === "text") {
      out.push(pad(depth) + token.text.replace(/\s+/g, " ").trim());
    } else if (token.type === "raw") {
      out.push(reindentBlock(token.text, pad(depth)));
    } else out.push(pad(depth) + token.text.trim());
  }
  return out.join("\n");
}

function reindentBlock(text, pad) {
  const lines = String(text).replace(/^\n+|\s+$/g, "").split("\n");
  const common = Math.min(...lines.filter(line => line.trim()).map(line => line.length - line.trimStart().length));
  return lines.map(line => line.trim() ? pad + line.slice(Number.isFinite(common) ? common : 0) : "").join("\n");
}

// MARK: SQL

const SQL_KEYWORDS = new Set(("select from where and or not in is null like between exists group by order having limit offset join inner left right full outer cross " +
  "on using as distinct union all intersect except insert into values update set delete create table alter drop index view primary key foreign " +
  "references default unique check constraint with recursive case when then else end asc desc returning count sum avg min max coalesce cast " +
  "if replace truncate begin commit rollback transaction over partition window filter lateral natural true false fetch first next rows only").split(" "));
const SQL_FUNCTIONS = new Set(["count", "sum", "avg", "min", "max", "coalesce", "cast", "replace", "if"]);
const SQL_CLAUSES = ["with recursive", "with", "select distinct", "select", "from", "where", "group by", "order by", "having", "limit", "offset",
  "union all", "union", "intersect", "except", "insert into", "values", "update", "set", "delete from", "returning", "window", "fetch first",
  "left outer join", "right outer join", "full outer join", "inner join", "left join", "right join", "full join", "cross join", "natural join", "join", "on conflict"];

/** Re-indents SQL for reading. It is never run. */
export function formatSQL(text, { uppercase = true, indent = 2 } = {}) {
  tooLong(text);
  const source = String(text ?? "").trim();
  if (!source) throw new Error("There's no SQL to format.");
  const tokens = [];
  const pattern = /\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'?|"(?:[^"]|"")*"?|`[^`]*`?|\[[^\]]*\]?|\d+(?:\.\d+)?(?:e[-+]?\d+)?|[A-Za-z_][\w$]*|<=|>=|<>|!=|\|\||::|[(),;.*=<>+\-/%]|\S/gy;
  let match;
  while ((match = pattern.exec(source))) {
    const value = match[0];
    if (/^\s+$/.test(value)) continue;
    tokens.push(value);
    if (pattern.lastIndex >= source.length) break;
  }
  const pad = depth => " ".repeat(indent * Math.max(0, depth));
  const word = token => /^[A-Za-z_]/.test(token) ? token.toLowerCase() : null;
  const caseOf = token => SQL_KEYWORDS.has(token.toLowerCase()) ? (uppercase ? token.toUpperCase() : token.toLowerCase()) : token;
  const lines = [];
  let line = "";
  let depth = 0;
  const parens = [];
  let clause = null;
  const newline = (extra = 0) => { if (line.trim()) lines.push(line.replace(/\s+$/, "")); line = pad(depth + extra); };
  const append = token => {
    if (!line.trim()) { line += token; return; }
    const trimmed = line.trimEnd();
    const last = trimmed.at(-1);
    const previous = trimmed.split(/[\s(]+/).at(-1).toLowerCase();
    const glue = token === "," || token === ")" || token === "." || token === ";" || token === "::" || last === "(" || last === "." || trimmed.endsWith("::")
      || (token === "(" && /[\w"`\]]$/.test(trimmed) && (!SQL_KEYWORDS.has(previous) || SQL_FUNCTIONS.has(previous)));
    line = glue ? trimmed + token : `${trimmed} ${token}`;
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith("--") || token.startsWith("/*")) { newline(); line += token; newline(); continue; }
    // Longest clause starting here.
    const ahead = tokens.slice(i, i + 3).map(word);
    const found = SQL_CLAUSES.find(name => name.split(" ").every((part, k) => ahead[k] === part));
    if (found) {
      const count = found.split(" ").length;
      const words = tokens.slice(i, i + count).map(caseOf).join(" ");
      i += count - 1;
      clause = found;
      newline();
      line = pad(depth) + words;
      if (/^(select|select distinct|set|group by|order by|values|returning)$/.test(found)) { newline(1); }
      else line += " ";
      continue;
    }
    const lower = word(token);
    if ((lower === "and" || lower === "or") && clause && /^(where|having|on conflict|join|.* join)$/.test(clause) && parens.at(-1) !== "inline") {
      newline(1); line += caseOf(token) + " "; continue;
    }
    if (lower === "on" && clause && clause.endsWith("join")) { newline(1); line += caseOf(token) + " "; continue; }
    if (token === "(") {
      const subquery = word(tokens[i + 1] ?? "") === "select" || word(tokens[i + 1] ?? "") === "with";
      append("(");
      parens.push(subquery ? { depth, clause } : "inline");
      // A subquery indents one step past the line it opens on.
      if (subquery) depth = Math.floor((line.length - line.trimStart().length) / indent) + 1;
      continue;
    }
    if (token === ")") {
      const kind = parens.pop();
      if (kind && kind !== "inline") {
        const opened = Math.max(0, depth - 1);
        newline();
        line = pad(opened) + ")";
        ({ depth, clause } = kind);
        continue;
      }
      append(")");
      continue;
    }
    if (token === ",") {
      append(",");
      if (parens.at(-1) !== "inline" && clause && /^(select|select distinct|set|group by|order by|values|returning|with|with recursive)$/.test(clause)) newline(1);
      continue;
    }
    if (token === ";") { append(";"); newline(); lines.push(""); depth = 0; parens.length = 0; clause = null; line = ""; continue; }
    append(caseOf(token));
  }
  newline();
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  return lines.join("\n");
}

// MARK: Diff

/** Line diff: [{ op: "same"|"add"|"remove", text }]. Common lines at
 * either end are skipped before the longest common subsequence. */
export function diffLines(before, after) {
  const a = String(before ?? "").replace(/\r\n?/g, "\n").split("\n");
  const b = String(after ?? "").replace(/\r\n?/g, "\n").split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  if (n * m > LIMITS.diffCells) throw new Error("Those texts are too different and too long to compare here.");
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[start + i] === b[start + j] ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const out = a.slice(0, start).map(text => ({ op: "same", text }));
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) { out.push({ op: "same", text: a[start + i] }); i++; j++; }
    // Removed lines come before what replaced them, as in a unified diff.
    else if (i < n && (j >= m || table[(i + 1) * width + j] >= table[i * width + j + 1])) { out.push({ op: "remove", text: a[start + i] }); i++; }
    else { out.push({ op: "add", text: b[start + j] }); j++; }
  }
  out.push(...a.slice(endA).map(text => ({ op: "same", text })));
  return out;
}

/** A diff as unified-style text, with `context` unchanged lines around each change. */
export function unifiedDiff(lines, context = 3) {
  const keep = new Set();
  lines.forEach((line, i) => { if (line.op !== "same") for (let k = i - context; k <= i + context; k++) keep.add(k); });
  const out = [];
  let skipped = false;
  lines.forEach((line, i) => {
    if (!keep.has(i)) { skipped = true; return; }
    if (skipped && out.length) out.push("⋯");
    skipped = false;
    out.push(`${line.op === "add" ? "+" : line.op === "remove" ? "-" : " "} ${line.text}`);
  });
  return out.join("\n");
}

// MARK: Case, whitespace and lines

/** Words of an identifier or phrase: "parseHTTPResponse2" → parse, HTTP, Response, 2. */
export function words(text) {
  return String(text ?? "")
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

export const CASES = {
  camel: { title: "camelCase", run: w => w.map((word, i) => i ? cap(word) : word.toLowerCase()).join("") },
  pascal: { title: "PascalCase", run: w => w.map(cap).join("") },
  snake: { title: "snake_case", run: w => w.map(word => word.toLowerCase()).join("_") },
  kebab: { title: "kebab-case", run: w => w.map(word => word.toLowerCase()).join("-") },
  constant: { title: "CONSTANT_CASE", run: w => w.map(word => word.toUpperCase()).join("_") },
  dot: { title: "dot.case", run: w => w.map(word => word.toLowerCase()).join(".") },
  title: { title: "Title Case", line: text => text.toLowerCase().replace(/(^|[\s\-–—(["'“‘/])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()) },
  sentence: { title: "Sentence case", line: text => text.toLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()) },
  upper: { title: "UPPERCASE", line: text => text.toUpperCase() },
  lower: { title: "lowercase", line: text => text.toLowerCase() },
};
const cap = word => word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : word;

/** Converts each line on its own, so a list of names converts as a list. */
export function convertCase(text, style) {
  const kind = CASES[style];
  if (!kind) throw new Error(`Unknown case: ${style}.`);
  return String(text ?? "").split("\n").map(line => kind.line ? kind.line(line) : line.trim() ? kind.run(words(line)) : line).join("\n");
}

export function cleanWhitespace(text, { trimLines = true, collapseSpaces = true, blankLines = "one", tabs = false, invisible = true } = {}) {
  let out = String(text ?? "").replace(/\r\n?/g, "\n");
  if (invisible) out = out.replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").replace(/[\u00A0\u2007\u202F]/g, " ");
  if (tabs) out = out.replace(/\t/g, "  ");
  if (collapseSpaces) out = out.replace(/(\S)[ \t]{2,}/g, "$1 ");
  if (trimLines) out = out.split("\n").map(line => line.replace(/[ \t]+$/, "")).join("\n");
  if (blankLines === "one") out = out.replace(/\n{3,}/g, "\n\n");
  if (blankLines === "none") out = out.replace(/\n{2,}/g, "\n");
  return out.replace(/^\s*\n/, "").replace(/\s+$/, "");
}

export function sortLines(text, { order = "az", ignoreCase = true, unique = false, numeric = true } = {}) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  const collator = new Intl.Collator("en", { numeric, sensitivity: ignoreCase ? "base" : "variant" });
  let out = order === "reverse" ? [...lines].reverse() : order === "length" ? [...lines].sort((a, b) => a.length - b.length || collator.compare(a, b))
    : [...lines].sort(collator.compare);
  if (order === "za") out.reverse();
  if (unique) out = dedupeList(out, ignoreCase).lines;
  return out.join("\n");
}

function dedupeList(lines, ignoreCase) {
  const seen = new Set();
  const out = [];
  for (const line of lines) {
    const key = ignoreCase ? line.trim().toLowerCase() : line;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return { lines: out, removed: lines.length - out.length };
}

export function dedupeLines(text, { ignoreCase = false, keepBlank = true } = {}) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const seen = new Set();
  const out = [];
  let removed = 0;
  for (const line of lines) {
    if (!line.trim() && keepBlank) { out.push(line); continue; }
    const key = ignoreCase ? line.trim().toLowerCase() : line;
    if (seen.has(key)) { removed++; continue; }
    seen.add(key);
    out.push(line);
  }
  return { text: out.join("\n"), removed };
}

// MARK: Regular expressions

/** Every match of `pattern` in `text`, at most LIMITS.regexMatches. Chrome
 * runs this in a worker it can stop, so a pattern that backtracks forever
 * can't freeze Lima. */
export function regexMatches(pattern, flags = "", text = "", { replace = null } = {}) {
  if (String(pattern).length > LIMITS.regexPattern) throw new Error("That pattern is too long.");
  tooLong(text, LIMITS.regexText);
  const clean = [...new Set(String(flags ?? "").replace(/[^imsuvy]/g, ""))].join("");
  let regex;
  try { regex = new RegExp(pattern, `${clean}g`); } catch (error) {
    throw new Error(`That pattern isn't valid: ${String(error.message).replace(/^Invalid regular expression: /, "").replace(/^\/.*\/[a-z]*: /, "")}.`);
  }
  const rows = [];
  let truncated = false;
  for (const match of String(text).matchAll(regex)) {
    if (rows.length >= LIMITS.regexMatches) { truncated = true; break; }
    rows.push({ index: match.index, match: match[0], groups: match.slice(1).map(group => group ?? ""), named: match.groups ? { ...match.groups } : null });
  }
  const replaced = replace === null || replace === undefined ? null : String(text).replace(regex, replace);
  return { matches: rows, truncated, replaced };
}

// MARK: Base64, URLs

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const utf8 = text => new TextEncoder().encode(String(text ?? ""));

export function base64Encode(input, { urlSafe = false } = {}) {
  const bytes = input instanceof Uint8Array ? input : utf8(input);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = bytes[i] << 16 | (bytes[i + 1] ?? 0) << 8 | (bytes[i + 2] ?? 0);
    out += B64[n >> 18 & 63] + B64[n >> 12 & 63] + (i + 1 < bytes.length ? B64[n >> 6 & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return urlSafe ? out.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : out;
}

/** Bytes from standard or URL-safe Base64, with or without padding. */
export function base64Bytes(text) {
  const clean = String(text ?? "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!clean || /[^A-Za-z0-9+/]/.test(clean) || clean.length % 4 === 1) throw new Error("That isn't Base64.");
  const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  let bits = 0, value = 0, at = 0;
  for (const c of clean) {
    value = value << 6 | B64.indexOf(c);
    bits += 6;
    if (bits >= 8) { bits -= 8; out[at++] = value >> bits & 255; }
  }
  return out.subarray(0, at);
}

/** Decoded text, or a note and hex for binary data. */
export function base64Decode(text) {
  const bytes = base64Bytes(text);
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), binary: false }; } catch {
    const hex = [...bytes.subarray(0, 512)].map(byte => byte.toString(16).padStart(2, "0")).join(" ");
    return { text: hex + (bytes.length > 512 ? " …" : ""), binary: true, size: bytes.length };
  }
}

/** Query parameters that only track where a link came from. */
export const TRACKING_PARAMS = /^(?:utm_[a-z_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|yclid|igshid|_hsenc|_hsmi|mkt_tok|vero_id|oly_[a-z_]+|rb_clickid|s_cid|twclid|ttclid|li_fat_id|epik|ref_src|ref_url|_ga|_gl|wickedid)$/i;

/** The link without tracking parameters; everything else stays. */
export function cleanLink(url) {
  let parsed;
  try { parsed = new URL(String(url ?? "").trim()); } catch { return null; }
  const removed = [];
  for (const key of [...parsed.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) { removed.push(key); parsed.searchParams.delete(key); }
  // Only parameters that do nothing but track; ambiguous ones (si, ref) stay.
  return { url: parsed.href.replace(/\?$/, "").replace(/\?#/, "#"), removed: [...new Set(removed)] };
}

/** A link taken apart: each piece, and every query parameter decoded. */
export function inspectURL(text) {
  const source = String(text ?? "").trim();
  let url;
  try { url = new URL(/^[a-z][\w+.-]*:/i.test(source) ? source : `https://${source}`); } catch { throw new Error("That isn't a web address."); }
  const rows = [["Scheme", url.protocol.replace(/:$/, "")], ["Host", url.hostname]];
  if (url.port) rows.push(["Port", url.port]);
  if (url.username) rows.push(["User", decodeLoose(url.username)]);
  rows.push(["Path", decodeLoose(url.pathname)]);
  for (const [key, value] of url.searchParams) rows.push([`? ${key}`, value]);
  if (url.hash) rows.push(["Fragment", decodeLoose(url.hash.slice(1))]);
  const clean = cleanLink(url.href);
  if (clean?.removed.length) rows.push(["Without tracking", clean.url]);
  return { columns: ["Part", "Value"], rows };
}

/** decodeURIComponent that leaves a broken escape as it is. */
export function decodeLoose(text, { plus = false } = {}) {
  const source = plus ? String(text ?? "").replace(/\+/g, " ") : String(text ?? "");
  try { return decodeURIComponent(source); } catch {
    return source.replace(/(?:%[0-9a-f]{2})+/gi, run => { try { return decodeURIComponent(run); } catch { return run; } });
  }
}

// MARK: Hashes

/** Incremental hashes: createHash("sha256").update(bytes).digest() → hex.
 * Pure JavaScript so they also run synchronously as you type. */
export function createHash(algorithm) {
  const name = String(algorithm).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (name === "md5") return blockHash(md5Block, [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476], true);
  if (name === "sha1") return blockHash(sha1Block, [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], false);
  if (name === "sha256") return blockHash(sha256Block, [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], false);
  throw new Error(`Lima can't make ${algorithm} hashes.`);
}

export const HASHES = [["sha256", "SHA-256"], ["sha1", "SHA-1"], ["md5", "MD5"]];

export function hashText(text, algorithm = "sha256") {
  return createHash(algorithm).update(utf8(text)).digest();
}

function blockHash(block, init, littleEndian) {
  const state = Uint32Array.from(init);
  const buffer = new Uint8Array(64);
  const words = new Uint32Array(80);
  let filled = 0, length = 0;
  const view = new DataView(buffer.buffer);
  const run = () => {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(i * 4, littleEndian);
    block(state, words);
  };
  const api = {
    update(bytes) {
      length += bytes.length;
      let i = 0;
      while (i < bytes.length) {
        const take = Math.min(64 - filled, bytes.length - i);
        buffer.set(bytes.subarray(i, i + take), filled);
        filled += take; i += take;
        if (filled === 64) { run(); filled = 0; }
      }
      return api;
    },
    digest() {
      const bits = length * 8;
      buffer[filled++] = 0x80;
      if (filled > 56) { buffer.fill(0, filled); run(); filled = 0; }
      buffer.fill(0, filled, 56);
      const high = Math.floor(bits / 2 ** 32), low = bits >>> 0;
      if (littleEndian) { view.setUint32(56, low, true); view.setUint32(60, high, true); }
      else { view.setUint32(56, high, false); view.setUint32(60, low, false); }
      run();
      return [...state].map(word => (littleEndian ? ((word & 255) << 24 | (word >>> 8 & 255) << 16 | (word >>> 16 & 255) << 8 | word >>> 24) >>> 0 : word)
        .toString(16).padStart(8, "0")).join("");
    },
  };
  return api;
}

const rotl = (x, n) => (x << n | x >>> (32 - n)) >>> 0;
const rotr = (x, n) => (x >>> n | x << (32 - n)) >>> 0;

const MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
function md5Block(state, w) {
  let [a, b, c, d] = state;
  for (let i = 0; i < 64; i++) {
    let f, g;
    if (i < 16) { f = (b & c) | (~b & d); g = i; }
    else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
    else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
    else { f = c ^ (b | ~d); g = (7 * i) % 16; }
    const next = d; d = c; c = b;
    b = (b + rotl((a + f + MD5_K[i] + w[g]) >>> 0, MD5_S[i])) >>> 0;
    a = next;
  }
  state[0] += a; state[1] += b; state[2] += c; state[3] += d;
}

function sha1Block(state, w) {
  for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
  let [a, b, c, d, e] = state;
  for (let i = 0; i < 80; i++) {
    const f = i < 20 ? (b & c) | (~b & d) : i < 40 ? b ^ c ^ d : i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
    const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
    const t = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
    e = d; d = c; c = rotl(b, 30); b = a; a = t;
  }
  state[0] += a; state[1] += b; state[2] += c; state[3] += d; state[4] += e;
}

const SHA256_K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
function sha256Block(state, w) {
  for (let i = 16; i < 64; i++) {
    const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
    const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
  }
  let [a, b, c, d, e, f, g, h] = state;
  for (let i = 0; i < 64; i++) {
    const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) >>> 0;
    const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  state[0] += a; state[1] += b; state[2] += c; state[3] += d; state[4] += e; state[5] += f; state[6] += g; state[7] += h;
}

// MARK: QR codes

/* Byte-mode QR codes (ISO/IEC 18004), error correction M, versions 1–40,
 * the mask with the lowest penalty. */
const QR_ECC_M = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const QR_BLOCKS_M = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

function qrRawModules(version) {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    result -= (25 * align - 10) * align - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}
const qrDataCodewords = version => Math.floor(qrRawModules(version) / 8) - QR_ECC_M[version] * QR_BLOCKS_M[version];

function rsDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = rsMultiply(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = rsMultiply(root, 0x02);
  }
  return result;
}
function rsRemainder(data, divisor) {
  const result = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    divisor.forEach((coef, i) => { result[i] ^= rsMultiply(coef, factor); });
  }
  return result;
}
function rsMultiply(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

/** The modules of a QR code for `text`: a square array of booleans. */
export function qrMatrix(text) {
  const bytes = utf8(text);
  if (bytes.length > LIMITS.qrBytes) throw new Error("That's too long for a QR code.");
  let version = 1;
  for (; version <= 40; version++) {
    const countBits = version < 10 ? 8 : 16;
    if (4 + countBits + bytes.length * 8 <= qrDataCodewords(version) * 8) break;
  }
  if (version > 40) throw new Error("That's too long for a QR code.");
  const bits = [];
  const push = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  const capacity = qrDataCodewords(version) * 8;
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((acc, bit) => acc << 1 | bit, 0));

  // Error correction, then interleave the blocks.
  const blocks = QR_BLOCKS_M[version], ecc = QR_ECC_M[version];
  const raw = Math.floor(qrRawModules(version) / 8);
  const shortBlocks = blocks - raw % blocks, shortLength = Math.floor(raw / blocks);
  const divisor = rsDivisor(ecc);
  const all = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const length = shortLength - ecc + (i < shortBlocks ? 0 : 1);
    const chunk = data.slice(k, k + length);
    k += length;
    const block = [...chunk, ...(i < shortBlocks ? [0] : []), ...rsRemainder(chunk, divisor)];
    all.push({ block, short: i < shortBlocks });
  }
  const codewords = [];
  for (let i = 0; i < all[0].block.length; i++) {
    all.forEach(({ block, short }) => { if (i !== shortLength - ecc || !short) codewords.push(block[i]); });
  }

  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { modules[y][x] = dark; fixed[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy;
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const positions = version === 1 ? [] : (() => {
    const count = Math.floor(version / 7) + 2;
    const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
    const out = [6];
    for (let pos = size - 7; out.length < count; pos -= step) out.splice(1, 0, pos);
    return out;
  })();
  positions.forEach((x, i) => positions.forEach((y, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === positions.length - 1) || (i === positions.length - 1 && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const format = mask => {
    const data = (0 << 3) | mask; // level M is 00
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const value = ((data << 10) | rem) ^ 0x5412;
    const bit = i => ((value >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const value = version << 12 | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((value >>> i) & 1) !== 0, a = size - 11 + i % 3, b = Math.floor(i / 3);
      set(a, b, dark); set(b, a, dark);
    }
  }
  // Data in the zigzag.
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!fixed[y][x] && index < codewords.length * 8) {
          modules[y][x] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) !== 0;
          index++;
        }
      }
    }
  }
  const masks = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
    (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0,
  ];
  const applyMask = mask => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && masks[mask](x, y)) modules[y][x] = !modules[y][x]; };
  let best = 0, bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(mask); format(mask);
    const penalty = qrPenalty(modules);
    if (penalty < bestPenalty) { best = mask; bestPenalty = penalty; }
    applyMask(mask);
  }
  applyMask(best); format(best);
  return modules;
}

function qrPenalty(modules) {
  const size = modules.length;
  let penalty = 0, dark = 0;
  const line = get => {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && get(i) === get(i - 1)) run++;
      else { if (run >= 5) penalty += run - 2; run = 1; }
    }
    for (let i = 0; i + 7 <= size; i++) {
      const pattern = [1, 0, 1, 1, 1, 0, 1].every((bit, k) => get(i + k) === !!bit);
      if (!pattern) continue;
      const before = i >= 4 && [1, 2, 3, 4].every(k => !get(i - k));
      const after = i + 11 <= size && [7, 8, 9, 10].every(k => !get(i + k));
      if (before || after) penalty += 40;
    }
  };
  for (let y = 0; y < size; y++) line(x => modules[y][x]);
  for (let x = 0; x < size; x++) line(y => modules[y][x]);
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
    const c = modules[y][x];
    if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) penalty += 3;
  }
  for (const row of modules) for (const cell of row) if (cell) dark++;
  const total = size * size;
  penalty += Math.max(0, Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return penalty;
}

/** A QR code as an SVG document (black on white, four-module quiet zone). */
export function qrSVG(text, { scale = 8 } = {}) {
  const modules = qrMatrix(text);
  const size = modules.length + 8;
  let path = "";
  modules.forEach((row, y) => row.forEach((dark, x) => { if (dark) path += `M${x + 4} ${y + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size * scale}" height="${size * scale}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

export const svgDataURL = svg => `data:image/svg+xml;base64,${base64Encode(svg)}`;

// MARK: Text statistics

export function textStats(text) {
  const source = String(text ?? "");
  const wordList = source.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) ?? [];
  const sentences = source.split(/(?<=[.!?…])\s+|\n{2,}/).filter(part => /[\p{L}\p{N}]/u.test(part)).length;
  const paragraphs = source.split(/\n\s*\n/).filter(part => part.trim()).length;
  const minutes = count => count < 1 ? "0 min" : count < 60 ? `${Math.max(1, Math.round(count))} min` : `${Math.floor(count / 60)} h ${Math.round(count % 60)} min`;
  const rows = [
    ["Words", wordList.length], ["Characters", [...source].length], ["Characters without spaces", [...source.replace(/\s/g, "")].length],
    ["Lines", source ? source.split(/\r?\n/).length : 0], ["Sentences", sentences], ["Paragraphs", paragraphs],
    ["Reading time", minutes(wordList.length / 238)], ["Speaking time", minutes(wordList.length / 150)],
  ];
  return { columns: ["", "Count"], rows: rows.map(([name, value]) => [name, typeof value === "number" ? value.toLocaleString("en-US") : value]) };
}

// MARK: Timestamps

/** Reads a Unix time (seconds, milliseconds or microseconds), an ISO date
 * or "now" into a Date, or null. */
export function parseTimestamp(text, now = new Date()) {
  const source = String(text ?? "").trim();
  if (/^now$/i.test(source)) return now;
  if (/^-?\d{1,16}(?:\.\d+)?$/.test(source)) {
    const value = Number(source);
    const digits = source.replace(/^-|\..*$/g, "").length;
    const ms = digits >= 15 ? value / 1000 : digits >= 12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/i.test(source)) {
    const date = new Date(source.replace(" ", "T"));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(source);
  return source.length >= 8 && /\d/.test(source) && !Number.isNaN(date.getTime()) ? date : null;
}

export function relativeTime(date, now = new Date()) {
  const seconds = Math.round((date.getTime() - now.getTime()) / 1000);
  const units = [["year", 31_536_000], ["month", 2_592_000], ["week", 604_800], ["day", 86_400], ["hour", 3600], ["minute", 60], ["second", 1]];
  if (Math.abs(seconds) < 5) return "now";
  const [unit, size] = units.find(([, size]) => Math.abs(seconds) >= size);
  const count = Math.round(Math.abs(seconds) / size);
  const label = `${count} ${unit}${count === 1 ? "" : "s"}`;
  return seconds < 0 ? `${label} ago` : `in ${label}`;
}

export function timestampTable(text, { now = new Date(), zone = null } = {}) {
  const date = parseTimestamp(text, now);
  if (!date) throw new Error("That isn't a time Lima can read (try 1700000000, 2026-12-03T10:00Z or now).");
  const local = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeStyle: "long", ...(zone ? { timeZone: zone } : {}) }).format(date);
  return { columns: ["Format", "Value"], rows: [
    ["Unix seconds", String(Math.floor(date.getTime() / 1000))], ["Unix milliseconds", String(date.getTime())],
    ["ISO 8601 (UTC)", date.toISOString()], ["Local", local], ["Relative", relativeTime(date, now)],
  ] };
}

// MARK: The registry

/* Every transform: what ⌘K, Search, clipboard history, the Notebook and MCP
 * offer. `options` is a JSON Schema fragment for the form; `second` names a
 * second text input (diff). */
const yesNo = (title, value) => ({ type: "boolean", title, default: value });
const choice = (title, options, value) => ({ title, oneOf: options.map(([constValue, label]) => ({ const: constValue, title: label })), default: value });

export const TRANSFORMS = [
  { id: "json-format", title: "Format JSON", description: "Pretty-print JSON and sort its keys", aliases: ["formatter", "pretty print", "beautify json", "json"],
    options: { sortKeys: yesNo("Sort keys", true), indent: choice("Indent", [["2", "2 spaces"], ["4", "4 spaces"], ["tab", "Tab"]], "2") },
    run: (text, o) => ({ text: formatJSON(text, o), code: true, title: "Formatted JSON" }) },
  { id: "json-minify", title: "Minify JSON", description: "JSON on one line, without spaces", aliases: ["compact json", "json one line"],
    run: text => ({ text: formatJSON(text, { sortKeys: false, minify: true }), code: true, title: "Minified JSON" }) },
  { id: "json-validate", title: "Validate JSON", description: "Check JSON and say where it breaks", aliases: ["check json", "lint json", "is this valid json"],
    run: text => { const value = parseJSON(text); return { text: `Valid JSON · ${describeJSON(value)}`, title: "Valid JSON", notebook: false }; } },
  { id: "json-inspect", title: "Inspect JSON", description: "Browse JSON as a tree you can fold", aliases: ["json viewer", "json tree", "explore json"],
    run: text => { const value = parseJSON(text); return { tree: value, title: describeJSON(value), copyText: JSON.stringify(value, null, 2), text: JSON.stringify(value, null, 2), code: true }; } },
  { id: "json-to-yaml", title: "Convert JSON to YAML", description: "The same data as YAML", aliases: ["yaml", "json yaml"],
    run: text => ({ text: toYAML(parseJSON(text)), code: true, title: "YAML" }) },
  { id: "yaml-to-json", title: "Convert YAML to JSON", description: "The same data as JSON", aliases: ["yaml json", "read yaml"],
    run: text => ({ text: JSON.stringify(parseYAML(text), null, 2), code: true, title: "JSON" }) },
  { id: "xml-format", title: "Format XML", description: "Check and indent XML", aliases: ["pretty xml", "validate xml", "xml"],
    run: text => ({ text: formatMarkup(text), code: true, title: "Formatted XML" }) },
  { id: "html-format", title: "Format HTML", description: "Indent HTML; scripts never run", aliases: ["pretty html", "beautify html", "html"],
    run: text => ({ text: formatMarkup(text, { html: true }), code: true, title: "Formatted HTML" }) },
  { id: "sql-format", title: "Format SQL", description: "Indent SQL and capitalize keywords; nothing runs", aliases: ["pretty sql", "beautify sql", "sql"],
    options: { uppercase: yesNo("Capitalize keywords", true) },
    run: (text, o) => ({ text: formatSQL(text, o), code: true, title: "Formatted SQL" }) },
  { id: "csv-table", title: "View CSV as a Table", description: "Comma, tab or semicolon separated values as a table you can search", aliases: ["csv", "tsv", "inspect csv", "spreadsheet"],
    options: { header: yesNo("First row is headings", true) },
    run: (text, o) => { const table = csvTable(text, o); return { table, title: `${table.rows.length.toLocaleString("en-US")} rows · ${table.columns.length} columns` }; } },
  { id: "diff", title: "Compare Text", description: "What changed between two texts, line by line", aliases: ["diff", "difference", "compare"], second: "Changed text",
    run: (text, o) => {
      const lines = diffLines(text, o.other ?? "");
      const added = lines.filter(line => line.op === "add").length, removed = lines.filter(line => line.op === "remove").length;
      return { diff: lines, text: unifiedDiff(lines), code: true, title: added || removed ? `${added} added · ${removed} removed` : "No differences" };
    } },
  { id: "case", title: "Change Case", description: "camelCase, snake_case, kebab-case, Title Case and more", aliases: ["camel case", "snake case", "kebab case", "title case", "uppercase", "lowercase", "pascal case", "constant case"],
    options: { style: choice("Case", Object.entries(CASES).map(([id, kind]) => [id, kind.title]), "camel") },
    run: (text, o) => ({ text: convertCase(text, o.style ?? "camel"), title: CASES[o.style ?? "camel"]?.title }) },
  { id: "whitespace", title: "Trim Whitespace", description: "Trim lines, single spaces, one blank line between paragraphs", aliases: ["trim", "remove spaces", "tidy text", "strip whitespace", "clean up whitespace"],
    options: { blankLines: choice("Blank lines", [["one", "At most one"], ["none", "Remove all"], ["keep", "Keep"]], "one"), tabs: yesNo("Tabs to spaces", false) },
    run: (text, o) => ({ text: cleanWhitespace(text, o), title: "Cleaned up" }) },
  { id: "sort-lines", title: "Sort Lines", description: "A to Z, Z to A, by length, or reversed; numbers in order", aliases: ["sort", "alphabetize", "order lines"],
    options: { order: choice("Order", [["az", "A to Z"], ["za", "Z to A"], ["length", "Shortest first"], ["reverse", "Reverse"]], "az"), unique: yesNo("Remove duplicates", false) },
    run: (text, o) => ({ text: sortLines(text, o), title: "Sorted" }) },
  { id: "dedupe-lines", title: "Remove Duplicate Lines", description: "Keep the first of each line", aliases: ["dedupe", "unique lines", "deduplicate"],
    options: { ignoreCase: yesNo("Ignore case", false) },
    run: (text, o) => { const out = dedupeLines(text, o); return { text: out.text, title: out.removed ? `Removed ${out.removed} duplicate${out.removed === 1 ? "" : "s"}` : "No duplicates" }; } },
  { id: "regex", title: "Test Regular Expression", description: "Matches and groups in your text, safely limited", aliases: ["regex", "regexp", "pattern", "find matches", "regex replace"],
    required: ["pattern"], options: { pattern: { type: "string", title: "Pattern", examples: ["\\b\\w+@\\w+\\.com\\b"] }, flags: { type: "string", title: "Flags", default: "i", examples: ["i", "m", "s", "u"] },
      replace: { type: "string", title: "Replace with (optional)" } },
    run: (text, o) => regexResult(regexMatches(o.pattern ?? "", o.flags ?? "", text, { replace: o.replace || null })) },
  { id: "base64-encode", title: "Encode Base64", description: "Text to Base64", aliases: ["base64", "to base64", "b64"],
    options: { urlSafe: yesNo("URL-safe", false) },
    run: (text, o) => ({ text: base64Encode(text, o), code: true, title: "Base64" }) },
  { id: "base64-decode", title: "Decode Base64", description: "Base64 back to text", aliases: ["from base64", "unbase64", "b64 decode"],
    run: text => { const out = base64Decode(text); return { text: out.text, code: out.binary, title: out.binary ? `Binary data · ${out.size} bytes (hex)` : "Decoded" }; } },
  { id: "url-encode", title: "Encode URL Component", description: "Percent-encode text for a link", aliases: ["urlencode", "percent encode", "escape url"],
    run: text => ({ text: encodeURIComponent(text), code: true, title: "Encoded" }) },
  { id: "url-decode", title: "Decode URL", description: "Percent-encoding back to text", aliases: ["urldecode", "percent decode", "unescape url"],
    run: text => ({ text: decodeLoose(text.trim(), { plus: /^[^\s]*\+[^\s]*$/.test(text.trim()) && !/%2B/i.test(text) }), title: "Decoded" }) },
  { id: "url-inspect", title: "Inspect Link", description: "Every part of a web address and its parameters, decoded", aliases: ["url parts", "parse url", "query parameters", "link inspector"],
    run: text => ({ table: inspectURL(text), title: "Link" }) },
  { id: "clean-link", title: "Remove Tracking from Link", description: "The link without utm_, fbclid and other tracking parameters", aliases: ["clean url", "strip tracking", "clean link"],
    run: text => { const out = cleanLink(text.trim()); if (!out) throw new Error("That isn't a web address."); return { text: out.url, title: out.removed.length ? `Removed ${out.removed.join(", ")}` : "Nothing to remove" }; } },
  { id: "hash", title: "Hash Text", description: "SHA-256, SHA-1 and MD5 of the text", aliases: ["sha256", "sha1", "md5", "checksum", "digest", "hash"],
    run: text => ({ table: { columns: ["Hash", "Value"], rows: HASHES.map(([id, name]) => [name, hashText(text, id)]) }, title: "Hashes (UTF-8)", copyText: hashText(text, "sha256") }) },
  { id: "qr", title: "Make QR Code", description: "A QR code for a link or text", aliases: ["qr code", "qrcode", "barcode"],
    run: text => {
      const value = text.trim();
      if (!value) throw new Error("There's nothing to put in a QR code.");
      const svg = qrSVG(value);
      return { image: svgDataURL(svg), svg, title: value.length > 60 ? `${value.slice(0, 59)}…` : value, copyText: value };
    } },
  { id: "text-stats", title: "Count Words", description: "Words, characters, lines, sentences and reading time", aliases: ["word count", "character count", "statistics", "count", "reading time"],
    run: text => ({ table: textStats(text), title: "Text statistics" }) },
  { id: "timestamp", title: "Convert Timestamp", description: "Unix time to a date, or a date to Unix time", aliases: ["unix time", "epoch", "timestamp", "iso date"],
    run: (text, o) => ({ table: timestampTable(text, o), title: "Time" }) },
];

const byId = new Map(TRANSFORMS.map(transform => [transform.id, transform]));
export const transformIds = () => TRANSFORMS.map(transform => transform.id);
export const getTransform = id => byId.get(id) ?? null;

function regexResult({ matches, truncated, replaced }) {
  if (replaced !== null) return { text: replaced, title: `${matches.length}${truncated ? "+" : ""} replaced` };
  const groups = Math.max(0, ...matches.map(match => match.groups.length));
  return {
    title: matches.length ? `${matches.length}${truncated ? "+ (stopped at 500)" : ""} match${matches.length === 1 ? "" : "es"}` : "No matches",
    table: { columns: ["#", "Match", "At", ...Array.from({ length: groups }, (_, i) => `Group ${i + 1}`)],
      rows: matches.map((match, i) => [String(i + 1), match.match, String(match.index), ...match.groups]) },
    copyText: matches.map(match => match.match).join("\n"),
  };
}

/** Runs a transform by id. Options not given take their defaults. */
export function runTransform(id, input, options = {}) {
  const transform = byId.get(id);
  if (!transform) throw new Error(`Unknown transform: ${id}.`);
  const text = String(input ?? "");
  tooLong(text);
  const values = {};
  for (const [key, schema] of Object.entries(transform.options ?? {})) values[key] = options[key] ?? schema.default;
  for (const key of transform.required ?? []) if (!values[key]) throw new Error(`${transform.options[key].title} is needed.`);
  return transform.run(text, { ...options, ...values });
}

/** The form ⌘K shows for a transform: the text, its options, and a second
 * text for Compare. */
export function transformForm(transform) {
  const properties = { text: { type: "string", title: transform.second ? "Original text" : "Text", format: "textarea" } };
  if (transform.second) properties.other = { type: "string", title: transform.second, format: "textarea" };
  Object.assign(properties, transform.options ?? {});
  return { type: "object", required: ["text", ...(transform.second ? ["other"] : []), ...(transform.required ?? [])], properties };
}

// MARK: Search

/* Typed straight into Search: "sha256 hello", "base64 hello", "base64
 * decode aGVsbG8=", "url decode a%20b", "camel case hello world", "unix
 * 1700000000". The keyword comes first, so ordinary searches never match. */
const QUICK = [
  [/^(?:sha-?256|sha256sum)\s+(.+)$/is, text => ({ title: hashText(text, "sha256"), detail: "SHA-256", mono: true })],
  [/^(?:sha-?1|sha1sum)\s+(.+)$/is, text => ({ title: hashText(text, "sha1"), detail: "SHA-1", mono: true })],
  [/^(?:md5|md5sum)\s+(.+)$/is, text => ({ title: hashText(text, "md5"), detail: "MD5", mono: true })],
  [/^base64\s+(?:decode|-d)\s+(.+)$/is, text => { const out = base64Decode(text); return out.binary ? null : { title: out.text, detail: "Base64 decoded" }; }],
  [/^(?:base64|b64)(?:\s+encode)?\s+(.+)$/is, text => ({ title: base64Encode(text), detail: "Base64", mono: true })],
  [/^url\s*decode\s+(.+)$/is, text => ({ title: decodeLoose(text), detail: "URL decoded" })],
  [/^url\s*encode\s+(.+)$/is, text => ({ title: encodeURIComponent(text), detail: "URL encoded", mono: true })],
  [/^(camel|pascal|snake|kebab|constant|dot)[\s_.-]*case\s+(.+)$/is, (style, text) => ({ title: convertCase(text, style.toLowerCase()), detail: CASES[style.toLowerCase()].title, mono: true })],
  [/^(?:unix|epoch|timestamp)\s+(.+)$/is, text => {
    const date = parseTimestamp(text);
    if (!date) return null;
    return /^\d/.test(text.trim()) && !/-/.test(text) ? { title: date.toISOString(), detail: `Unix ${text.trim()} · ${relativeTime(date)}`, mono: true }
      : { title: String(Math.floor(date.getTime() / 1000)), detail: `Unix time for ${date.toISOString()}`, mono: true };
  }],
];

/** The inline Search answer for a transform keyword, or null. */
export function quickTransform(query) {
  const text = String(query ?? "").trim();
  if (text.length < 5 || text.length > 2000) return null;
  for (const [pattern, run] of QUICK) {
    const match = text.match(pattern);
    if (!match) continue;
    try {
      const out = run(...match.slice(1));
      if (out?.title) return { tool: "format", ...out, copy: out.title };
    } catch {}
    return null;
  }
  return null;
}

/** Transforms that suit `text`, best first, for clipboard history and the
 * selection: JSON offers JSON tools, a link offers link tools. */
export function suggestTransforms(text) {
  const value = String(text ?? "").trim();
  if (!value) return [];
  const out = [];
  if (/^[[{]/.test(value)) out.push("json-format", "json-inspect", "json-to-yaml", "json-minify");
  if (/^<\?xml|^<[A-Za-z]/.test(value)) out.push(/<html|<div|<body|<p[\s>]/i.test(value) ? "html-format" : "xml-format");
  if (/^\s*(select|insert|update|delete|with|create)\b/i.test(value)) out.push("sql-format");
  if (/^https?:\/\/\S+$/i.test(value)) out.push("clean-link", "url-inspect", "qr");
  if (/^[A-Za-z0-9+/_-]{8,}={0,2}$/.test(value) && value.length % 4 !== 1) out.push("base64-decode");
  if (/%[0-9a-f]{2}/i.test(value)) out.push("url-decode");
  if (/^\d{10}(?:\d{3})?$/.test(value)) out.push("timestamp");
  if (value.includes("\n") && (value.match(/,|\t|;/g)?.length ?? 0) >= 2 * value.split("\n").length) out.push("csv-table");
  if (/^[\w-]+(?::\s|\n\s*-\s)/m.test(value) && !/^[[{]/.test(value)) out.push("yaml-to-json");
  out.push("case", "text-stats", "whitespace", "sort-lines", "hash", "qr");
  return [...new Set(out)];
}
