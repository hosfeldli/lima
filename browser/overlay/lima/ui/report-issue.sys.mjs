/* Report Issue's logic, shared by the sheet (views.js), the operations
 * journal (LimaOps) and the node tests:
 *
 * - siteName / scrubDetail: what the journal may say about a page (its site,
 *   never its address, title or what you typed);
 * - the preview: every line that will be sent, which you can delete;
 * - the payload: exactly the lines left in the preview. */

/** "https://www.github.com/a/b?q" → "github.com"; nothing for local pages. */
export function siteName(url) {
  let parsed;
  try { parsed = new URL(String(url ?? "")); } catch { return ""; }
  if (!["http:", "https:", "ws:", "wss:", "ftp:"].includes(parsed.protocol)) return "";
  return parsed.hostname.toLowerCase().replace(/^www\./, "");
}

/** "a tab on github.com", or "a tab" when the page has no site. */
export function onSite(what, url) {
  const site = siteName(url);
  return site ? `${what} on ${site}` : what;
}

const LIMA_FILE = /(?:resource|chrome):\/\/lima(?:-ui)?\/(?:[\w.-]+\/)*/g;
const WEB = /\b(?:https?|wss?|ftp):\/\/([^\s/?#"'<>]*)[^\s"'<>)]*/gi;
const LOCAL = /\b(?:file|data|blob|javascript|moz-extension|view-source):[^\s"'<>)]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const TOKEN = /\b[A-Za-z0-9_\-+/=]{32,}\b/g;
const SECRET = /(token|secret|password|authorization|api[_-]?key)(["'=: ]+)[^\s,"']+/gi;
const HOME = /\/Users\/[^/\s"']+/g;

/** A journal line as it may leave the Mac: Lima's own file:line kept,
 * web addresses reduced to their site, local addresses, emails, tokens and
 * home folders removed. Short. */
export function scrubDetail(text, limit = 240) {
  return String(text ?? "")
    .slice(0, 400)
    .replace(LIMA_FILE, "")
    .replace(WEB, (_, authority) => {
      const host = authority.split("@").pop().replace(/:\d+$/, "").toLowerCase().replace(/^www\./, "");
      return host || "<site>";
    })
    .replace(LOCAL, "<local>")
    .replace(EMAIL, "<email>")
    .replace(TOKEN, "<token>")
    .replace(SECRET, "$1$2<hidden>")
    .replace(HOME, "~")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

/** A Lima-file error's place: "LimaSidebar.sys.mjs:412", or "" for anything else. */
export function limaSource(file, line) {
  const name = String(file ?? "");
  if (!/^(?:resource|chrome):\/\/lima(?:-ui)?\//.test(name) && !/^about:lima/.test(name)) return "";
  const short = name.replace(LIMA_FILE, "").replace(/^about:lima.*$/, "about:lima").replace(/[?#].*$/, "");
  return line ? `${short}:${line}` : short;
}

// MARK: The preview

/** One entry as the lines it shows: an entry with line breaks in it (a log
 * entry, a pasted description, a page's details) is that many lines, so
 * every line you see can be deleted on its own. */
export function splitLines(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
}

/** The runtime's sections → the preview: each line can be deleted. */
export function makePreview(sections) {
  return {
    sections: (sections ?? []).map(section => ({
      id: String(section.id),
      title: String(section.title),
      lines: (section.lines ?? []).flatMap(splitLines).map(text => ({ text, removed: false })),
    })),
    // What was deleted, newest last, for Undo.
    undo: [],
  };
}

/** The runtime's sections with the page you reported from ({ site, lines }
 * from the browser) after "This Mac", as "This page (site)". */
export function withPage(sections, page) {
  const list = [...(sections ?? [])];
  if (!page?.lines?.length) return list;
  const part = { id: "page", title: `This page (${page.site})`, lines: page.lines.map(String) };
  const after = list.findIndex(section => section.id === "system");
  list.splice(after >= 0 ? after + 1 : list.length, 0, part);
  return list;
}

/** The sections with one more part ({ id, title, lines }) after "This Mac"
 * and "This page", such as the slow-down trace. Nothing without lines. */
export function withPart(sections, part) {
  const list = [...(sections ?? [])];
  if (!part?.lines?.length) return list;
  const after = Math.max(list.findIndex(section => section.id === "page"), list.findIndex(section => section.id === "system"));
  list.splice(after >= 0 ? after + 1 : list.length, 0, { id: String(part.id), title: String(part.title), lines: part.lines.map(String) });
  return list;
}

export function removeLine(preview, sectionIndex, lineIndex) {
  const line = preview.sections[sectionIndex]?.lines[lineIndex];
  if (line && !line.removed) {
    line.removed = true;
    (preview.undo ??= []).push([[sectionIndex, lineIndex]]);
  }
  return preview;
}

/** Deletes every line still in one part, as one step for Undo. */
export function removeSection(preview, sectionIndex) {
  const section = preview.sections[sectionIndex];
  if (!section) return preview;
  const step = [];
  section.lines.forEach((line, index) => { if (!line.removed) { line.removed = true; step.push([sectionIndex, index]); } });
  if (step.length) (preview.undo ??= []).push(step);
  return preview;
}

/** Brings back what the last deletion removed. Returns the places restored. */
export function undoRemove(preview) {
  const step = preview.undo?.pop() ?? [];
  for (const [s, i] of step) {
    const line = preview.sections[s]?.lines[i];
    if (line) line.removed = false;
  }
  return step;
}

export function restoreAll(preview) {
  for (const section of preview.sections) for (const line of section.lines) line.removed = false;
  preview.undo = [];
  return preview;
}

/** Lines still in the preview. */
export function keptCount(preview) {
  return preview.sections.reduce((sum, section) => sum + section.lines.filter(line => !line.removed).length, 0);
}

export function removedCount(preview) {
  return preview.sections.reduce((sum, section) => sum + section.lines.filter(line => line.removed).length, 0);
}

/** The parts still in the preview, with the lines you didn't delete. A part
 * whose every line you deleted isn't sent at all. */
export function keptSections(preview) {
  return preview.sections
    .map(section => ({ id: section.id, title: section.title, lines: section.lines.filter(line => !line.removed).map(line => line.text) }))
    .filter(section => section.lines.length);
}

/** What Send uploads: exactly the preview's kept lines, the reply address,
 * the screenshot and the diagnostics bundle (Inspect Page's zip) when you
 * chose them. No install ID, nothing else. */
export function payload(preview, { replyTo = "", screenshot = null, attachment = null } = {}) {
  const out = { sections: keptSections(preview) };
  const reply = String(replyTo ?? "").trim();
  if (reply) out.replyTo = reply;
  if (screenshot?.data) out.screenshot = { type: screenshot.type, data: screenshot.data };
  if (attachment?.data) out.attachment = { name: attachment.name, type: attachment.type, data: attachment.data };
  return out;
}

/** The bundle's parts as the preview lists them: "network.har (12 KB)". */
export function attachmentLines(attachment) {
  const size = bytes => (bytes < 1024 ? `${bytes} bytes` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`);
  return (attachment?.parts ?? []).map(part => `${part.name} (${size(part.size)})`);
}

/** The same report as a text file (Save Report, the email fallback). */
export function asText(preview) {
  return ["Lima problem report", ...keptSections(preview).flatMap(section => ["", `— ${section.title} —`, ...section.lines])].join("\n");
}

/** About how large the report is, for the sheet's footer. */
export function sizeLabel(preview, screenshot = null, attachment = null) {
  const bytes = new TextEncoder().encode(JSON.stringify(keptSections(preview))).length + (screenshot?.data?.length ?? 0) + (attachment?.data?.length ?? 0);
  return bytes < 1024 ? `${bytes} bytes` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const REFERENCE_PATTERN = /^LIMA-[0-9A-Z]{6}$/;
