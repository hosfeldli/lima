// The Notebook on the phone: Lima's note format and its CRDT journal, used the
// way the Mac's LimaNotebookSync uses them. Lima's modules are imported as they
// are; this file only composes them.
import { countWords, parseNote, SCHEMA_SPEC, serializeNote, titleFromMarkdown } from "./shared/note-format.sys.mjs";
import { adoptStored, changes, COMPACT_AFTER, fromBase64, keepUntouched, NoteCRDT, toBase64 } from "./shared/note-crdt.sys.mjs";

let PM = null, schema = null, loading = null;

/** The vendored ProseMirror bundle (it carries Yjs and y-prosemirror), loaded
 * the first time a note's history is needed. */
function bundle() {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "./shared/vendor/prosemirror.js";
    script.onload = () => { PM = window.LimaProseMirror; schema = new PM.Schema(SCHEMA_SPEC); resolve(); };
    script.onerror = () => { loading = null; reject(new Error("The note engine didn't load.")); };
    document.head.append(script);
  });
  return loading;
}

/** As LimaNotebookSync's documentOf. */
function documentOf(markdown) {
  const parsed = parseNote(markdown);
  const nodes = parsed.blocks.map(block => schema.nodeFromJSON(block.json));
  return { parsed, nodes, doc: schema.node("doc", null, nodes.length ? nodes : [schema.nodes.paragraph.create()]) };
}

/** Brings a note's journal ({ updates, pending, revision, pushed }, updates in
 * base64) up to its stored Markdown, as the Mac's adoptNow does: seeded the
 * first time from the note's id and text, then one update per change. */
export async function adopt({ id, markdown, journal = null, revision = 0 }) {
  await bundle();
  const { doc } = documentOf(markdown);
  const result = adoptStored(PM, schema, { journal, doc, seed: `${id}\u0000${markdown}` });
  let updates = [...(journal?.updates ?? [])];
  let pending = [...(journal?.pending ?? [])];
  let update = null;
  if (result.started) update = toBase64(result.started);
  else if (result.commit.length) { updates.push(...result.commit); pending = pending.slice(result.commit.length); }
  else if (result.update) update = toBase64(result.update);
  if (update) updates.push(update);
  if (updates.length > COMPACT_AFTER) updates = [toBase64(result.crdt.state())];
  return { journal: { updates, pending, revision, pushed: journal?.pushed ?? null }, update };
}

/** The note a journal holds, written back over `markdown` (the note as stored)
 * so untouched blocks keep their exact text. What a merge from another device
 * will save. */
export async function replay({ journal, markdown = "" }) {
  await bundle();
  const crdt = new NoteCRDT(PM, schema);
  crdt.apply(journal?.updates ?? []);
  const opened = documentOf(markdown);
  return serializeNote(keepUntouched(crdt.toDoc(), opened.nodes), opened.parsed, opened.nodes);
}

/** What's new in a journal since it was last sent (`pushed`), as the Mac's
 * pushNow finds it: the update, whether it changes anything, and the whole
 * state and its vector (what the journal keeps once it's sent). */
export async function outgoing({ journal }) {
  await bundle();
  const crdt = new NoteCRDT(PM, schema);
  crdt.apply(journal?.updates ?? []);
  const update = crdt.since(journal?.pushed ? fromBase64(journal.pushed) : undefined);
  return { update: toBase64(update), changed: changes(PM.Y, update), state: toBase64(crdt.state()), vector: toBase64(crdt.vector()) };
}

/** Merges updates from your other devices into a note, as the Mac's
 * mergeRecords does: the journal first brought up to the note as stored
 * (or, for a note another device made, its history exactly as sent, with no
 * starting state of the phone's own), the updates applied and kept, and the
 * merged note written back over the stored one so untouched blocks keep
 * their exact text. `markdown` in the answer is null when nothing changed. */
export async function merge({ id, markdown = "", journal = null, updates = [], fresh = false }) {
  await bundle();
  let crdt, kept = [...(journal?.updates ?? [])];
  const pending = [...(journal?.pending ?? [])];
  if (fresh) {
    crdt = new NoteCRDT(PM, schema);
    kept = [];
  } else {
    const result = adoptStored(PM, schema, { journal, doc: documentOf(markdown).doc, seed: `${id}\u0000${markdown}` });
    crdt = result.crdt;
    if (result.started) kept.push(toBase64(result.started));
    else if (result.commit.length) { kept.push(...result.commit); pending.splice(0, result.commit.length); }
    else if (result.update) kept.push(toBase64(result.update));
  }
  crdt.apply(updates);
  kept.push(...updates);
  if (kept.length > COMPACT_AFTER) kept = [toBase64(crdt.state())];
  const merged = crdt.toDoc();
  const opened = documentOf(markdown);
  const changedText = !merged.eq(opened.doc);
  return {
    journal: { updates: kept, pending, revision: journal?.revision ?? 0, pushed: journal?.pushed ?? null },
    markdown: changedText ? serializeNote(keepUntouched(merged, opened.nodes), opened.parsed, opened.nodes) : null,
  };
}

/** What the list shows for a note: its title as the store makes it, and its words. */
export function describe(markdown) {
  return { title: titleFromMarkdown(markdown), words: countWords(markdown) };
}

/** The note's top-level blocks, as Lima's format reads them (ProseMirror JSON). */
export function blocks(markdown) {
  return parseNote(markdown).blocks.map(block => block.json);
}
