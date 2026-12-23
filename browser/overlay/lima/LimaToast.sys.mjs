/* One toast for every Lima action: what happened in a few words, a count,
 * and Undo. Toasts float at the bottom of the sidebar, over the tabs and
 * above the utility bar, and never stack more than two: a third pushes the
 * oldest out. A toast closes as soon as you act on it, otherwise after 10
 * seconds; a thin lime line along its foot shows the time left and stops
 * while the pointer or focus is on it (the same rule as Scan Text's card).
 *
 *   showToast(win, { title: "18 tabs cleared", detail: "1 call kept", undo })
 *
 * A failure stays until dismissed, and so does a question (`tone: "ask"`).
 * `openSheet` makes the same card hold a small form (Folder Rules, Append to
 * Note); it counts toward the two and stays until closed. The newest card
 * carries the id `lima-action-notice` for tests and assistive tools. */
import { popIn, sinkAway } from "resource://lima/LimaMotion.sys.mjs";
import { LimaUndoHistory } from "resource://lima/LimaUndoHistory.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs" });

const HTML = "http://www.w3.org/1999/xhtml";
export const TOAST_MS = 10000;
export const TOAST_LIMIT = 2;
const NEWEST = "lima-action-notice";

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child) node.append(child);
  return node;
}

function closeGlyph(doc) {
  const node = el(doc, "span", { class: "lima-glyph" });
  node.style.maskImage = 'url("resource://lima-ui/icons/close.svg")';
  return node;
}

/** The stack at the bottom of the sidebar, made on first use. It floats
 * above the dock, over the tabs, so a toast never moves a row. */
function stack(win) {
  const doc = win.document;
  let node = doc.getElementById("lima-toasts");
  if (node?.isConnected) return node;
  const dock = doc.getElementById("lima-dock-float") ?? doc.getElementById("lima-dock");
  if (!dock) return null;
  node = el(doc, "div", { id: "lima-toasts", role: "region", "aria-label": "Lima notifications" });
  dock.append(node);
  return node;
}

const live = node => [...node.children].filter(child => !child.limaLeaving && !child.hidden);

function markNewest(host) {
  const doc = host.ownerDocument;
  doc.getElementById(NEWEST)?.removeAttribute("id");
  live(host).at(-1)?.setAttribute("id", NEWEST);
}

function dismiss(toast) {
  if (!toast || toast.limaLeaving || toast.hidden) return;
  const host = toast.parentNode;
  toast.ownerDocument.defaultView?.clearTimeout(toast.limaTimer);
  toast.limaClosed?.();
  sinkAway(toast, { flow: true, gap: 4, done: () => {
    toast.remove();
    if (host) { markNewest(host); const win = host.ownerDocument.defaultView; if (win) reveal(win, host); }
  } });
  if (host) {
    toast.removeAttribute("id");
    markNewest(host);
  }
}

/** Adds a card, keeping at most two: the oldest one that isn't waiting on
 * you goes first, then the oldest of all. */
function add(win, toast) {
  const host = stack(win);
  if (!host) return false;
  host.append(toast);
  const shown = live(host);
  while (shown.length > TOAST_LIMIT) {
    const oldest = shown.find(node => !node.limaWaiting && node !== toast) ?? shown[0];
    shown.splice(shown.indexOf(oldest), 1);
    dismiss(oldest);
  }
  markNewest(host);
  toast.hidden = true;
  popIn(toast, { flow: true, gap: 4 });
  reveal(win, host);
  return true;
}

// The stack lives in the sidebar, so with compact mode hiding it a toast
// (an Undo, a failure, a question) would show nowhere. The sidebar comes
// out for as long as a toast is up: its time, or until a toast waiting for
// you is answered.
const WAITING_MS = 10 * 60_000;
function reveal(win, host) {
  const shown = live(host);
  if (!shown.length) {
    if (host.limaRevealed) { host.limaRevealed = false; LimaZen.revealSidebar(win, 1); }
    return;
  }
  if (!host.limaRevealed && !LimaZen.sidebarHidden(win)) return;
  host.limaRevealed = LimaZen.revealSidebar(win, shown.some(node => node.limaWaiting) ? WAITING_MS : TOAST_MS + 1500) || host.limaRevealed;
}

/** The time a card has left: a thin lime line along its foot that shrinks
 * over `ms` (with Reduce Motion on, it stays still and fades instead),
 * stops while the pointer or focus is on the card, and calls `done` when
 * it runs out (or as soon as you leave it, if it ran out while you were
 * there). Toasts and Scan Text's card share it. */
export function timeLine(win, card, ms, done) {
  const doc = win.document;
  const line = el(doc, "span", { class: "lima-time-line", "aria-hidden": "true" });
  card.append(line);
  // With Reduce Motion on the line stays still and fades instead of shrinking.
  const still = win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const frames = still ? [{ opacity: .85 }, { opacity: .15 }] : [{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }];
  const clock = line.animate(frames, { duration: ms, easing: "linear", fill: "forwards" });
  card.limaClock = clock;
  let due = false;
  const held = () => card.matches(":hover, :focus-within");
  const hold = () => { if (clock.playState === "running") clock.pause(); };
  const resume = () => win.setTimeout(() => {
    if (held() || !card.isConnected) return;
    if (due) done();
    else if (clock.playState === "paused") clock.play();
  }, 0);
  card.addEventListener("mouseenter", hold);
  card.addEventListener("focusin", hold);
  card.addEventListener("mouseleave", resume);
  card.addEventListener("focusout", resume);
  clock.finished.then(() => { if (held()) due = true; else done(); }).catch(() => {});
  if (held()) hold();
  return clock;
}

