/* Mini Lima's pages, and the card that flies into the sidebar when you open
 * one in Lima.
 *
 * Pages. Each page is a tab of the Mini Lima window. With two or more, a
 * row of page pills sits under the header, in Lima's look: each page's icon
 * and title, the one you're on lit like a selected sidebar row, a × on the
 * one you point at (or the one you're on), and + for a new page (⌘T).
 * Click a pill to go to it. From the keyboard: ⌘1–9, ⌃Tab and ⌃⇧Tab
 * (⌘⇧[ ⌘⇧] too); ⌘⇧\ puts the keyboard in the row, where the arrow keys
 * move, Return picks and Delete closes. A new link's pill slides in at the
 * end and flashes once (LimaSignal). Nothing is hidden behind a gesture.
 *
 * Handoff. Open in Lima moves the page, live, into your main window. A
 * picture of the card travels from where Mini Lima was to the page's new
 * row in the sidebar, which flashes lime (LimaSignal, as a new group
 * does). Under Reduce Motion nothing travels: the row only flashes. */
import { pageForDigit, pageTooltip, pagesView, siteName, stepPage } from "resource://lima/ui/mini-view.sys.mjs";
import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
import { LimaSignal } from "resource://lima/LimaSignal.sys.mjs";
import { MOTION } from "resource://lima/LimaSidebarMotion.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const reduced = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The cards: the window's real pages, oldest first. */
export function cardsOf(gBrowser) {
  return [...gBrowser.tabs].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hidden && !tab.hasAttribute("zen-glance-tab"));
}

/** A small picture of a page as it's painted, or null. */
export async function pictureOf(win, tab, width = 440) {
  const browser = tab?.linkedBrowser;
  const global = browser?.browsingContext?.currentWindowGlobal;
  const w = browser?.clientWidth, h = browser?.clientHeight;
  if (!global || !(w > 50) || !(h > 50)) return tab?.limaThumbnail?.data ?? null;
  try {
    const height = Math.min(h, w * 0.66);
    const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, w, height), width / w, "white");
    const canvas = win.document.createElementNS(HTML, "canvas");
    canvas.width = width;
    canvas.height = Math.round(height * width / w);
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close?.();
    return canvas.toDataURL("image/webp", 0.8);
  } catch {
    return tab?.limaThumbnail?.data ?? null;
  }
}

