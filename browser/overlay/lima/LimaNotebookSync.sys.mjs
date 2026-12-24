/* The Notebook's CRDT history, and encrypted sync between your Macs.
 *
 * History: each note has a Yjs document beside its Markdown (ui/note-crdt.sys.mjs),
 * journalled sealed by the runtime (notes.crdt.*). This module is its one
 * owner: when a note is saved by anyone (the editor, an AI app, the classic
 * editor, sync) it brings the journal's saved state up to the stored note:
 * it commits the editor's pending edits whose save landed, or records a
 * change made elsewhere as one update. One owner, one queue per note, so
 * no change is ever recorded twice. The editor asks for the same thing
 * (`noteHistory` / adopt) before it reads the journal.
 *
 * Sync (Settings → Data → "Sync the Notebook between your Macs", off by
 * default): after a note's history moves, what's new goes, sealed with your
 * sync code, to this Mac's log on Lima's relay (NotebookSync.swift,
 * SyncRelay.swift), which can't read it. When the Notebook opens, or the
 * relay says another Mac changed a note, the other Macs' logs are read and
 * merged by Yjs, and each note that changed is saved. Nothing runs on a timer and nothing runs
 * while Lima is closed. Locked notes never sync.
 *
 * Recently Deleted syncs too: a note moved there, or back, sends a record
 * with only that (`x`: when it went, or 0 when it came back) and an update
 * that changes nothing, so a Lima that doesn't know `x` merges it harmlessly.
 * Another device's newest move wins unless the note changed here since. */
import { parseNote, SCHEMA_SPEC, serializeNote } from "resource://lima/ui/note-format.sys.mjs";
import { adoptStored, changes, COMPACT_AFTER, fromBase64, keepUntouched, NoteCRDT, toBase64 } from "resource://lima/ui/note-crdt.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

// Whether sync is on lives in the runtime (it holds the code), read once per session.
let syncOn = null;
/** A note's log entries are folded into one state past this size. */
const LOG_COMPACT_BYTES = 4_000_000;
/** A save goes this long after the last one (the editor saves as you pause). */
const PUSH_AFTER_MS = 120;
/** A push from the relay: what one Mac sends together is read together. */
const PULL_AFTER_MS = 30;

let PM = null, schema = null;
/** The vendored ProseMirror + Yjs bundle (a classic script), loaded the
 * first time a note's history is needed. */
function bundle() {
  if (!PM) {
    const scope = { crypto, console, navigator: undefined, document: undefined };
    Services.scriptloader.loadSubScript("resource://lima/ui/vendor/prosemirror.js", scope);
    PM = scope.LimaProseMirror;
    schema = new PM.Schema(SCHEMA_SPEC);
  }
  return PM;
}

function documentOf(markdown) {
  const parsed = parseNote(markdown);
  const nodes = parsed.blocks.map(block => schema.nodeFromJSON(block.json));
  return { parsed, nodes, doc: schema.node("doc", null, nodes.length ? nodes : [schema.nodes.paragraph.create()]) };
}

const call = (method, params) => lazy.LimaBridge.request(method, params);
const log = message => console.warn(`Lima Notebook sync: ${message}`);

// One queue per note.
const queues = new Map();
function queued(id, task) {
  const next = (queues.get(id) ?? Promise.resolve()).then(task, task);
  const settled = next.catch(() => {});
  queues.set(id, settled);
  settled.then(() => { if (queues.get(id) === settled) queues.delete(id); });
  return next;
}

/** Brings note `id`'s journal up to the stored note. Returns its CRDT and
 * the journal, or null for a locked or missing note. */
