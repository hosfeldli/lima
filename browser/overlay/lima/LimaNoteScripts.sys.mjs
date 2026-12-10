/* Note scripts, the browser's half (the editor's half is ui/note-scripts.js;
 * the threat model is docs/architecture/note-scripts.md):
 *
 * - fetchJSON: the only network a script ever gets. The browser fetches,
 *   not the sandbox: only hosts you granted to that note, HTTPS (or HTTP to
 *   this Mac), no cookies, sign-ins or referrer, no redirects, 10 seconds
 *   and 1 MB at most, and the answer must be JSON.
 * - Scheduled runs (Automations' "Run a note script" step): the note's
 *   approved script runs in the same sandbox (QuickJS in a worker) with the
 *   note's permissions. A run that needs a permission you haven't given
 *   stops and says which; nothing asks while you're away.
 * Nothing here runs unless a note's script or an automation asks. */
import { applyTableChanges, declaredFunctions, fetchPermission, hasGrant, LIMITS, noteTables, scriptBlocks, scriptsHash, scriptStatus, permissionLabel }
  from "resource://lima/ui/note-scripts.sys.mjs";
import { ScriptHost } from "resource://lima/ui/note-script-host.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** SHA-256 for scriptsHash: Web Crypto where this global has it, else
 * Gecko's own hasher. */
const subtle = globalThis.crypto?.subtle ?? {
  async digest(_algorithm, bytes) {
    const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
    hasher.init(Ci.nsICryptoHash.SHA256);
    hasher.update(bytes, bytes.length);
    return Uint8Array.from(hasher.finish(false), c => c.charCodeAt(0)).buffer;
  },
};

/** The grants a note's scripts have on this Mac (the runtime keeps them). */
async function noteState(noteId) {
  const state = await lazy.LimaBridge.request("notes.scripts.state", { id: String(noteId ?? "") });
  return { approved: state?.approved ?? null, grants: Array.isArray(state?.grants) ? state.grants : [], paused: !!state?.paused };
}

/** Reads at most `limit` bytes of a response, or throws. */
async function boundedText(response, limit) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new Error(`The response is larger than ${Math.round(limit / 1024)} KB.`);
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { reader.cancel().catch(() => {}); throw new Error(`The response is larger than ${Math.round(limit / 1024)} KB.`); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

/** lima.fetchJSON for note `noteId`: checks the grant here too (the
 * sandbox checked it first), then fetches as described above. */
async function fetchJSON(noteId, url) {
  const permission = fetchPermission(url);
  if (!permission) throw new Error("lima.fetchJSON takes an https:// address (or http://localhost).");
  const state = await noteState(noteId);
  if (state.paused) throw new Error("This note's scripts are paused.");
  if (!hasGrant(state.grants, permission)) throw new Error(`This note's scripts may not ${permissionLabel(permission).toLowerCase()}.`);
  const controller = new AbortController();
  const timer = lazy.setTimeout(() => controller.abort(), LIMITS.fetchTimeoutMs);
  try {
    const response = await fetch(url, {
      method: "GET", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error", mode: "cors",
      headers: { Accept: "application/json" }, signal: controller.signal,
    });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}.`);
    const text = await boundedText(response, LIMITS.fetchBytes);
    try { return JSON.parse(text); } catch { throw new Error(`${new URL(url).host} didn't answer with JSON.`); }
  } catch (error) {
    if (error?.name === "AbortError") throw new Error(`${new URL(url).host} took longer than ${LIMITS.fetchTimeoutMs / 1000} seconds.`);
    throw new Error(String(error?.message ?? error).replace(/^NetworkError when attempting to fetch resource\.?/, `Couldn't reach ${new URL(url).host}.`));
  } finally {
    lazy.clearTimeout(timer);
  }
}

// MARK: Scheduled runs

let host = null;
let idleTimer = null;
function scheduledHost() {
  host ??= new ScriptHost({
    // A ChromeWorker: the worker removes its own network and file access
    // before any script runs, and scripts run inside QuickJS, which sees
    // none of the worker's globals.
    createWorker: () => new ChromeWorker("resource://lima/ui/note-script-worker.js"),
    fetchJSON: (url, context) => fetchJSON(context.noteId, url),
    timers: { setTimeout: lazy.setTimeout, clearTimeout: lazy.clearTimeout },
  });
  // The worker goes a minute after the last run.
  lazy.clearTimeout(idleTimer);
  idleTimer = lazy.setTimeout(() => host?.terminate(), 60_000);
  return host;
}

/** Runs `fn` (onSchedule by default) from note `noteId`'s scripts, as the
 * Automations step does. Resolves { value, console, changedTables, copied }
 * or throws with what stopped it. */
async function runScheduled(noteId, fn = "onSchedule", { trigger = "schedule" } = {}) {
  const note = await lazy.LimaBridge.request("notes.get", { id: String(noteId ?? "") }).catch(() => null);
  if (!note || note.trashedAt) throw new Error("That note is gone.");
  if (note.secured) throw new Error("Scripts in a locked note run only while it's open.");
  const blocks = scriptBlocks(note.markdown);
  const state = await noteState(note.id);
  const status = scriptStatus(await scriptsHash(blocks, subtle), state);
  if (!status.run) {
    throw new Error(status.reason === "none" ? `“${note.title}” has no script.`
      : status.reason === "paused" ? `The scripts in “${note.title}” are paused.`
      : `The scripts in “${note.title}” are waiting for you to review them. Open the note to look.`);
  }
  const block = blocks.find(item => declaredFunctions(item.source).some(declared => declared.name === fn));
  if (!block) throw new Error(`No script in “${note.title}” has a function named ${fn}.`);
  const tables = state.grants.some(grant => grant.startsWith("tables.")) ? noteTables(note.markdown) : [];
  const result = await scheduledHost().run({
    source: block.source, calls: [{ name: fn }], grants: state.grants,
    tables: tables.map(table => ({ index: table.index, name: table.name, headers: table.headers, rows: table.rows })),
    note: { title: note.title, trigger }, state: {},
  }, { noteId: note.id });
  if (result.needs?.length) throw new Error(`The script needs permission to ${result.needs.map(permissionLabel).map(text => text.replace(/^\w/, c => c.toLowerCase())).join(" and ")}. Open “${note.title}” and run it once to allow it.`);
  if (!result.ok) throw new Error(`${result.error?.line ? `Line ${result.error.line}: ` : ""}${result.error?.message ?? "The script failed."}`);
  let changedTables = 0;
  if (result.changes?.tables?.length) {
    const markdown = applyTableChanges(note.markdown, result.changes.tables);
    if (markdown !== note.markdown) {
      await lazy.LimaBridge.request("notes.apply", { id: note.id, edits: [{ setMarkdown: { _0: markdown } }], baseRevision: note.revision, author: "agent:note-script" });
      changedTables = result.changes.tables.length;
    }
  }
  let copied = false;
  if (typeof result.changes?.clipboard === "string") {
    Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(result.changes.clipboard);
    copied = true;
  }
  return { value: result.value, console: result.console ?? [], changedTables, copied, note: note.title, restarts: host?.restarts ?? 0 };
}

export const LimaNoteScripts = {
  fetchJSON,
  runScheduled,
  /** For tests: the scheduled-run sandbox's state. */
  get host() { return host; },
};
