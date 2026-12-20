/* Override: downloads in the sidebar's bottom rail: a button with a live
 * progress ring and a panel of recent files (open, show in Finder, retry,
 * cancel, drag out). Replaces Zen's download animation and Firefox's
 * auto-opening panel (both turned off in lima.cfg). Private windows list
 * only their own. ⌘J opens the panel (LimaShortcuts).
 *
 * The button, wherever it's placed (the bar, the top of the sidebar or the
 * toolbar; LimaCustomizeDrag): a ring fills around the arrow while files
 * come in, with the percentage in tabular numerals once there's room for
 * it. When the last one finishes, the ring closes and settles, a lime tick
 * (the signal light's check) takes the arrow's place, and the arrow comes
 * back pointing toward where the file went (the panel or its notice) for a
 * moment. Under Reduce Motion the states simply change. */

import { popIn, sinkAway, SETTLE, SPRING } from "resource://lima/LimaMotion.sys.mjs";
import { Rate, aim, formatLeft, formatProgress, formatSpeed, middleTruncate, percent, ring as ringDash } from "resource://lima/ui/polish.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCustomizeDrag: "resource://lima/LimaCustomizeDrag.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
});

const IMAGE = /\.(png|jpe?g|gif|webp|heic|heif|tiff?|bmp)$/i;
// One attachment fits in one reply to notes.attachment.get.
const PDF_LIMIT = 3 * 1024 * 1024;

/** Whether a finished download can go into the Notebook: an image, or a PDF up to 3 MB. */
export function notebookKind(download) {
  const path = download.target?.path ?? "";
  if (!download.succeeded || download.target?.exists === false) return null;
  if (IMAGE.test(path)) return "image";
  if (/\.pdf$/i.test(path) && (download.target?.size ?? download.totalBytes ?? 0) <= PDF_LIMIT) return "pdf";
  return null;
}

/** A note with the downloaded image or PDF in it, and where it came from. */
export async function saveDownloadToNotebook(win, download) {
  const path = download.target.path;
  const name = path.split("/").pop();
  const source = /^https?:/.test(download.source?.url ?? "") ? `\n\n<${download.source.url.replace(/[<>\s]/g, encodeURIComponent)}>` : "";
  let body;
  if (notebookKind(download) === "image") {
    const image = await lazy.LimaBridge.request("notes.image.add", { source: path, alt: name });
    body = image.markdown;
  } else {
    const bytes = await IOUtils.read(path, { maxBytes: PDF_LIMIT + 1 });
    if (bytes.length > PDF_LIMIT) throw new Error("PDFs over 3 MB don't fit in a note.");
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const file = await lazy.LimaBridge.request("notes.attachment.put", { data: btoa(binary) });
    body = `[${name.replace(/[\[\]]/g, "")}](lima-attachment:${file.id}.pdf)`;
  }
  return lazy.LimaNotebook.saveCapture(win, null, name, body + source);
}

const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const SHOWN = 30;
// The ring: a circle of this radius in a 24-unit box.
const RADIUS = 10.25;
// How long the finished tick and the aimed arrow stay.
const TICK_MS = 1400;
const AIM_MS = 2600;

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child != null && child !== false) node.append(child);
  return node;
}

