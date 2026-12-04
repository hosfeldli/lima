/* The Notebook's CRDT: a Yjs document under each note, kept in step with
 * the editor's ProseMirror state (note-editor.js) and with the stored
 * Markdown (note-format.sys.mjs), which stays the note's format.
 *
 * The editor keeps its own state and plugins; after each change it records
 * the new document into Yjs (y-prosemirror's updateYFragment diffs it into
 * the Y.XmlFragment, down to characters inside a paragraph). The update that
 * makes is what's journalled (a crash mid-edit loses nothing that reached
 * the journal) and what's synced between Macs. Edits made elsewhere from the
 * same starting point, by another Mac, an AI app or another window, are
 * recorded on a copy of that starting point by another Yjs client and merged
 * in, so both sides' edits survive without a conflict.
 *
 * Pure: `PM` is the vendored bundle (LimaProseMirror, which carries `Y` and
 * the y-prosemirror functions), so Node tests and chrome modules use it too. */

/** The Y.XmlFragment that holds a note. */
export const FRAGMENT = "note";
/** A journal this long is folded into one state. */
export const COMPACT_AFTER = 200;

export const toBase64 = bytes => {
  let text = "";
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
};
export const fromBase64 = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));

export class NoteCRDT {
  constructor(PM, schema) {
    this.PM = PM;
    this.Y = PM.Y;
    this.schema = schema;
    this.doc = new this.Y.Doc();
    this.fragment = this.doc.getXmlFragment(FRAGMENT);
    this.meta = { mapping: new Map(), isOMark: new Map() };
  }

  get empty() { return this.fragment.length === 0; }

  /** Applies updates (Uint8Array or base64) from the journal, another Mac or
   * a merge. Yjs ignores what it already has, so applying twice is harmless. */
  apply(updates) {
    if (!updates?.length) return;
    this.doc.transact(() => {
      for (const update of updates) this.Y.applyUpdate(this.doc, typeof update === "string" ? fromBase64(update) : update);
    }, "remote");
    // The remembered pairing of Y elements and nodes may be stale now; the
    // next record compares by content instead.
    this.meta = { mapping: new Map(), isOMark: new Map() };
  }

  /** Records `doc` (a ProseMirror document) as the note's content. Returns
   * the update that made, or null when nothing changed. */
  record(doc) {
    const before = this.Y.encodeStateVector(this.doc);
    this.doc.transact(() => this.PM.updateYFragment(this.doc, this.fragment, doc, this.meta), "local");
    const update = this.Y.encodeStateAsUpdate(this.doc, before);
    return changes(this.Y, update) ? update : null;
  }

  /** The note's content as a ProseMirror document. */
  toDoc() {
    const doc = this.PM.yXmlFragmentToProseMirrorRootNode(this.fragment, this.schema);
    return doc.childCount ? doc : this.schema.node("doc", null, [this.schema.nodes.paragraph.create()]);
  }

  /** Everything, as one update (what the journal compacts to). */
  state() { return this.Y.encodeStateAsUpdate(this.doc); }
  vector() { return this.Y.encodeStateVector(this.doc); }
  /** What happened after `vector` (base64 or bytes), as one update. */
  since(vector) {
    return this.Y.encodeStateAsUpdate(this.doc, typeof vector === "string" ? fromBase64(vector) : vector ?? undefined);
  }

  /** A copy with its own Yjs client: edits recorded on it merge back as
   * someone else's. */
  fork() {
    const copy = new NoteCRDT(this.PM, this.schema);
    copy.apply([this.state()]);
    return copy;
  }
}

/** Does an update change anything? */
export function changes(Y, update) {
  const { structs, ds } = Y.decodeUpdate(update);
  return structs.length > 0 || ds.clients.size > 0;
}

/** A Yjs client id from text (FNV-1a), never 0. */
export function clientFor(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return (hash >>> 0) || 1;
}

