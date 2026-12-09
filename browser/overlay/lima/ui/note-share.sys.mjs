/* Sharing a note: what each way of sharing carries and leaves out, in plain
 * words. Pure (no DOM or Gecko), so `browser/tests` runs it in Node; the
 * share sheet itself is ui/note-share.js.
 *
 * A link carries the whole note in its fragment (after the #, which browsers
 * never send to a server), so it has a size limit: small images come along
 * while the link stays under it. Files (PDF, Markdown, HTML), macOS Share
 * and Copy carry images in full. */

/** The longest share link Lima makes. */
export const LINK_LIMIT = 60000;

const IMAGE = /!\[([^\]]*)\]\(lima-attachment:([^)\s]+)\)/g;
const EMBED = /^::embed\s+(\S+).*$/gm;

/** The note's attached images (not PDFs) and embedded pages. */
export function shareParts(markdown) {
  const text = String(markdown ?? "");
  const images = [...text.matchAll(IMAGE)].map(match => ({ alt: match[1], id: match[2] })).filter(image => !/\.pdf$/i.test(image.id));
  const files = [...text.matchAll(IMAGE)].filter(match => /\.pdf$/i.test(match[2])).length;
  const embeds = [...text.matchAll(EMBED)].map(match => match[1]);
  return { images, files, embeds };
}

/** The Markdown a link carries: images in `included` point at the copies the
 * link holds (`lima-shared:<id>`), the rest are marked as left out; an
 * embedded page becomes a plain link to it. */
export function linkMarkdown(markdown, included = new Set()) {
  return String(markdown ?? "")
    .replace(IMAGE, (whole, alt, id) => (included.has(id) ? `![${alt}](lima-shared:${id})` : `![${alt}](omitted)`))
    .replace(EMBED, (whole, url) => (/^https:\/\//.test(url) ? `[Embedded page: ${url}](${url})` : "[Embedded preview left out]"));
}

/** The note as files keep it: each image as a data URL (`images` maps id →
 * data URL); embedded pages as links. */
export function fileMarkdown(markdown, images = new Map()) {
  return String(markdown ?? "")
    .replace(IMAGE, (whole, alt, id) => (images.has(id) ? `![${alt}](${images.get(id)})` : whole))
    .replace(EMBED, (whole, url) => `[${url}](${url})`);
}

/** The JSON a link carries: version, title, Markdown and, when there are
 * any, the small images it holds ({ id: data URL }). Readers that predate
 * images ignore `i` and show "Image (not included)". */
export function linkPayload({ title, markdown, images = {} }) {
  const payload = { v: 1, t: String(title || "Untitled"), m: String(markdown ?? "") };
  if (Object.keys(images).length) payload.i = images;
  return payload;
}

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What the sheet says under each choice: what's left out, plainly, and who
 * can read it. `kind` is link | pdf | markdown | html | system | copy. */
export function leftOutLine(kind, { images = 0, includedImages = 0, files = 0, embeds = 0 } = {}) {
  if (kind === "link") {
    const out = [];
    if (images > includedImages) out.push(`${plural(images - includedImages, "image")} (too large for a link)`);
    if (files) out.push(plural(files, "attached PDF"));
    if (embeds) out.push(`${plural(embeds, "embedded preview")}, shown as a link`);
    return `${out.length ? `Left out: ${out.join(", ")}. ` : "Nothing is left out. "}Anyone with the link can read it.`;
  }
  const out = [];
  if (files) out.push(plural(files, "attached PDF"));
  if (embeds) out.push(`${plural(embeds, "embedded preview")}, shown as ${embeds === 1 ? "a link" : "links"}`);
  const left = out.length ? `Left out: ${out.join(", ")}.` : "Nothing is left out.";
  if (kind === "system") return `${left} Shares the note as a PDF through AirDrop, Messages, Mail or Notes.`;
  if (kind === "copy") return `${left} Pastes with its formatting and images into email or documents.`;
  return `${left} Images are included in the file.`;
}

/** Every way of sharing finishes, or says why not, within this long. */
export const SHARE_LIMIT_MS = 5000;
/** One attached image may take this long to read for a link or a file. */
export const IMAGE_LIMIT_MS = 1500;

/** `promise`, or an error with `message` once `ms` have passed. The work
 * itself may still finish later; whoever waits hears back in time. */
export function within(promise, ms, message, timers = globalThis) {
  let timer = 0;
  const late = new Promise((resolve, reject) => {
    timer = timers.setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([Promise.resolve(promise), late]).finally(() => timers.clearTimeout(timer));
}

/** What the sheet says when a way of sharing ran out of time. */
export const LATE = Object.freeze({
  link: "Lima couldn't make the link in time. Try again, or share the note as a PDF.",
  pdf: "Lima couldn't save the PDF in time. Try again.",
  system: "macOS's Share menu didn't open in time. Try again, or save a PDF.",
  copy: "Lima couldn't copy the note in time. Try again.",
  file: "Lima couldn't save the file in time. Try again.",
});

/** Locked notes aren't shared until you remove the lock. */
export function shareBlocked(note) {
  return note?.secured ? "This note is locked. Remove its lock to share it." : "";
}
