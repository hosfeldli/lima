// The ProseMirror modules the Notes editor uses, as one global
// (LimaProseMirror), with Yjs and y-prosemirror for the Notebook's CRDT
// (note-crdt.sys.mjs). Bundled by browser/scripts/vendor_prosemirror.sh.
export * from "prosemirror-model";
export * from "prosemirror-state";
export * from "prosemirror-view";
export * from "prosemirror-transform";
export * from "prosemirror-commands";
export { keymap, keydownHandler } from "prosemirror-keymap";
export * from "prosemirror-history";
export * from "prosemirror-inputrules";
export * from "prosemirror-schema-list";
export * from "prosemirror-tables";
export { dropCursor } from "prosemirror-dropcursor";
export { gapCursor, GapCursor } from "prosemirror-gapcursor";
// The Notebook's CRDT: Yjs, and y-prosemirror's conversion between a
// ProseMirror document and a Y.XmlFragment. The sync plugin isn't used: the
// editor keeps its own state and records each change into Yjs.
export * as Y from "yjs";
export { updateYFragment, prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