export function installStack(win, { el, glyph, onChange = () => {} }) {
  const doc = win.document;
  const gBrowser = win.gBrowser;
  const root = doc.documentElement;

  const list = el("div", { class: "lima-mini-pages-list", role: "tablist", "aria-label": "Pages in Mini Lima", "aria-orientation": "horizontal" });
  const add = el("button", { type: "button", class: "lima-mini-pages-add", title: "New page (⌘T)", "aria-label": "New page",
    onclick: () => newPage() }, glyph("plus"));
  const row = el("div", { id: "lima-mini-pages", hidden: true }, list, add);
  doc.getElementById("lima-mini-bar")?.after(row);
  const pills = new Map(); // tab → pill

  function newPage() {
    gBrowser.selectedTab = gBrowser.addTrustedTab("about:lima?view=mini");
  }

  function select(tab) {
    if (tab && !tab.closing) gBrowser.selectedTab = tab;
  }

  function closePage(tab) {
    const all = cardsOf(gBrowser);
    if (all.length <= 1) return;
    if (tab.selected) {
      const index = all.indexOf(tab);
      const next = all[index + 1] ?? all[index - 1];
      if (next) gBrowser.selectedTab = next;
    }
    gBrowser.removeTab(tab, { animate: false });
    win.setTimeout(paint, 0);
  }

  function pillFor(tab) {
    let pill = pills.get(tab);
    if (pill) return pill;
    const icon = el("img", { class: "lima-mini-page-icon", alt: "" });
    const title = el("span", { class: "lima-mini-page-title" });
    const close = el("button", { type: "button", class: "lima-mini-page-close", tabindex: "-1", title: "Close this page",
      onclick: event => { event.stopPropagation(); closePage(tab); } }, glyph("close"));
    pill = el("div", { class: "lima-mini-page", role: "tab" }, icon, title, close);
    pill.addEventListener("click", () => select(tab));
    // Middle-click closes, as a tab does.
    pill.addEventListener("auxclick", event => { if (event.button === 1) { event.preventDefault(); closePage(tab); } });
    pill.addEventListener("keydown", event => {
      const all = cardsOf(gBrowser);
      const index = all.indexOf(tab);
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(tab); gBrowser.selectedBrowser.focus(); }
      else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const next = all[stepPage(index, all.length, event.key === "ArrowRight" ? 1 : -1)];
        pills.get(next)?.focus();
      } else if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        pills.get(event.key === "Home" ? all[0] : all.at(-1))?.focus();
      } else if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        const next = all[index + 1] ?? all[index - 1];
        closePage(tab);
        win.setTimeout(() => pills.get(next)?.focus(), 0);
      } else if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        gBrowser.selectedBrowser.focus();
      }
    });
    pills.set(tab, pill);
    return pill;
  }

  function paint() {
    const all = cardsOf(gBrowser);
    const view = pagesView(all.length);
    row.hidden = !view.shown;
    root.toggleAttribute("lima-mini-paged", view.shown);
    list.setAttribute("aria-label", `Pages in Mini Lima: ${view.label}`);
    for (const [tab, pill] of pills) if (!all.includes(tab)) { pill.remove(); pills.delete(tab); }
    const focused = doc.activeElement?.closest?.(".lima-mini-page");
    all.forEach((tab, index) => {
      const pill = pillFor(tab);
      const spec = tab.linkedBrowser?.currentURI?.spec ?? "";
      const name = tab.label || siteName(spec) || "Page";
      const image = tab.getAttribute("image");
      const icon = pill.querySelector(".lima-mini-page-icon");
      if (image) icon.setAttribute("src", image); else icon.setAttribute("src", ICON("globe"));
      icon.toggleAttribute("data-fallback", !image);
      pill.querySelector(".lima-mini-page-title").textContent = name;
      pill.title = pageTooltip({ title: tab.label, spec, index, count: all.length });
      pill.setAttribute("aria-label", name);
      pill.setAttribute("aria-selected", String(tab.selected));
      pill.toggleAttribute("data-busy", tab.hasAttribute("busy"));
      // One stop in the row for Tab: the page you're on (roving focus).
      pill.tabIndex = tab.selected ? 0 : -1;
      pill.querySelector(".lima-mini-page-close").setAttribute("aria-label", `Close ${name}`);
      if (list.children[index] !== pill) list.insertBefore(pill, list.children[index] ?? null);
    });
    if (focused && !focused.isConnected) gBrowser.selectedBrowser.focus();
    const current = pills.get(gBrowser.selectedTab);
    if (view.shown && current) current.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: reduced(win) ? "auto" : "smooth" });
    onChange(all.length);
  }

  /** A new page joined: its pill slides in and flashes once. */
  function arrive() {
    paint();
    const pill = pills.get(cardsOf(gBrowser).at(-1));
    if (!pill || row.hidden) return;
    if (!reduced(win)) {
      pill.animate([{ opacity: 0, transform: "translateY(-6px) scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: SETTLE });
    }
    try { LimaSignal.flash(pill); } catch {}
  }

  /** Step `delta` pages (⌃Tab, ⌃⇧Tab), wrapping round. */
  function step(delta) {
    const all = cardsOf(gBrowser);
    if (all.length < 2) return false;
    select(all[stepPage(all.indexOf(gBrowser.selectedTab), all.length, delta)]);
    return true;
  }

  /** ⌘1–9. */
  function pick(digit) {
    const all = cardsOf(gBrowser);
    const index = pageForDigit(digit, all.length);
    if (index < 0 || all.length < 2) return false;
    select(all[index]);
    return true;
  }

  /** ⌘⇧\: the keyboard goes into the row, on the page you're on. */
  function focusRow() {
    if (row.hidden) return false;
    pills.get(gBrowser.selectedTab)?.focus();
    return true;
  }

  gBrowser.tabContainer.addEventListener("TabSelect", () => paint());
  gBrowser.tabContainer.addEventListener("TabOpen", () => win.setTimeout(paint, 0));
  gBrowser.tabContainer.addEventListener("TabClose", () => win.setTimeout(paint, 0));
  gBrowser.tabContainer.addEventListener("TabMove", () => paint());
  gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
    if (event.detail?.changed?.some(name => ["image", "label", "busy"].includes(name))) paint();
  });
  paint();
  return { paint, arrive, step, pick, focusRow, closePage, row, list, pillOf: tab => pills.get(tab) ?? null };
}

/** Open in Lima: the card's picture travels from where Mini Lima was
 * (`from`, screen coordinates) to `tab`'s row in the main window `main`,
 * and the row flashes lime. */
export function flyIntoSidebar(main, tab, { from = null, picture = null } = {}) {
  const doc = main.document;
  const flash = () => { try { LimaSignal.flash(tab); } catch {} };
  const row = tab?.isConnected ? tab : null;
  const target = row?.getBoundingClientRect();
  const visible = target && target.width > 4 && target.height > 4 && target.right > 0 && target.left < main.innerWidth;
  if (!from || reduced(main) || !visible) {
    main.requestAnimationFrame(flash);
    return null;
  }
  // Mini Lima's frame in this window's coordinates, kept inside the window.
  const left = Math.max(0, Math.min(main.innerWidth - 80, from.left - main.mozInnerScreenX));
  const top = Math.max(0, Math.min(main.innerHeight - 60, from.top - main.mozInnerScreenY));
  const width = Math.min(from.width, main.innerWidth - left), height = Math.min(from.height, main.innerHeight - top);
  const card = doc.createElementNS(HTML, "div");
  card.className = "lima-mini-flyer";
  card.setAttribute("aria-hidden", "true");
  Object.assign(card.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  if (picture) card.style.backgroundImage = `url("${picture.replace(/["\\\n]/g, encodeURIComponent)}")`;
  doc.documentElement.append(card);
  const dx = target.left + target.width / 2 - (left + width / 2), dy = target.top + target.height / 2 - (top + height / 2);
  const scaleX = target.width / width, scaleY = target.height / height;
  const flight = card.animate([
    { transform: "none", opacity: 1, borderRadius: "12px" },
    { transform: `translate(${dx * 0.7}px, ${dy * 0.7}px) scale(${Math.max(scaleX, 0.3)}, ${Math.max(scaleY, 0.12)})`, opacity: 0.9, offset: 0.7 },
    { transform: `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`, opacity: 0.2, borderRadius: "40px" },
  ], { duration: MOTION.gather + 200, easing: SETTLE, fill: "forwards" });
  flight.finished.then(() => { card.remove(); flash(); }, () => { card.remove(); flash(); });
  return flight;
}