/** Hides after `ms`, waiting while the pointer or focus is on it. */
export function expire(win, toast, ms = TOAST_MS) {
  return timeLine(win, toast, ms, () => dismiss(toast));
}

/** Shows a toast and returns it. `actions` are [label, run] pairs; `undo`
 * adds the one accent button. Running an action closes the toast; if it
 * throws, `onError(label, error, run)` reports it. */
export function showToast(win, { title, detail = "", tone = "ok", actions = [], undo = null, duration = TOAST_MS, onError = null, preview = null } = {}) {
  const doc = win.document;
  const buttons = [...actions];
  // Every Undo also waits in Lima Search's undo history (the last 20).
  let toastRef = null;
  const historyId = undo && tone !== "bad" ? LimaUndoHistory.record({ title, detail, undo,
    isPrivate: lazy.PrivateBrowsingUtils.isWindowPrivate(win),
    dismiss: () => dismiss(toastRef), win }) : null;
  if (undo) buttons.unshift(["Undo", historyId ? () => LimaUndoHistory.undo(historyId) : undo]);
  // More than one button, or a sentence, moves the buttons onto their own line.
  const stacked = buttons.length > 1 || (buttons.length && `${title} · ${detail}`.length > 30);
  const toast = el(doc, "div", { class: "lima-toast", "data-tone": tone, "data-stacked": stacked || null, "data-preview": preview ? "" : null,
    role: tone === "bad" ? "alert" : "status" });
  toastRef = toast;
  // `preview` ({ image, icon }): a small picture of the page the toast is
  // about, or its icon when there's no picture. `toast.limaPreview(image)`
  // swaps in a picture that arrives later.
  if (preview) {
    const picture = el(doc, "span", { class: "lima-toast-preview", "aria-hidden": "true" });
    const show = (image, icon) => {
      picture.toggleAttribute("data-icon", !image && !!icon);
      picture.style.backgroundImage = image || icon ? `url("${String(image || icon).replace(/["\\\n]/g, encodeURIComponent)}")` : "";
    };
    show(preview.image, preview.icon);
    toast.limaPreview = image => { if (image) show(image); };
    toast.append(picture);
  }
  const run = (label, action) => () => {
    dismiss(toast);
    Promise.resolve().then(action).catch(error => onError?.(label, error, action));
  };
  // (append() would write a skipped part out as the text "null".)
  toast.append(...[
    el(doc, "p", { class: "lima-toast-copy" }, el(doc, "strong", { text: title }), detail ? el(doc, "span", { text: detail }) : null),
    buttons.length ? el(doc, "div", { class: "lima-toast-actions" }, buttons.map(([label, action]) =>
      el(doc, "button", { type: "button", class: label === "Undo" ? "lima-toast-undo" : "", onclick: run(label, action) }, label))) : null,
    el(doc, "button", { type: "button", class: "lima-toast-close", title: "Dismiss", "aria-label": "Dismiss", onclick: () => dismiss(toast) }, closeGlyph(doc)),
  ].filter(Boolean));
  toast.limaWaiting = tone === "bad" || tone === "ask";
  if (!add(win, toast)) return null;
  if (!toast.limaWaiting) expire(win, toast, duration);
  return toast;
}

/** Asks in the sidebar, in Lima's card instead of a system dialog. Resolves
 * true for `confirm`, false for Cancel or dismissing the card. */
export function ask(win, { title, detail = "", confirm = "OK" } = {}) {
  return new Promise(resolve => {
    let answered = false;
    const answer = value => () => { if (!answered) { answered = true; resolve(value); } };
    const toast = showToast(win, { title, detail, tone: "ask", actions: [[confirm, answer(true)], ["Cancel", answer(false)]] });
    if (!toast) return resolve(false);
    toast.querySelector(".lima-toast-actions button")?.classList.add("lima-toast-primary");
    toast.querySelector(".lima-toast-close")?.addEventListener("click", answer(false));
  });
}

/** A card holding a small form. `paint(...children)` fills it, `close()`
 * removes it, and `closed` resolves once it's gone however that happens.
 * `notice.limaCloseRequest`, if set, runs instead of closing on Dismiss. */
export function openSheet(win, { tone = "ask", label = "" } = {}) {
  const doc = win.document;
  if (!stack(win)) return null;
  let settle;
  const closed = new Promise(resolve => { settle = resolve; });
  const toast = el(doc, "div", { class: "lima-toast lima-sheet", "data-tone": tone, role: "dialog", "aria-label": label });
  toast.limaWaiting = true;
  let done = false;
  toast.limaClosed = () => { if (done) return; done = true; win.removeEventListener("unload", toast.limaClosed); settle(); };
  win.addEventListener("unload", toast.limaClosed, { once: true });
  const close = () => dismiss(toast);
  const paint = (...children) => {
    toast.replaceChildren(el(doc, "div", { class: "lima-toast-copy lima-sheet-body" }, ...children),
      el(doc, "button", { type: "button", class: "lima-toast-close", title: "Dismiss", "aria-label": "Dismiss",
        onclick: () => (toast.limaCloseRequest ? toast.limaCloseRequest() : close()) }, closeGlyph(doc)));
  };
  let added = false;
  return { notice: toast, paint, close, closed, popIn: () => { if (!added) added = add(win, toast); } };
}

/** Dismisses one toast, as its close button does. */
export function dismissToast(toast) {
  dismiss(toast);
}

/** Dismisses every toast in the window (used when the window's tabs change wholesale). */
export function dismissToasts(win) {
  const host = win.document.getElementById("lima-toasts");
  for (const toast of host ? live(host) : []) dismiss(toast);
}
