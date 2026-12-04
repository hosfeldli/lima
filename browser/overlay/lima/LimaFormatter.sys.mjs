/* The formatter and text utilities in ⌘K, for selected text, clipboard
 * history, the Notebook and MCP. The engine is ui/formatter.sys.mjs; this
 * module turns its transforms into commands and runs the risky parts
 * (regular expressions, file hashes) in a worker it can stop. */

import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { HASHES, TRANSFORMS, getTransform, runTransform, suggestTransforms, transformForm } from "resource://lima/ui/formatter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const REGEX_TIMEOUT_MS = 2000;
const FILE_LIMIT = 4 * 1024 ** 3;
const CHUNK = 8 * 1024 * 1024;

/** One request to a fresh worker, stopped after `timeout`. */
function inWorker(messages, { timeout = REGEX_TIMEOUT_MS, onStep = null } = {}) {
  return new Promise((resolve, reject) => {
    let worker;
    try { worker = new ChromeWorker("resource://lima/ui/text-worker.mjs", { type: "module" }); } catch (error) {
      reject(new Error("Lima couldn't start its text worker.")); return;
    }
    let step = 0, timer = null, result = null;
    const finish = (error, value) => {
      clearTimeout(timer);
      worker.terminate();
      if (error) reject(error); else resolve(value);
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => finish(new Error("That took too long and was stopped. Simplify the pattern or use less text.")), timeout); };
    const send = () => {
      const message = typeof messages === "function" ? messages(step, result) : messages[step];
      if (!message) return finish(null, result);
      arm();
      Promise.resolve(message).then(value => {
        if (!value) return finish(null, result);
        worker.postMessage(value, value.bytes ? [value.bytes] : []);
      }, error => finish(error));
    };
    worker.onmessage = ({ data }) => {
      if (!data?.ok) return finish(new Error(data?.error ?? "The text worker failed."));
      result = data.result ?? result;
      step++;
      onStep?.(step);
      send();
    };
    worker.onerror = event => { event.preventDefault?.(); finish(new Error(event.message || "The text worker failed.")); };
    send();
  });
}

/** A transform's result. Regular expressions run in the worker. */
export async function transformText(id, input, options = {}) {
  const transform = getTransform(id);
  if (!transform) throw new Error(`Unknown transform: ${id}.`);
  if (id !== "regex") return runTransform(id, input, options);
  if (!options.pattern) throw new Error("Pattern is needed.");
  const out = await inWorker([{ type: "regex", pattern: String(options.pattern), flags: String(options.flags ?? ""), text: String(input ?? ""), replace: options.replace || null }]);
  // Format it the same way the engine does, from the worker's matches.
  return regexTable(out);
}

function regexTable({ matches, truncated, replaced }) {
  if (replaced !== null && replaced !== undefined) return { text: replaced, title: `${matches.length}${truncated ? "+" : ""} replaced` };
  const groups = Math.max(0, ...matches.map(match => match.groups.length));
  return {
    title: matches.length ? `${matches.length}${truncated ? "+ (stopped at 500)" : ""} match${matches.length === 1 ? "" : "es"}` : "No matches",
    table: { columns: ["#", "Match", "At", ...Array.from({ length: groups }, (_, i) => `Group ${i + 1}`)],
      rows: matches.map((match, i) => [String(i + 1), match.match, String(match.index), ...match.groups]) },
    copyText: matches.map(match => match.match).join("\n"),
  };
}

/** SHA-256, SHA-1 and MD5 of a file, read in chunks off the main thread. */
export async function hashFile(path) {
  const { size, type } = await IOUtils.stat(path);
  if (type === "directory") throw new Error("Choose a file, not a folder.");
  if (size > FILE_LIMIT) throw new Error("That file is larger than 4 GB.");
  const algorithms = HASHES.map(([id]) => id);
  const chunks = Math.ceil(size / CHUNK);
  // Step 0 starts, steps 1…chunks feed the file, then one asks for the digests.
  const digests = await inWorker(step => {
    if (step === 0) return { type: "hash-start", algorithms };
    if (step <= chunks) {
      const offset = (step - 1) * CHUNK;
      return IOUtils.read(path, { offset, maxBytes: Math.min(CHUNK, size - offset) }).then(bytes => ({ type: "hash-chunk", bytes: bytes.buffer }));
    }
    return step === chunks + 1 ? { type: "hash-end" } : null;
  }, { timeout: 30000 });
  return { columns: ["Hash", "Value"], rows: HASHES.map(([id, name]) => [name, digests[id]]) };
}

