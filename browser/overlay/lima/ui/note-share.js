/* The share sheet: one place for every way a note leaves Lima.
 *
 *   Link         a read-only page (as before), with a live preview of what
 *                the reader sees and small images when the link stays under
 *                its size limit
 *   PDF, Markdown, HTML   files, with images included
 *   macOS Share  AirDrop, Messages, Mail and Notes, through the system's own
 *                Share menu (the note goes as a PDF)
 *   Copy         rich text for pasting into email or documents
 *
 * The sheet says plainly what's left out and that anyone with a link can
 * read it. A locked note isn't shared until its lock is removed. The rules
 * are in note-share.sys.mjs.
 *
 * Every way finishes, or says why not, within SHARE_LIMIT_MS (round 8, A4:
 * sharing could wait for ever): each image is read with a time limit and a
 * link stops adding images near the limit, and the PDF, macOS Share and
 * Copy say what went wrong on the note's own status line when the sheet has
 * closed. */
import { bridge, call, el, errorText, icon } from "./lib.js";
import { IMAGE_LIMIT_MS, LATE, LINK_LIMIT, SHARE_LIMIT_MS, fileMarkdown, leftOutLine, linkMarkdown, linkPayload, shareBlocked, shareParts, within } from "./note-share.sys.mjs";

const KINDS = [
  { id: "link", label: "Link", detail: "A read-only page anyone with the link can open", glyph: "link", action: "Copy Link" },
  { id: "pdf", label: "PDF", detail: "A file with everything in place", glyph: "file", action: "Save PDF" },
  { id: "markdown", label: "Markdown", detail: "Text with its formatting, for other apps", glyph: "hash", action: "Save Markdown" },
  { id: "html", label: "HTML", detail: "A web page, values as they are now", glyph: "code", action: "Save HTML" },
  { id: "system", label: "macOS Share", detail: "AirDrop, Messages, Mail and Notes", glyph: "send", action: "Share…" },
  { id: "copy", label: "Copy", detail: "Rich text for email or documents", glyph: "copy", action: "Copy" },
];

const pngData = id => within(call("notes.attachment.get", { id }), IMAGE_LIMIT_MS, "The image took too long to read.").then(result => result?.data ?? "");

/** A small JPEG copy of an attached image, for a link. */
async function smallImage(base64, max = 480, quality = 0.72) {
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  try {
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", quality);
  } finally { bitmap.close(); }
}