/** A note's first update, the same bytes wherever it's made: one client
 * named by the note and its text, so two Macs (or a Mac twice) starting the
 * same note's history make one history, not two copies of the text. */
export function seedUpdate(PM, schema, doc, seed) {
  const crdt = new NoteCRDT(PM, schema);
  crdt.doc.clientID = clientFor(seed);
  return crdt.record(doc);
}

/** A CRDT for a note from its journal (base64 or bytes), or (the first
 * time) seeded from the document as opened. */
export function openCRDT(PM, schema, { journal = [], doc, seed = "" }) {
  const crdt = new NoteCRDT(PM, schema);
  crdt.apply(journal);
  const started = crdt.empty && doc ? seedUpdate(PM, schema, doc, seed) : null;
  if (started) crdt.apply([started]);
  return { crdt, started };
}

/** What the journal needs so its saved state is the note as stored now:
 *   - nothing, when it already is;
 *   - `commit`: the editor's pending edits whose save landed (the longest
 *     run of them that reaches the stored note);
 *   - `update`: otherwise the note changed elsewhere (an AI app, the
 *     classic editor, Lima while the journal was off), recorded as one
 *     update on the saved state, so edits pending elsewhere merge with it.
 * `journal` is { updates, pending }, `doc` the stored note as a document. */
export function adoptStored(PM, schema, { journal, doc, seed = "" }) {
  const { crdt, started } = openCRDT(PM, schema, { journal: journal?.updates ?? [], doc, seed });
  if (started) return { started, commit: [], update: null, crdt };
  if (crdt.toDoc().eq(doc)) return { started: null, commit: [], update: null, crdt };
  const pending = journal?.pending ?? [];
  if (pending.length) {
    const trial = new NoteCRDT(PM, schema);
    trial.apply([crdt.state()]);
    let reached = 0;
    pending.forEach((update, index) => {
      trial.apply([update]);
      if (trial.toDoc().eq(doc)) reached = index + 1;
    });
    if (reached) {
      crdt.apply(pending.slice(0, reached));
      return { started: null, commit: pending.slice(0, reached), update: null, crdt };
    }
  }
  return { started: null, commit: [], update: crdt.record(doc), crdt };
}

/** `doc` with each top-level block that equals one in `nodes` (the blocks
 * as opened) replaced by that very node, so serializeNote writes untouched
 * blocks back byte for byte after a merge rebuilt them. */
export function keepUntouched(doc, nodes = []) {
  const byText = new Map();
  for (const node of nodes) {
    const key = `${node.type.name}\u0000${node.textContent}`;
    if (!byText.has(key)) byText.set(key, []);
    byText.get(key).push(node);
  }
  const used = new Set();
  const children = [];
  doc.forEach(child => {
    const match = (byText.get(`${child.type.name}\u0000${child.textContent}`) ?? []).find(node => !used.has(node) && node.eq(child));
    if (match) used.add(match);
    children.push(match ?? child);
  });
  return doc.type.create(doc.attrs, children);
}

/** The smallest replacement that turns `from` into `to` at the top level:
 * the range of blocks that differ, for a transaction that keeps the cursor
 * where it was in the blocks around it. Null when they're the same. */
export function changedRange(from, to) {
  let start = 0;
  while (start < from.childCount && start < to.childCount && from.child(start).eq(to.child(start))) start++;
  if (start === from.childCount && start === to.childCount) return null;
  let endFrom = from.childCount, endTo = to.childCount;
  while (endFrom > start && endTo > start && from.child(endFrom - 1).eq(to.child(endTo - 1))) { endFrom--; endTo--; }
  const offset = index => { let pos = 0; for (let i = 0; i < index; i++) pos += from.child(i).nodeSize; return pos; };
  const nodes = [];
  for (let index = start; index < endTo; index++) nodes.push(to.child(index));
  return { from: offset(start), to: offset(endFrom), nodes };
}