async function adoptNow(id, note = null) {
  bundle();
  note ??= await call("notes.get", { id }).catch(() => null);
  if (!note || note.secured || note.trashedAt) return null;
  const journal = await call("notes.crdt.get", { id });
  const { doc } = documentOf(note.markdown ?? "");
  const result = adoptStored(PM, schema, { journal, doc, seed: `${id}\u0000${note.markdown ?? ""}` });
  if (result.started) {
    await call("notes.crdt.append", { id, update: toBase64(result.started), revision: note.revision });
  } else if (result.commit.length) {
    await call("notes.crdt.commit", { id, updates: result.commit, revision: note.revision });
  } else if (result.update) {
    const { count } = await call("notes.crdt.append", { id, update: toBase64(result.update), revision: note.revision });
    if (count > COMPACT_AFTER) await call("notes.crdt.replace", { id, state: toBase64(result.crdt.state()), revision: note.revision });
  } else if (journal?.revision !== note.revision) {
    await call("notes.crdt.commit", { id, updates: [], revision: note.revision });
  }
  return { crdt: result.crdt, journal: await call("notes.crdt.get", { id }), note };
}

const enabled = async () => (syncOn ??= !!(await call("notes.sync.status").catch(() => ({}))).enabled);

/** Sends what's new in note `id`'s history to this Mac's sync log. */
async function pushNow(id, adopted) {
  if (!adopted) return;
  const { crdt, journal, note } = adopted;
  const update = crdt.since(journal?.pushed ? fromBase64(journal.pushed) : undefined);
  // A rename you made goes too (on its own when only the title changed),
  // only when you made it: the newest rename wins on every Mac.
  const named = !note.automaticTitle && !!note.title;
  const known = titlesSent.get(id);
  if (!known) titlesSent.set(id, { title: note.title, at: 0 });
  const renamed = named && !!known && known.title !== note.title;
  if (!changes(PM.Y, update) && !renamed) return;
  const { logBytes } = await call("notes.sync.push", { records: [{ n: id, u: toBase64(update), t: note.title, ...(renamed ? { s: true } : {}) }] });
  if (renamed) titlesSent.set(id, { title: note.title, at: Date.now() });
  await call("notes.crdt.replace", { id, state: toBase64(crdt.state()), pushed: toBase64(crdt.vector()) });
  // Rewriting the whole log waits for an idle moment on power (LimaBackground).
  if (logBytes > LOG_COMPACT_BYTES) lazy.LimaBackground.run("notebook-compact", signal => compactLog(signal));
}

/** Rewrites this Mac's log as each note's whole state. */
async function compactLog(signal = null) {
  const records = [];
  for (const note of await call("notes.list")) {
    if (signal?.aborted) return; // a key or click: compact at the next idle moment
    if (note.secured || note.trashedAt) continue;
    const adopted = await queued(note.id, () => adoptNow(note.id));
    if (adopted) records.push({ n: note.id, u: toBase64(adopted.crdt.state()), t: note.title });
  }
  await call("notes.sync.compact", { records });
}

/** Merges one note's updates from other devices and saves it if it changed.
 * Returns whether it did. */
async function mergeContent(id, note, list, fresh) {
  const updates = list.map(record => record.u);
  let crdt;
  if (fresh) {
    crdt = new NoteCRDT(PM, schema);
  } else {
    const adopted = await adoptNow(id, note);
    if (!adopted) return false;
    crdt = adopted.crdt;
  }
  crdt.apply(updates);
  for (const update of updates) await call("notes.crdt.append", { id, update });
  const merged = crdt.toDoc();
  const opened = documentOf(note.markdown ?? "");
  const edits = [];
  if (!merged.eq(opened.doc)) edits.push({ setMarkdown: { _0: serializeNote(keepUntouched(merged, opened.nodes), opened.parsed, opened.nodes) } });
  // The newest rename, unless this Mac renamed it later (or hasn't sent its own yet).
  const named = list.filter(record => record.s && record.t).sort((a, b) => (a.a ?? 0) - (b.a ?? 0)).at(-1);
  const known = titlesSent.get(id);
  const renamedHere = !!known && !note.automaticTitle && (known.title !== note.title || known.at > (named?.a ?? 0));
  let took = null;
  if (named && named.t !== note.title && !renamedHere) {
    edits.push({ setTitle: { _0: named.t } });
    took = { title: named.t, at: named.a ?? 0 };
  } else if (!note.markdown && list.at(-1).t && note.title !== list.at(-1).t) {
    edits.push({ setTitle: { _0: list.at(-1).t } });
  }
  if (!edits.length) return false;
  const saved = await call("notes.apply", { id, edits, baseRevision: note.revision, author: "user" });
  if (took) titlesSent.set(id, took);
  await call("notes.crdt.commit", { id, updates: [], revision: saved.revision });
  return true;
}