function glyph(doc, name, className = "lima-glyph") {
  const node = el(doc, "span", { class: className, "aria-hidden": "true" });
  node.style.maskImage = `url("${ICON(name)}")`;
  return node;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function fileName(download) {
  const path = download.target?.path ?? "";
  return path.split("/").pop() || (() => { try { return new URL(download.source.url).pathname.split("/").pop(); } catch { return ""; } })() || "Download";
}

const hostOf = download => { try { return new URL(download.source.url).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** One line on where a download stands: size, speed and time left while it
 * runs (from `rate` when given, smoothed), size and site once it's done. */
export function describe(download, now = Date.now(), rate = null) {
  const { line, left } = describeParts(download, now, rate);
  return [line, left].filter(Boolean).join(" · ");
}

/** The same, as the line (size and speed) and the time left on its own, so
 * a row can set the time left apart at the end of its name. */
export function describeParts(download, now = Date.now(), rate = null) {
  if (download.succeeded) {
    if (download.target?.exists === false) return { line: "Moved or deleted", left: "" };
    return { line: [formatBytes(download.target?.size ?? download.totalBytes), hostOf(download)].filter(Boolean).join(" · "), left: "" };
  }
  if (download.canceled) return { line: "Canceled", left: "" };
  if (download.error) return { line: download.error.becauseBlocked ? "Blocked: this file may be harmful" : "Failed", left: "" };
  if (download.stopped) return { line: "Paused", left: "" };
  const done = formatBytes(download.currentBytes);
  let speed = rate?.speed ?? 0;
  let left = rate && download.hasProgress ? rate.left(download.totalBytes) : NaN;
  if (!rate) {
    const elapsed = (now - new Date(download.startTime).getTime()) / 1000;
    speed = elapsed > 1 ? download.currentBytes / elapsed : 0;
    left = speed > 0 && download.hasProgress ? Math.max(0, (download.totalBytes - download.currentBytes) / speed) : NaN;
  }
  const size = download.hasProgress ? formatProgress(download.currentBytes, download.totalBytes) : `${done} downloaded`;
  return { line: [size, formatSpeed(speed)].filter(Boolean).join(" · "), left: formatLeft(left) };
}

/** The file's own icon from macOS once it's on disk, or its type's icon. */
function fileIcon(download) {
  const path = download.target?.path ?? "";
  if (download.succeeded && download.target?.exists !== false && path) {
    try { return `moz-icon://${Services.io.newFileURI(new lazy.FileUtils.File(path)).spec}?size=32`; } catch {}
  }
  const extension = /\.([a-z0-9]{1,8})$/i.exec(path)?.[1];
  return `moz-icon://.${extension ?? "bin"}?size=32`;
}

const reducedMotion = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const LimaDownloads = {
  /** The rail button; the panel and notices live in the dock above the rail. */
  attach(win, dock) {
    const doc = win.document;
    const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);

    // The ring: a faint track and the part done, drawn from the top.
    const svg = doc.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "lima-download-ring-svg");
    const track = doc.createElementNS(SVG, "circle");
    const bar = doc.createElementNS(SVG, "circle");
    for (const circle of [track, bar]) {
      circle.setAttribute("cx", "12");
      circle.setAttribute("cy", "12");
      circle.setAttribute("r", String(RADIUS));
    }
    track.setAttribute("class", "lima-download-ring-track");
    bar.setAttribute("class", "lima-download-ring-bar");
    bar.setAttribute("stroke-dasharray", ringDash(0, RADIUS).dash);
    svg.append(track, bar);
    const ring = el(doc, "span", { class: "lima-download-ring", hidden: true, "aria-hidden": "true" }, svg);
    const arrow = glyph(doc, "download", "lima-glyph lima-download-arrow");
    const tick = glyph(doc, "check", "lima-glyph lima-download-tick");
    const count = el(doc, "span", { class: "lima-download-percent", "aria-hidden": "true" });
    const badge = el(doc, "span", { class: "lima-download-badge", hidden: true });
    const button = el(doc, "button", { id: "lima-downloads", title: "Downloads", "aria-label": "Downloads", "aria-expanded": "false",
      "data-state": "idle", onclick: () => toggle() }, arrow, tick, count, ring, badge);

    const list = el(doc, "ul", { class: "lima-downloads-list", role: "list" });
    const empty = el(doc, "div", { class: "lima-downloads-empty lima-empty-mark" },
      el(doc, "span", { class: "lima-empty-glyph", "aria-hidden": "true" }),
      el(doc, "p", { text: "Files you download appear here." }));
    const summary = el(doc, "span", { class: "lima-downloads-summary" });
    const clear = el(doc, "button", { class: "lima-downloads-clear", onclick: clearFinished }, "Clear");
    const panel = el(doc, "section", { class: "lima-downloads-panel", hidden: true, "aria-label": "Downloads" },
      el(doc, "header", {}, el(doc, "strong", { text: "Downloads" }), summary, clear,
        el(doc, "button", { class: "lima-downloads-folder", title: "Open the Downloads folder", "aria-label": "Open the Downloads folder", onclick: openFolder },
          glyph(doc, "folder"))),
      list, empty);
    const toast = el(doc, "div", { class: "lima-download-toast", hidden: true, role: "status" });
    const home = dock.querySelector("#lima-dock-float") ?? dock.querySelector("#lima-dock-main");
    home?.prepend(panel, toast);

    const rows = new Map();
    const rates = new WeakMap();
    let downloads = [];
    let unseen = 0;
    let downloadList;
    let ticker;
    let toastTimer;
    let stateTimer;
    let aimTimer;
    let wasActive = false;

    function toggle(open = panel.hidden) {
      // It opens from where the button sits now: above the dock from the
      // bar, as a popover below it at the top of the sidebar or in the toolbar.
      if (open) lazy.LimaCustomizeDrag.placePanel(panel, button, home);
      panel.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      // Times and speeds move while the panel is open; closed, nothing ticks.
      win.clearInterval(ticker);
      ticker = open ? win.setInterval(() => { for (const item of downloads) if (!item.stopped) paintRow(item); paintSummary(); }, 1000) : null;
      if (open) { unseen = 0; paintButton(); paintList(); toast.hidden = true; }
    }

    function rateOf(download) {
      let rate = rates.get(download);
      if (!rate) { rate = new Rate(); rates.set(download, rate); }
      return rate;
    }

    /** Where the file went: the panel when it's open, else the notice. */
    function aimAtFile() {
      const target = !panel.hidden ? panel : !toast.hidden ? toast : null;
      const from = button.getBoundingClientRect();
      const to = target?.getBoundingClientRect();
      if (!to?.width || !from.width) return 0;
      return aim({ x: from.left + from.width / 2, y: from.top + from.height / 2 }, { x: to.left + to.width / 2, y: to.top + to.height / 2 });
    }

    function setState(state) {
      win.clearTimeout(stateTimer);
      button.dataset.state = state;
    }

    /** The finished moment: the ring closes and settles, the tick takes the
     * arrow's place, then the arrow comes back aimed at the file. */
    function finish(failed) {
      if (failed) { setState("failed"); stateTimer = win.setTimeout(() => setState("idle"), TICK_MS * 2); return; }
      setState("done");
      bar.setAttribute("stroke-dasharray", ringDash(1, RADIUS).dash);
      const still = reducedMotion(win);
      if (!still) {
        ring.animate([{ opacity: 1, scale: "1" }, { opacity: 0, scale: "1.18" }], { duration: 260, delay: 120, easing: SETTLE, fill: "forwards" })
          .finished.then(() => { ring.hidden = true; ring.getAnimations().forEach(animation => animation.cancel()); }, () => {});
        tick.animate([{ opacity: 0, scale: ".4" }, { opacity: 1, scale: "1" }], { duration: 420, delay: 120, easing: SPRING, fill: "backwards" });
      } else ring.hidden = true;
      stateTimer = win.setTimeout(() => {
        setState("aimed");
        button.style.setProperty("--lima-download-aim", `${aimAtFile()}deg`);
        win.clearTimeout(aimTimer);
        aimTimer = win.setTimeout(() => {
          if (button.dataset.state === "aimed") setState("idle");
          button.style.removeProperty("--lima-download-aim");
        }, AIM_MS);
      }, TICK_MS);
    }

    function paintButton() {
      const active = downloads.filter(item => !item.stopped);
      button.toggleAttribute("data-active", active.length > 0);
      const sized = active.filter(item => item.hasProgress);
      const total = sized.reduce((sum, item) => sum + item.totalBytes, 0);
      const current = sized.reduce((sum, item) => sum + item.currentBytes, 0);
      if (active.length) {
        win.clearTimeout(stateTimer);
        win.clearTimeout(aimTimer);
        button.style.removeProperty("--lima-download-aim");
        ring.getAnimations().forEach(animation => animation.cancel());
        ring.hidden = false;
        const known = sized.length === active.length && total > 0;
        ring.toggleAttribute("data-indeterminate", !known);
        bar.setAttribute("stroke-dasharray", ringDash(known ? current / total : 0.25, RADIUS).dash);
        const shown = known ? percent(current, total) : null;
        count.textContent = shown == null ? "" : String(shown);
        button.dataset.state = shown == null ? "active" : "counting";
        wasActive = true;
      } else {
        ring.hidden = button.dataset.state !== "done";
        count.textContent = "";
        if (wasActive) {
          wasActive = false;
          // The tick only for a file that arrived; a canceled one just stops.
          const last = downloads.filter(item => item.stopped).sort((a, b) => (a.limaStoppedAt ?? 0) - (b.limaStoppedAt ?? 0)).at(-1);
          if (last?.succeeded) finish(false);
          else if (last && !last.canceled) finish(true);
          else setState("idle");
        } else if (!["done", "aimed", "failed"].includes(button.dataset.state)) setState("idle");
      }
      badge.hidden = !unseen;
      badge.textContent = unseen > 9 ? "9+" : String(unseen);
      const label = active.length
        ? `Downloading ${active.length} ${active.length === 1 ? "file" : "files"}${total ? `, ${percent(current, total)}%` : ""}`
        : "Downloads";
      button.title = label;
      button.setAttribute("aria-label", label);
    }

    /** "2 files · 3.1 MB/s" while files come in. */
    function paintSummary() {
      const active = downloads.filter(item => !item.stopped);
      const speed = active.reduce((sum, item) => sum + (rates.get(item)?.speed ?? 0), 0);
      summary.textContent = active.length ? [`${active.length} ${active.length === 1 ? "file" : "files"}`, formatSpeed(speed)].filter(Boolean).join(" · ") : "";
    }

    function rowFor(download) {
      let row = rows.get(download);
      if (row) return row;
      const icon = el(doc, "img", { class: "lima-download-file", alt: "", draggable: "false" });
      icon.addEventListener("error", () => { icon.hidden = true; }, { once: true });
      const name = el(doc, "span", { class: "lima-download-name" });
      const status = el(doc, "span", { class: "lima-download-status" });
      const left = el(doc, "span", { class: "lima-download-left" });
      const progress = el(doc, "progress", { max: "100", class: "lima-download-progress" });
      const actions = el(doc, "span", { class: "lima-download-actions" });
      const node = el(doc, "li", { class: "lima-download", draggable: "true", title: "",
        ondblclick: () => open(download),
        onclick: event => { if (!event.target.closest("button")) open(download); },
        ondragstart: event => {
          // Drag the finished file into Finder, a chat or another app.
          if (!download.succeeded) { event.preventDefault(); return; }
          try {
            const file = new lazy.FileUtils.File(download.target.path);
            event.dataTransfer.mozSetDataAt("application/x-moz-file", file, 0);
            event.dataTransfer.setData("text/uri-list", Services.io.newFileURI(file).spec);
            event.dataTransfer.effectAllowed = "copyMove";
            node.setAttribute("lima-lifted", "");
          } catch { event.preventDefault(); }
        },
        ondragend: () => node.removeAttribute("lima-lifted") },
        el(doc, "span", { class: "lima-download-icon" }, glyph(doc, "file", "lima-glyph lima-download-file-glyph"), icon),
        el(doc, "span", { class: "lima-download-main" }, name, left, status, progress), actions);
      row = { node, icon, name, left, status, progress, actions, shownName: null, iconFor: null, actionsFor: null };
      rows.set(download, row);
      return row;
    }

    function action(label, icon, run) {
      return el(doc, "button", { class: "lima-download-action", title: label, "aria-label": label,
        onclick: event => { event.stopPropagation(); Promise.resolve().then(run).catch(error => Cu.reportError(error)).finally(paintList); } },
        glyph(doc, icon));
    }

    /** The name, cut in the middle so the end (its extension) stays. */
    function paintName(row, full) {
      const width = row.name.clientWidth;
      const key = `${full}@${width}`;
      if (row.shownName === key) return;
      row.shownName = key;
      if (!width) { row.name.textContent = full; return; }
      // Measured in place: the name's own font, a handful of times.
      row.name.textContent = middleTruncate(full, text => {
        row.name.textContent = text;
        return row.name.scrollWidth <= row.name.clientWidth;
      });
    }

    function paintRow(download) {
      const row = rowFor(download);
      const full = fileName(download);
      row.node.title = download.target?.path ?? "";
      row.name.dataset.name = full;
      if (!download.stopped) rateOf(download).add(download.currentBytes, Date.now());
      const parts = describeParts(download, Date.now(), download.stopped ? null : rateOf(download));
      row.status.textContent = parts.line;
      row.left.textContent = parts.left;
      const running = !download.stopped;
      row.progress.hidden = !running;
      if (download.hasProgress) row.progress.value = download.progress; else row.progress.removeAttribute("value");
      const state = download.succeeded ? "done" : running ? "running" : download.error ? "failed" : "stopped";
      row.node.dataset.state = state;
      const source = fileIcon(download);
      if (row.iconFor !== source) { row.iconFor = source; row.icon.hidden = false; row.icon.src = source; }
      // Buttons are rebuilt only when what they can do changes.
      const can = `${state}:${Boolean(notebookKind(download))}`;
      if (row.actionsFor !== can) {
        row.actionsFor = can;
        row.actions.replaceChildren(...[
          download.succeeded ? action("Open", "external", () => open(download)) : null,
          download.succeeded ? action("Show in Finder", "folder-open", () => download.showContainingDirectory()) : null,
          !isPrivate && notebookKind(download) ? action("Save to Notebook", "note", () => saveDownloadToNotebook(win, download).catch(error => {
            row.status.textContent = String(error?.message ?? error);
          })) : null,
          running ? action("Cancel", "close", () => download.cancel()) : null,
          !running && !download.succeeded ? action("Retry", "redo", () => retry(download)) : null,
          !running ? action("Remove from list", "trash", () => downloadList.remove(download)) : null,
        ].filter(Boolean));
      }
      if (row.node.isConnected) paintName(row, full);
      else row.name.textContent = full;
      return row.node;
    }

    function paintList() {
      if (panel.hidden) return;
      const shown = downloads.slice(-SHOWN).reverse();
      list.replaceChildren(...shown.map(paintRow));
      // Names fit their space once the rows are laid out.
      for (const download of shown) { const row = rows.get(download); row.shownName = null; paintName(row, fileName(download)); }
      empty.hidden = shown.length > 0;
      clear.hidden = !downloads.some(item => item.stopped);
      paintSummary();
    }

    /** Retry resumes where the file stopped; a server that can't resume
     * starts it again from the beginning instead of failing a second time. */
    async function retry(download) {
      try { await download.start(); } catch (error) {
        if (download.succeeded || download.canceled || !download.error) throw error;
        await download.removePartialData().catch(() => {});
        await download.start();
      }
    }

    async function open(download) {
      if (!download.succeeded) return;
      // A file Lima can show (a document, sheet, slides, EPUB, ZIP…) opens
      // in its viewer, as from Finder; anything else in its own app.
      try {
        const { LimaDocuments } = ChromeUtils.importESModule("resource://lima/LimaDocuments.sys.mjs");
        if (download.target?.path && await IOUtils.exists(download.target.path) && LimaDocuments.openDownload(win, download.target.path)) return;
      } catch (error) { Cu.reportError(error); }
      try { await download.launch(); } catch { download.showContainingDirectory().catch(() => {}); }
    }

    async function openFolder() {
      const directory = await lazy.Downloads.getPreferredDownloadsDirectory();
      const file = new lazy.FileUtils.File(directory);
      try { file.launch(); } catch { file.reveal(); }
    }

    async function clearFinished() {
      for (const download of downloads.filter(item => item.stopped)) await downloadList.remove(download);
      paintList();
    }

    function announce(download) {
      if (!panel.hidden || !download.succeeded) return;
      const name = el(doc, "span", { class: "lima-download-toast-name", text: fileName(download), title: fileName(download) });
      toast.replaceChildren(el(doc, "img", { class: "lima-download-toast-file", alt: "", src: fileIcon(download) }), name,
        el(doc, "button", { onclick: () => { sinkAway(toast, { flow: true }); open(download); } }, "Open"),
        el(doc, "button", { onclick: () => { sinkAway(toast, { flow: true }); download.showContainingDirectory(); } }, "Show"));
      popIn(toast, { flow: true });
      win.clearTimeout(toastTimer);
      toastTimer = win.setTimeout(() => sinkAway(toast, { flow: true }), 6000);
    }

    const finished = new WeakSet();
    const view = {
      onDownloadAdded(download) {
        downloads.push(download);
        if (!download.stopped && Date.now() - new Date(download.startTime).getTime() < 10_000) { unseen++; }
        if (download.stopped) finished.add(download);
        paintButton();
        paintList();
      },
      onDownloadChanged(download) {
        if (!download.stopped) rateOf(download).add(download.currentBytes, Date.now());
        if (download.stopped && !finished.has(download)) {
          finished.add(download);
          download.limaStoppedAt = Date.now();
          announce(download);
        }
        if (!download.stopped) finished.delete(download);
        paintButton();
        if (!panel.hidden && rows.has(download)) paintRow(download);
        else paintList();
      },
      onDownloadRemoved(download) {
        downloads = downloads.filter(item => item !== download);
        rows.delete(download);
        paintButton();
        paintList();
      },
    };
    lazy.Downloads.getList(isPrivate ? lazy.Downloads.PRIVATE : lazy.Downloads.PUBLIC).then(found => {
      if (win.closed) return;
      downloadList = found;
      return found.addView(view);
    }).catch(error => Cu.reportError(error));
    win.addEventListener("unload", () => { win.clearInterval(ticker); downloadList?.removeView(view); }, { once: true });
    doc.addEventListener("keydown", event => { if (event.key === "Escape" && !panel.hidden) toggle(false); });
    doc.addEventListener("mousedown", event => {
      if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) toggle(false);
    });
    // For tests and ⌘J: the panel's state without reaching into the DOM.
    win.limaDownloads = { toggle, get open() { return !panel.hidden; }, button, panel };
    return button;
  },
};
