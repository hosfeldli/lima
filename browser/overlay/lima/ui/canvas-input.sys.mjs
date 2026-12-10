/* What a person brings to a canvas by hand, read the same way whether it
 * was pasted or dropped: images, links (a tab from the sidebar, an address
 * from the page or Finder), notes from the Notebook, plain text, or blocks
 * copied from a canvas. Each becomes the item an app would add with
 * canvas_add: text (Markdown, so a link is [title](url) and a note is
 * [[Title]]), image, or the copied blocks themselves. Pure, so it is tested
 * without a browser (browser/tests/canvas-input.test.mjs). */

import { linkTarget } from "./markdown-link.sys.mjs";

export const CANVAS_MIME = "application/x-lima-canvas";
export const NOTE_MIME = "text/lima-note";
const URL_PATTERN = /^https?:\/\/[^\s<>"]+$/i;

const clean = text => String(text ?? "").replace(/\r\n?/g, "\n").trim();
const escapeLabel = text => clean(text).replace(/([[\]\\])/g, "\\$1").replace(/\n+/g, " ");

/** A link as canvas text: [title](url), or the address alone. */
export function linkMarkdown(url, title = "") {
  const label = escapeLabel(title);
  const host = (() => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return ""; } })();
  return label && label !== url ? `[${label}](${linkTarget(url)})\n\n${host}` : `<${url}>`;
}

/** A link to a note, as canvas text. */
export const noteMarkdown = title => `[[${clean(title).replace(/[[\]]/g, "") || "Untitled"}]]`;

/** What a paste or drop holds, best first. `transfer` is a DataTransfer or
 * anything with `types`, `getData(type)` and optionally `files`. */
export function readTransfer(transfer) {
  const types = [...(transfer?.types ?? [])];
  const get = type => { try { return transfer.getData(type) ?? ""; } catch { return ""; } };
  const files = [...(transfer?.files ?? [])];
  const images = files.filter(file => /^image\//.test(file.type));
  if (types.includes(CANVAS_MIME)) {
    try {
      const copied = JSON.parse(get(CANVAS_MIME));
      if (Array.isArray(copied?.blocks) && copied.blocks.length) return [{ kind: "blocks", blocks: copied.blocks, connections: copied.connections ?? [] }];
    } catch {}
  }
  if (images.length) return images.map(file => ({ kind: "image", file, title: String(file.name ?? "").replace(/\.[^.]+$/, "") }));
  if (files.length) return [{ kind: "unsupported", count: files.length }];
  if (types.includes(NOTE_MIME)) {
    const ids = get(NOTE_MIME).split(",").map(id => id.trim()).filter(Boolean);
    if (ids.length) return ids.map(id => ({ kind: "note", id }));
  }
  // A tab from the sidebar or a link from a page: "address\ntitle" pairs.
  const mozURL = clean(get("text/x-moz-url"));
  if (mozURL) {
    const lines = mozURL.split("\n");
    const links = [];
    for (let i = 0; i < lines.length; i += 2) if (URL_PATTERN.test(lines[i].trim())) links.push({ kind: "link", url: lines[i].trim(), title: clean(lines[i + 1]) });
    if (links.length) return links;
  }
  const uris = clean(get("text/uri-list")).split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#") && URL_PATTERN.test(line));
  if (uris.length) return uris.map(url => ({ kind: "link", url, title: "" }));
  const text = clean(get("text/plain"));
  if (!text) return [];
  if (URL_PATTERN.test(text)) return [{ kind: "link", url: text, title: "" }];
  return [{ kind: "text", text: text.slice(0, 20_000) }];
}

/** Blocks and the connectors between them, ready to put on the clipboard. */
export function copyBlocks(note, ids) {
  const chosen = new Set(ids);
  // A frame brings what's in it.
  for (const block of note.blocks) if (block.groupID && chosen.has(block.groupID)) chosen.add(block.id);
  const blocks = note.blocks.filter(block => chosen.has(block.id)).map(block => ({ ...block }));
  const connections = note.connections.filter(connection => chosen.has(connection.from) && chosen.has(connection.to)).map(connection => ({ ...connection }));
  return { blocks, connections };
}

/** Copied blocks as edits that add fresh copies, their top-left at `at`
 * (or 24 px down and right of the originals), on top of everything. */
export function pasteEdits(copied, { at = null, topZ = 1, makeId = () => crypto.randomUUID() } = {}) {
  const blocks = copied.blocks ?? [];
  if (!blocks.length) return { edits: [], ids: [] };
  const left = Math.min(...blocks.map(block => block.x)), top = Math.min(...blocks.map(block => block.y));
  const [dx, dy] = at ? [Math.round(at.x - left), Math.round(at.y - top)] : [24, 24];
  const ids = new Map(blocks.map(block => [block.id, makeId()]));
  const frames = [...blocks].sort((a, b) => (a.type === "frame" ? -1 : 0) - (b.type === "frame" ? -1 : 0));
  let z = topZ;
  const edits = frames.map(block => ({ addBlock: { _0: { ...block, id: ids.get(block.id), x: block.x + dx, y: block.y + dy,
    z: block.type === "frame" ? block.z : z++, groupID: block.groupID && ids.has(block.groupID) ? ids.get(block.groupID) : null } } }));
  for (const connection of copied.connections ?? []) {
    if (ids.has(connection.from) && ids.has(connection.to)) edits.push({ connect: { _0: { ...connection, id: makeId(), from: ids.get(connection.from), to: ids.get(connection.to) } } });
  }
  return { edits, ids: [...ids.values()] };
}

/** The size an image takes on a canvas: canvas_add's rule (320 px wide at
 * most, never under 48), on the 8 px grid. */
export function imageSize(width, height) {
  const scale = Math.min(1, 320 / Math.max(1, width));
  const fit = value => Math.round(Math.max(24, Math.min(4000, Math.max(48, Math.round(value * scale)))) / 8) * 8;
  return { width: fit(width), height: fit(height) };
}

/** The size text takes on a canvas: canvas_add's rule for text. */
export function textSize(text) {
  const lines = Math.max(1, String(text).split("\n").length);
  const width = Math.min(480, Math.max(200, String(text).length * 7.5 / lines + 32));
  const height = Math.min(480, Math.max(48, lines * 22 + 24));
  return { width: Math.round(width / 8) * 8, height: Math.round(height / 8) * 8 };
}