/** Merges records (from other Macs' logs or an import) into the notes they
 * belong to, and saves each note that changed. Returns how many changed. */
async function mergeRecords(records) {
  bundle();
  const byNote = new Map();
  for (const record of records) {
    if (!byNote.has(record.n)) byNote.set(record.n, []);
    byNote.get(record.n).push(record);
  }
  let changed = 0;
  for (const [id, list] of byNote) {
    await queued(id, async () => {
      let note = await call("notes.get", { id }).catch(() => null);
      if (note?.secured) return;
      // The newest move to or from Recently Deleted, and the edits.
      const moved = list.filter(record => record.x != null).sort((a, b) => (a.a ?? 0) - (b.a ?? 0)).at(-1);
      const content = list.filter(record => record.x == null);
      let fresh = false;
      if (!note) {
        // Deleted elsewhere before this Mac ever had it: nothing to make.
        if (!content.length) return;
        // A note another Mac made: here under its id, its history exactly
        // as that Mac sent it (no starting state of this Mac's own).
        note = await call("notes.sync.adopt", { id, title: content.at(-1).t ?? "", markdown: "" });
        fresh = true;
      }
      const editedHere = fresh ? 0 : note.modifiedAt ?? 0;
      if (note.trashedAt) {
        // Back from Recently Deleted elsewhere, after it went there here.
        if (!(moved && moved.x === 0 && (moved.a ?? 0) > note.trashedAt)) return;
        trashSent.set(id, false);
        note = await call("notes.restore", { id });
        changed++;
      }
      if (content.length && await mergeContent(id, note, content, fresh)) changed++;
      // Moved to Recently Deleted elsewhere, unless it changed here since.
      if (moved?.x > 0 && editedHere <= (moved.a ?? 0)) {
        trashSent.set(id, true);
        await call("notes.trash", { id });
        changed++;
      }
    }).catch(error => log(`merge ${id}: ${error}`));
  }
  return changed;
}

/** Whether each note was last known to be in Recently Deleted (sent, taken
 * in, or as listed when sync first needed it), so a move is sent once. */
const trashSent = new Map();
let trashListed = null;

/** Sends a move of note `id` to or from Recently Deleted, once. */
async function sendTrash(id) {
  // The note this is for changed just now: what the list says of it is already the change.
  trashListed ??= call("notes.list").then(list => {
    for (const item of list ?? []) if (item.id !== id && !trashSent.has(item.id)) trashSent.set(item.id, !!(item.trashedAt || item.trashed));
  }).catch(() => {});
  await trashListed;
  const note = await call("notes.get", { id }).catch(() => null);
  if (!note || note.secured) return;
  const trashed = !!note.trashedAt;
  if (trashSent.get(id) === trashed || (!trashed && !trashSent.has(id))) {
    trashSent.set(id, trashed);
    return;
  }
  await call("notes.sync.push", { records: [{ n: id, u: EMPTY_UPDATE, t: note.title, x: trashed ? note.trashedAt : 0 }] });
  trashSent.set(id, trashed);
}

/** Yjs's update that changes nothing. */
const EMPTY_UPDATE = "AAA=";

/** Each note's title as this Mac last sent or took it, and when it was
 * renamed (this run): { title, at }. */
const titlesSent = new Map();

let listening = false;
const soon = new Map();
let pulling = null, pullAgain = false;

