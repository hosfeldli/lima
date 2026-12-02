// The ProseMirror modules the Notes editor uses, as one global
// (LimaProseMirror). Bundled by browser/scripts/vendor_prosemirror.sh.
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