async function encodeLink(payload) {
  const stream = new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `https://lima.liamhosfeld.com/n#${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

/** The share link, with as many small images as fit under the limit
 * (smallest first). `included` is the set of image ids it carries; `link`
 * is null when even the text alone is too long. */
export async function makeShareLink({ title, markdown }, { budgetMs = SHARE_LIMIT_MS - 1500 } = {}) {
  const parts = shareParts(markdown);
  const candidates = [];
  // Images come along while there's time; past it, the link is made without the rest.
  const until = Date.now() + budgetMs;
  for (const id of new Set(parts.images.map(image => image.id))) {
    if (Date.now() > until) break;
    try { candidates.push({ id, data: await smallImage(await pngData(id)) }); } catch {}
  }
  candidates.sort((a, b) => a.data.length - b.data.length);
  let carried = candidates;
  for (;;) {
    const included = new Set(carried.map(image => image.id));
    const link = await encodeLink(linkPayload({ title, markdown: linkMarkdown(markdown, included),
      images: Object.fromEntries(carried.map(image => [image.id, image.data])) }));
    if (link.length <= LINK_LIMIT) return { link, included, parts };
    if (!carried.length) return { link: null, included, parts };
    carried = carried.slice(0, -1);
  }
}

/** A copy of the note's page as the reader of `kind` sees it: controls
 * gone, inputs as their values, left-out images and embeds as quiet notes. */
function readerCopy(body, kind, included) {
  const copy = body.cloneNode(true);
  for (const node of copy.querySelectorAll(".artifact-actions, .artifact-menu, button, .resize, .fold-toggle, .code-tools, .cell-formula-source, .block-handle, .note-image-handle, .ProseMirror-widget, .ProseMirror-separator, .ProseMirror-trailingBreak")) node.remove();
  for (const node of copy.querySelectorAll(".folded-away")) node.classList.remove("folded-away");
  for (const input of copy.querySelectorAll("input, select, textarea")) {
    const value = input.type === "checkbox" ? (input.checked ? "☑" : "☐") : input.localName === "select" ? input.selectedOptions?.[0]?.textContent ?? "" : input.value;
    input.replaceWith(document.createTextNode(value));
  }
  for (const node of copy.querySelectorAll("[contenteditable]")) node.removeAttribute("contenteditable");
  for (const node of copy.querySelectorAll("[id]")) node.removeAttribute("id");
  for (const image of copy.querySelectorAll("img[data-src^='lima-attachment:']")) {
    const id = image.dataset.src.slice("lima-attachment:".length);
    if (kind === "link" && !included.has(id)) image.replaceWith(el("span", { class: "share-left-out", text: `Image${image.alt && image.alt !== "Image" ? `: ${image.alt}` : ""} (not in the link)` }));
  }
  for (const embed of copy.querySelectorAll(".embed-host")) {
    embed.replaceWith(el("p", { class: "share-left-out", text: "Embedded page, shown as a link" }));
  }
  return copy;
}

/** Every attached image in `root` as a data URL, so a file keeps it. */
async function inlineImages(root) {
  for (const image of root.querySelectorAll("img[data-src^='lima-attachment:']")) {
    try {
      image.src = `data:image/png;base64,${await pngData(image.dataset.src.slice("lima-attachment:".length))}`;
      image.removeAttribute("data-src");
    } catch { image.remove(); }
  }
  return root;
}

/** Opens the sheet. `note` is the note's summary (for its lock), `current`
 * its { title, markdown } now, `body` the page (for previews and files),
 * `status` where a result is reported. */
export function openShareSheet({ note, current, body = null, status, downloadExport, notebook, removeLock = null }) {
  document.querySelector(".share-sheet")?.close();
  const title = current.title || "Untitled";
  const close = el("button", { type: "button", class: "ghost share-close", "aria-label": "Close", onclick: () => dialog.close() }, icon("close"));
  const dialog = el("dialog", { class: "share-sheet", "aria-labelledby": "share-title" });
  dialog.addEventListener("close", () => dialog.remove());
  const head = el("header", { class: "share-head" }, el("h2", { id: "share-title", text: `Share “${title}”` }), close);
  const blocked = shareBlocked(note);
  if (blocked) {
    dialog.append(head, el("div", { class: "share-blocked" }, icon("lock"), el("p", { text: blocked }),
      el("div", { class: "row" },
        removeLock ? el("button", { type: "button", onclick: () => { dialog.close(); removeLock(); } }, "Remove Lock…") : null,
        el("button", { type: "button", class: "primary", onclick: () => dialog.close() }, "OK"))));
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  }
  const parts = shareParts(current.markdown);
  let kind = "link";
  let made = null;
  const making = within(makeShareLink(current), SHARE_LIMIT_MS, LATE.link).then(result => { made = result; paint(); return result; }).catch(error => { made = { error }; paint(); return made; });
  const preview = el("div", { class: "share-preview-page", "aria-label": "Preview", tabindex: "-1" });
  const line = el("p", { class: "share-line", role: "status" });
  const message = el("p", { class: "share-message muted", role: "status" });
  const go = el("button", { type: "button", class: "primary share-go" });
  const choices = el("div", { class: "share-kinds", role: "radiogroup", "aria-label": "Share as" }, KINDS.map(option => {
    const button = el("button", { type: "button", role: "radio", class: "share-kind", "data-kind": option.id, "aria-checked": String(option.id === kind),
      onclick: () => { kind = option.id; paint(); } },
    icon(option.glyph), el("span", { class: "share-kind-text" }, el("strong", { text: option.label }), el("small", { class: "muted", text: option.detail })));
    return button;
  }));
  choices.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const index = KINDS.findIndex(option => option.id === kind);
    kind = KINDS[(index + (event.key === "ArrowDown" ? 1 : KINDS.length - 1)) % KINDS.length].id;
    paint();
    choices.querySelector(`[data-kind="${kind}"]`)?.focus();
  });
  const countIncluded = included => parts.images.filter(image => included?.has(image.id)).length;
  function paint() {
    for (const button of choices.children) button.setAttribute("aria-checked", String(button.dataset.kind === kind));
    const option = KINDS.find(entry => entry.id === kind);
    go.textContent = option.action;
    go.disabled = kind === "link" && !made?.link;
    const counts = { images: parts.images.length, files: parts.files, embeds: parts.embeds.length, includedImages: countIncluded(made?.included) };
    if (kind === "link" && !made) line.textContent = "Making the link…";
    else if (kind === "link" && made?.error) line.textContent = errorText(made.error);
    else if (kind === "link" && !made.link) line.textContent = "This note is too long to share as a link. Share it as a PDF or a file instead.";
    else line.textContent = leftOutLine(kind, counts);
    const included = made?.included ?? new Set();
    const page = body ? readerCopy(body, kind, included) : el("pre", { class: "share-plain", text: kind === "link" ? linkMarkdown(current.markdown, included) : current.markdown });
    preview.replaceChildren(el("h1", { class: "share-preview-title", text: title }), page);
    preview.dataset.kind = kind;
  }
  /** The sheet has closed: the note's status line says how it went. */
  const afterClose = async (work, late) => {
    try {
      await within(work(), SHARE_LIMIT_MS, late);
    } catch (error) {
      status.textContent = errorText(error);
    }
  };
  async function run() {
    go.disabled = true;
    message.textContent = "";
    try {
      if (kind === "link") {
        const result = made ?? await making;
        if (result?.error) throw result.error;
        const { link } = result;
        if (!link) throw new Error("This note is too long to share as a link.");
        bridge.copy(link);
        status.textContent = "Share link copied. Anyone with it can read this note.";
      } else if (kind === "pdf") {
        dialog.close();
        status.textContent = "Saving the PDF…";
        await afterClose(() => notebook("pdf", { title }), LATE.pdf);
        return;
      } else if (kind === "markdown") {
        const images = new Map();
        await within((async () => {
          for (const id of new Set(parts.images.map(image => image.id))) {
            try { images.set(id, `data:image/png;base64,${await pngData(id)}`); } catch {}
          }
        })(), SHARE_LIMIT_MS, LATE.file);
        downloadExport(title, "md", { markdown: () => fileMarkdown(current.markdown, images), body });
        status.textContent = "Saved the Markdown file to Downloads.";
      } else if (kind === "html") {
        const copy = await within(inlineImages(readerCopy(body ?? el("div"), "html", new Set())), SHARE_LIMIT_MS, LATE.file);
        downloadExport(title, "html", { markdown: () => current.markdown, body: copy });
        status.textContent = "Saved the HTML file to Downloads.";
      } else if (kind === "system") {
        const rect = go.getBoundingClientRect();
        dialog.close();
        status.textContent = "";
        await afterClose(async () => {
          await bridge.browser("notebook", { action: "share", title, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } });
          status.textContent = "Opened the Share menu with the note as a PDF.";
        }, LATE.system);
        return;
      } else if (kind === "copy") {
        await within((async () => {
          const copy = await inlineImages(readerCopy(body ?? el("div"), "copy", new Set()));
          const html = `<h1>${title.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c])}</h1>${copy.innerHTML}`;
          const text = `${title}\n\n${body?.innerText ?? current.markdown}`;
          await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]);
        })(), SHARE_LIMIT_MS, LATE.copy);
        status.textContent = "Copied with formatting and images.";
      }
      dialog.close();
    } catch (error) {
      message.textContent = errorText(error);
      go.disabled = false;
    }
  }
  go.addEventListener("click", run);
  dialog.append(head,
    el("div", { class: "share-body" },
      choices,
      el("section", { class: "share-preview", "aria-label": "What they'll see" },
        el("p", { class: "share-preview-label muted", text: "What they'll see" }), preview, line)),
    el("footer", { class: "share-foot" }, message, el("button", { type: "button", class: "ghost", onclick: () => dialog.close() }, "Cancel"), go));
  paint();
  document.body.append(dialog);
  dialog.showModal();
  choices.querySelector("[aria-checked='true']")?.focus();
  return dialog;
}
