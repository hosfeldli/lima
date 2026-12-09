/* Mini Lima's pages as stacked cards, and the card that flies into the
 * sidebar when you open one in Lima.
 *
 * Stack. Each page is a tab of the Mini Lima window; there's no tab strip.
 * The page you're on is the top card. With more, the one before it peeks
 * above the top edge (a second sliver behind it for three or more), with
 * its icon, title and "+1". A new link slides in on top and the "+1"
 * pulses. Click the peek (or press ⌘⇧\) to fan the cards out over the
 * page: pick one, close one with its ×, or Esc to fold them back.
 *
 * Handoff. Open in Lima moves the page, live, into your main window. A
 * picture of the card travels from where Mini Lima was to the page's new
 * row in the sidebar, which flashes lime (LimaSignal, as a new group
 * does). Under Reduce Motion nothing travels: the row only flashes. */
import { fanLayout, siteName, stackView } from "resource://lima/ui/mini-view.sys.mjs";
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
  const pictures = new WeakMap();

  const peekBack = el("div", { class: "lima-mini-peek", "data-depth": "2", "aria-hidden": "true" });
  const peekIcon = el("span", { class: "lima-mini-peek-icon", "aria-hidden": "true" });
  const peekTitle = el("span", { class: "lima-mini-peek-title" });
  const badge = el("span", { class: "lima-mini-peek-count" });
  const peek = el("button", { type: "button", class: "lima-mini-peek", "data-depth": "1", title: "Show all pages (⇧⌘\\)",
    onclick: () => openFan() }, peekIcon, peekTitle, badge);
  const stack = el("div", { id: "lima-mini-stack", hidden: true }, peekBack, peek);
  const cards = el("div", { class: "lima-mini-fan-cards", role: "listbox", "aria-label": "Pages in Mini Lima" });
  const fan = el("div", { id: "lima-mini-fan", hidden: true, role: "dialog", "aria-label": "Pages in Mini Lima",
    onclick: event => { if (event.target === fan) closeFan(); } },
  el("p", { class: "lima-mini-fan-title" }, "Pages in Mini Lima"), cards);
  doc.getElementById("lima-mini-bar")?.after(stack, fan);

  function paint() {
    const list = cardsOf(gBrowser);
    const view = stackView(list.length);
    stack.hidden = view.peeks === 0;
    stack.dataset.peeks = String(view.peeks);
    root.toggleAttribute("lima-mini-stacked", !stack.hidden);
    peekBack.hidden = view.peeks < 2;
    // The peek shows the card right under the top one.
    const top = gBrowser.selectedTab;
    const under = list.filter(tab => tab !== top).at(-1);
    if (under) {
      const image = under.getAttribute("image");
      peekIcon.style.backgroundImage = image ? `url("${image.replace(/["\\\n]/g, encodeURIComponent)}")` : `url("${ICON("globe")}")`;
      peekTitle.textContent = under.label || siteName(under.linkedBrowser?.currentURI?.spec) || "Page";
    }
    badge.textContent = view.badge;
    peek.setAttribute("aria-label", `${view.badge} ${list.length - 1 === 1 ? "page" : "pages"} under this one: show all`);
    if (!fan.hidden) paintFan();
    onChange(list.length);
  }

  /** A new page slid in on top: the page frame rises in and the count pulses. */
  function arrive() {
    paint();
    const frame = doc.getElementById("tabbrowser-tabbox");
    if (reduced(win)) { badge.toggleAttribute("data-pulse", true); win.setTimeout(() => badge.removeAttribute("data-pulse"), 1400); return; }
    frame?.animate([{ transform: "translateY(26px) scale(.985)", opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: 280, easing: SETTLE });
    badge.removeAttribute("data-pulse");
    void badge.offsetWidth;
    badge.setAttribute("data-pulse", "");
    win.setTimeout(() => badge.removeAttribute("data-pulse"), 1400);
  }

  async function openFan() {
    const list = cardsOf(gBrowser);
    if (list.length < 2) return;
    // The card you're on, as it looks now.
    pictures.set(gBrowser.selectedTab, await pictureOf(win, gBrowser.selectedTab));
    fan.hidden = false;
    root.setAttribute("lima-mini-fan", "");
    paintFan({ animate: true });
    cards.querySelector('[aria-selected="true"]')?.focus();
  }

  function closeFan() {
    if (fan.hidden) return false;
    fan.hidden = true;
    root.removeAttribute("lima-mini-fan");
    cards.replaceChildren();
    gBrowser.selectedBrowser.focus();
    return true;
  }

  function paintFan({ animate = false } = {}) {
    const list = cardsOf(gBrowser);
    if (list.length < 2) { closeFan(); return; }
    const box = fan.getBoundingClientRect();
    const places = fanLayout(list.length, box.width - 32);
    cards.replaceChildren(...list.map((tab, index) => {
      const image = pictures.get(tab) ?? tab.limaThumbnail?.data ?? null;
      const icon = tab.getAttribute("image");
      const spec = tab.linkedBrowser?.currentURI?.spec ?? "";
      const card = el("div", { class: "lima-mini-card", role: "option", tabindex: "0", "aria-selected": String(tab.selected),
        "aria-label": `${tab.label || siteName(spec)}, ${siteName(spec)}` },
      el("div", { class: "lima-mini-card-picture", "data-empty": image ? null : "" },
        image ? el("img", { src: image, alt: "" }) : icon ? el("img", { class: "lima-mini-card-icon", src: icon, alt: "" }) : glyph("globe")),
      el("div", { class: "lima-mini-card-text" },
        el("strong", {}, tab.label || siteName(spec) || "Page"),
        el("span", {}, siteName(spec))),
      el("button", { type: "button", class: "lima-mini-card-close", title: "Close this page", "aria-label": `Close ${tab.label}`,
        onclick: event => { event.stopPropagation(); gBrowser.removeTab(tab, { animate: false }); win.setTimeout(paint, 0); } }, glyph("close")));
      const pick = () => { gBrowser.selectedTab = tab; closeFan(); };
      card.addEventListener("click", pick);
      card.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(); }
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault();
          const all = [...cards.children];
          all[(all.indexOf(card) + (event.key === "ArrowRight" ? 1 : all.length - 1)) % all.length]?.focus();
        }
        if (event.key === "Backspace" || event.key === "Delete") { event.preventDefault(); card.querySelector(".lima-mini-card-close")?.click(); }
      });
      const { x, y, rotate } = places[index];
      card.style.setProperty("--x", `${x}px`);
      card.style.setProperty("--y", `${y}px`);
      card.style.setProperty("--r", `${rotate}deg`);
      if (animate && !reduced(win)) {
        // From the stack, under the top card, out into the fan.
        card.animate([{ translate: `0 ${-box.height / 2 + 40}px`, rotate: "0deg", scale: "0.7", opacity: 0 },
          { translate: `${x}px ${y}px`, rotate: `${rotate}deg`, scale: "1", opacity: 1 }],
        { duration: 300, delay: Math.min(index * 24, 120), easing: SETTLE, fill: "backwards" });
      } else if (animate) {
        card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
      }
      return card;
    }));
  }

  fan.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeFan(); }
  });
  gBrowser.tabContainer.addEventListener("TabSelect", () => paint());
  gBrowser.tabContainer.addEventListener("TabOpen", () => win.setTimeout(paint, 0));
  gBrowser.tabContainer.addEventListener("TabClose", () => win.setTimeout(paint, 0));
  gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
    if (event.detail?.changed?.some(name => ["image", "label"].includes(name))) paint();
  });
  win.addEventListener("resize", () => { if (!fan.hidden) paintFan(); });
  paint();
  return { paint, arrive, openFan, closeFan, get fanOpen() { return !fan.hidden; }, stack, fan, badge };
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