export const LimaNotebookSync = {
  /** Keeps every note's history in step as notes are saved. Cheap until a
   * note changes: the bundle loads on first use. */
  start() {
    if (listening) return;
    listening = true;
    lazy.LimaBridge.onEvent(message => {
      // Lima's relay says another Mac changed a note: merge it in a moment.
      if (message?.event === "sync.remote" && message.data?.what === "notebook") {
        lazy.clearTimeout(soon.get("\u0000pull"));
        soon.set("\u0000pull", lazy.setTimeout(() => { soon.delete("\u0000pull"); this.pull().catch(error => log(`pull: ${error}`)); }, PULL_AFTER_MS));
      }
    });
    lazy.LimaBridge.onEvent(message => {
      if (message?.event !== "notes.changed" || !message.data?.id || message.data.secured) return;
      const id = message.data.id;
      // Saves come in bursts while you type; the editor commits its own first.
      lazy.clearTimeout(soon.get(id));
      soon.set(id, lazy.setTimeout(() => {
        soon.delete(id);
        queued(id, async () => {
          const adopted = await adoptNow(id);
          if (await enabled()) {
            await pushNow(id, adopted);
            await sendTrash(id);
          }
        }).catch(error => log(`history ${id}: ${error}`));
      }, PUSH_AFTER_MS));
    });
  },

  /** The editor's request: the journal matches the stored note. */
  adopt(id) {
    return queued(id, async () => { await adoptNow(id); return true; });
  },

  /** Reads the other Macs' logs and merges them. A Mac that just moved
   * from iCloud Drive to Lima's relay first sends every note's state once,
   * so a Mac that joins later finds the whole Notebook there. */
  pull() {
    // One at a time; a push that comes meanwhile reads again right after.
    if (pulling) { pullAgain = true; return pulling; }
    pulling = (async () => {
      try {
        let result;
        do {
          pullAgain = false;
          result = await this.pullOnce();
        } while (pullAgain);
        return result;
      } finally {
        pulling = null;
      }
    })();
    return pulling;
  },

  async pullOnce() {
    if (!(await enabled())) return { changed: 0 };
    const status = await call("notes.sync.status").catch(() => ({}));
    if (status.needsSnapshot) await this.snapshot().catch(error => log(`snapshot: ${error}`));
    const { records, cursors } = await call("notes.sync.pull");
    const changed = await mergeRecords(records);
    await call("notes.sync.ack", { cursors });
    return { changed, records: records.length };
  },

  /** Every note's whole state as this Mac's log, under a new generation. */
  async snapshot() {
    const records = [];
    for (const note of await call("notes.list")) {
      if (note.secured || note.trashedAt) continue;
      const adopted = await queued(note.id, () => adoptNow(note.id));
      if (adopted) records.push({ n: note.id, u: toBase64(adopted.crdt.state()), t: note.title });
    }
    await call("notes.sync.compact", { records });
    return records.length;
  },

  async status() {
    const status = await call("notes.sync.status");
    syncOn = !!status.enabled;
    return status;
  },

  /** Turns sync on (a new code, or the code from your other Mac), then
   * sends every note's history and reads what's there. */
  async enable(code = "") {
    const result = await call("notes.sync.enable", code ? { code } : {});
    syncOn = true;
    for (const note of await call("notes.list")) {
      if (note.secured || note.trashedAt) continue;
      await queued(note.id, async () => pushNow(note.id, await adoptNow(note.id))).catch(error => log(`first push ${note.id}: ${error}`));
    }
    const pulled = await this.pull();
    return { code: result.code, ...pulled };
  },

  async disable({ forget = false } = {}) {
    syncOn = false;
    await call("notes.sync.disable", { forget });
  },

  code: () => call("notes.sync.code"),

  /** Every note's history in one file, sealed with a code, for moving a
   * Notebook by hand. Returns the file and the code that opens it. */
  async exportTo(path, code = undefined) {
    const records = [];
    for (const note of await call("notes.list")) {
      if (note.secured || note.trashedAt) continue;
      const adopted = await queued(note.id, () => adoptNow(note.id));
      if (adopted) records.push({ n: note.id, u: toBase64(adopted.crdt.state()), t: note.title });
    }
    const result = await call("notes.sync.export", { path, records, ...(code ? { code } : {}) });
    return { ...result, notes: records.length };
  },

  async importFrom(path, code) {
    const { records } = await call("notes.sync.import", { path, code });
    return { changed: await mergeRecords(records), notes: new Set(records.map(record => record.n)).size };
  },
};