function filePicker(win, title) {
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  picker.init(win.browsingContext, title, Ci.nsIFilePicker.modeOpen);
  return new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null)));
}

/** Command ids stay stable: recents and pins use them. Format JSON keeps
 * the id it had before the formatter grew. */
export const commandId = id => id === "json-format" ? "format-json" : `text-${id}`;

/** Every transform as a ⌘K command for the selection or typed text, plus
 * Hash a File. */
export function formatterCommands() {
  const specs = TRANSFORMS.map((transform, index) => {
    const schema = transformForm(transform);
    const simple = !transform.second && !transform.required && !Object.keys(transform.options ?? {}).length;
    return {
      id: commandId(transform.id), title: transform.title, description: transform.description, icon: ICONS[transform.id] ?? "paragraph",
      group: "Text", order: transform.id === "json-format" ? 6 : 30 + index, private: true, contexts: ["text"], aliases: transform.aliases, formatter: transform.id,
      // The two tools that suit the selected text lead "For the selection".
      fits: context => { const at = suggestTransforms(context?.text).slice(0, 2).indexOf(transform.id); return at < 0 ? -1 : 10 - at; },
      // With text selected, a transform without options runs at once.
      form: ctx => simple && ctx?.context?.text?.trim() ? null : schema,
      defaults: ctx => ({ text: ctx?.context?.text?.trim() || undefined }),
      run: async (_ctx, values) => {
        if (!String(values.text ?? "").trim()) throw new Error("Select or paste some text first.");
        const { text, ...options } = values;
        return transformText(transform.id, text, options);
      },
    };
  });
  specs.push({
    id: "text-hash-file", title: "Hash a File…", description: "SHA-256, SHA-1 and MD5 of a file on this Mac", icon: "hash", group: "Text",
    order: TRANSFORMS.length, aliases: ["checksum file", "sha256 file", "md5 file", "verify download"],
    run: async ctx => {
      const path = await filePicker(ctx.win, "Hash a File");
      if (!path) return { keepOpen: true };
      const table = await hashFile(path);
      return { table, title: PathUtils.filename(path), copyText: table.rows[0][1], notebook: !lazy.PrivateBrowsingUtils.isWindowPrivate(ctx.win) };
    },
  });
  return specs;
}

const ICONS = {
  "json-format": "braces", "json-minify": "braces", "json-validate": "check", "json-inspect": "braces", "json-to-yaml": "braces", "yaml-to-json": "braces",
  "xml-format": "code", "html-format": "code", "sql-format": "code", "csv-table": "table", diff: "diff", case: "paragraph", whitespace: "paragraph",
  "sort-lines": "list", "dedupe-lines": "list", regex: "search", "base64-encode": "code", "base64-decode": "code", "url-encode": "link", "url-decode": "link",
  "url-inspect": "link", "clean-link": "link", hash: "hash", qr: "qr", "text-stats": "paragraph", timestamp: "clock",
};

/** For clipboard history and the selection: the commands that suit `text`. */
export function suggestedCommands(text, limit = 4) {
  return suggestTransforms(text).slice(0, limit).map(commandId);
}

/** MCP: utils_transform_text, answered by the browser so apps get the same
 * engine as ⌘K. Images come back as SVG text. */
export async function answerTransform({ transform, input, options }) {
  const result = await transformText(String(transform ?? ""), String(input ?? ""), options && typeof options === "object" ? options : {});
  const out = { title: result.title ?? null };
  if (result.table) out.table = result.table;
  if (result.svg) out.svg = result.svg;
  if (result.diff) out.diff = result.diff;
  out.text = result.svg ? result.copyText : result.table && !result.text ? [result.table.columns, ...result.table.rows].map(row => row.join("\t")).join("\n") : String(result.text ?? result.copyText ?? "");
  return out;
}
