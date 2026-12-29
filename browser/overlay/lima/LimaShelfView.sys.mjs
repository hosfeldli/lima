/* The Shelf's section headers and its dragging (LimaShelf has the sections
 * themselves).
 *
 * Zen reads the children of its Essentials element to count columns, place a
 * drop, keep its windows in step and restore a session, and expects tiles
 * only (ZenDragAndDrop #countEssentialColumns, ZenWindowSync's
 * previousElementSibling, ZenEssentialsPromo). So nothing is added there:
 * the headers are in a layer beside it, over room the tiles leave with a
 * margin. A closed section's tiles stay in the grid, laid out at no size,
 * so tab switching, ⌃Tab, calls and session restore see them as ever.
 *
 * Dragging a tile is Firefox's and Zen's own drag. On a Shelf without
 * sections Zen places the drop; Lima only adds the New Section place at the
 * end. With sections the grid has gaps Zen's even-grid arithmetic can't
 * follow, so Lima says where the tile lands and moves it as Zen does.
 * Headers are dragged with the mouse, to move the whole section. */

import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { MOTION } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { SETTLE } from "resource://lima/LimaMotion.sys.mjs";
import { haptic } from "resource://lima/LimaHaptics.sys.mjs";
import { NAME_LIMIT, hasSections, sectionLabel } from "resource://lima/ui/shelf.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const TAB_TYPE = "application/x-moz-tabbrowser-tab";
/** As long as a folder takes to open under a tab you hold over it. */
const OPEN_DELAY = 650;
const THRESHOLD = 5;
const ICONS = 5;

const cssURL = url => `url("${String(url).replace(/["\\\n]/g, encodeURIComponent)}")`;

export class LimaShelfView {
  constructor(win, shelf) {
    this.win = win;
    this.doc = win.document;
    this.actions = shelf;
    this.heads = new Map();
    this.last = null;
    this.drag = null;
    this.press = null;
    this.timer = 0;
    this.hovering = null;
    this.sizes = new win.ResizeObserver(() => this.position());
    this.listen();
  }

  el(tag, props = {}, ...children) {
    const node = this.doc.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "text") node.textContent = value;
      else if (key === "class") node.className = value;
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  }

  /** The layer beside Zen's Essentials, made when there's something to show. */
  layer() {
    if (this.host?.isConnected) return this.host;
    this.slot = this.el("div", { class: "lima-shelf-new", text: "New section", hidden: "" });
    this.line = this.el("div", { class: "lima-shelf-line", hidden: "" });
    this.host = this.el("div", { id: "lima-shelf-heads" }, this.slot, this.line);
    this.doc.getElementById("zen-essentials")?.append(this.host);
    return this.host;
  }

  /* MARK: Headers */

  draw(state) {
    this.last = state;
    const { shelf, layout, nodes, section, appearing } = state;
    const on = hasSections(shelf);
    section.toggleAttribute("lima-shelf-sections", on);
    section.style.setProperty("--lima-shelf-tail", layout.tail);
    if (!on && !this.heads.size && !this.drag) return;
    this.layer();
    this.sizes.disconnect();
    this.sizes.observe(section);
    const live = new Set();
    shelf.forEach((item, index) => {
      if (!item.headed) return;
      live.add(item.key);
      const head = this.heads.get(item.key) ?? this.makeHead(item.key);
      this.fill(head, item, sectionLabel(shelf, index), nodes);
      // In the Shelf's order, so Tab and VoiceOver follow it.
      if (this.host.children[live.size - 1] !== head) this.host.insertBefore(head, this.host.children[live.size - 1] ?? null);
    });
    for (const [key, head] of this.heads) if (!live.has(key)) { head.remove(); this.heads.delete(key); }
    this.position();
    if (appearing.length && on && !this.still()) {
      for (const tile of appearing) tile.animate([{ opacity: 0, translate: "0 -4px" }, { opacity: 1, translate: "0 0" }], { duration: MOTION.open, easing: SETTLE });
    }
  }

  still() { return this.win.matchMedia("(prefers-reduced-motion: reduce)").matches; }

  makeHead(key) {
    const toggle = this.el("button", { type: "button", class: "lima-shelf-toggle" },
      this.el("span", { class: "lima-shelf-name" }), this.el("span", { class: "lima-shelf-icons", "aria-hidden": "true" }),
      this.el("span", { class: "lima-shelf-count", "aria-hidden": "true" }), this.el("span", { class: "lima-shelf-chevron", "aria-hidden": "true" }));
    const more = this.el("button", { type: "button", class: "lima-shelf-more", "aria-haspopup": "menu", title: "Section options" },
      this.el("span", { class: "lima-glyph" }));
    more.firstChild.style.maskImage = 'url("resource://lima-ui/icons/more.svg")';
    const head = this.el("div", { class: "lima-shelf-head", "data-key": key }, toggle, more);
    toggle.addEventListener("click", () => {
      if (this.swallow) { this.swallow = false; return; }
      this.actions.setClosed(this.win, key, toggle.getAttribute("aria-expanded") === "true");
    });
    // The two clicks before it have put the section back as it was.
    toggle.addEventListener("dblclick", () => this.rename(key));
    toggle.addEventListener("mousedown", event => {
      this.swallow = false;
      if (event.button === 0 && !event.ctrlKey) this.press = { key, head, x: event.clientX, y: event.clientY };
    });
    toggle.addEventListener("keydown", event => this.keys(event, key));
    more.addEventListener("click", () => this.doc.getElementById("lima-shelf-menu").openPopup(more, "after_end", 0, 2, true, false));
    head.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
      const menu = this.doc.getElementById("lima-shelf-menu");
      // From the keyboard there's no pointer to open it at.
      if (event.button === 2) menu.openPopupAtScreen(event.screenX, event.screenY, true, event);
      else menu.openPopup(more, "after_end", 0, 2, true, false);
    });
    this.heads.set(key, head);
    this.layer().insertBefore(head, this.slot);
    return head;
  }

  /** ← closes, → opens, ⌥↑ and ⌥↓ move the section, F2 names it. */
  keys(event, key) {
    const { shelf } = this.last;
    const index = shelf.findIndex(section => section.key === key);
    if (event.metaKey || event.ctrlKey || event.shiftKey || index < 0) return;
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      this.actions.moveSection(this.win, key, event.key === "ArrowUp" ? index - 1 : index + 2);
      this.heads.get(key)?.querySelector(".lima-shelf-toggle").focus();
    } else if (!event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) this.actions.setClosed(this.win, key, event.key === "ArrowLeft");
    else if (event.key === "F2") this.rename(key);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  fill(head, section, label, nodes) {
    const { closed, name, tiles } = section;
    const [toggle, more] = head.children;
    const [title, icons, count] = toggle.children;
    if (title.textContent !== name) title.textContent = name;
    head.toggleAttribute("data-closed", closed);
    head.toggleAttribute("data-unnamed", !name);
    toggle.setAttribute("aria-expanded", String(!closed));
    toggle.setAttribute("aria-label", `${label}, ${tiles.length} ${tiles.length === 1 ? "tile" : "tiles"}`);
    toggle.title = closed ? tiles.map(id => nodes.get(id)?.label ?? "").filter(Boolean).slice(0, 12).join("\n") : "";
    more.setAttribute("aria-label", `Options for ${label}`);
    count.textContent = closed ? String(tiles.length) : "";
    // A closed section still hints at what's in it.
    const images = closed ? tiles.slice(0, ICONS).map(id => {
      const node = nodes.get(id);
      return (node?.localName === "tab" ? node : node?.tabs?.[0])?.getAttribute("image") ?? "";
    }) : [];
    const drawn = images.join("\n");
    if (icons.limaDrawn === drawn && icons.children.length === images.length) return;
    icons.limaDrawn = drawn;
    icons.replaceChildren(...images.map(image => {
      const icon = this.el("span", image ? {} : { class: "lima-shelf-blank" });
      if (image) icon.style.backgroundImage = cssURL(image);
      return icon;
    }));
  }

  /** Puts each header in the room above its tile. */
  position() {
    if (!this.last || !this.host?.isConnected) return;
    const { layout, nodes, section } = this.last;
    const { host } = this;
    const height = parseFloat(this.win.getComputedStyle(host).getPropertyValue("--lima-shelf-head")) || 24;
    host.style.top = `${section.offsetTop}px`;
    host.style.left = `${section.offsetLeft}px`;
    host.style.width = `${section.offsetWidth}px`;
    const slot = this.slot.hidden ? 0 : this.slot.offsetHeight + 6;
    const foot = section.offsetHeight - slot - layout.tail * height;
    for (const { key, tile, up } of layout.heads) {
      const head = this.heads.get(key);
      const node = nodes.get(tile);
      const top = node ? node.offsetTop - up * height : foot + up * height;
      if (!head) continue;
      // A new header is simply there; one that was already slides.
      const fresh = head.limaTop === undefined;
      if (fresh) head.style.transition = "none";
      head.limaTop = top;
      head.style.translate = `0 ${Math.round(top)}px`;
      if (fresh) { head.getBoundingClientRect(); head.style.transition = ""; }
    }
    if (slot) this.slot.style.translate = `0 ${Math.round(section.offsetHeight - slot + 4)}px`;
  }

  /** Types a section's name where it shows. Return keeps it, Escape doesn't. */
  rename(key, options = {}) {
    const head = this.heads.get(key);
    if (!head || head.querySelector("input")) return;
    const [toggle] = head.children;
    const name = this.last.shelf.find(section => section.key === key)?.name ?? "";
    const input = this.el("input", { type: "text", class: "lima-shelf-input", maxlength: String(NAME_LIMIT), "aria-label": "Section name", placeholder: "Name this section" });
    input.value = name;
    let over = false;
    const finish = (keep, refocus) => {
      if (over) return;
      over = true;
      const value = input.value;
      input.remove();
      head.removeAttribute("data-renaming");
      if (keep) this.actions.rename(this.win, key, value, options);
      if (refocus) toggle.focus();
    };
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      finish(event.key === "Enter", true);
    });
    for (const type of ["mousedown", "click", "dblclick", "contextmenu"]) input.addEventListener(type, event => event.stopPropagation());
    input.addEventListener("blur", () => finish(true, false));
    head.setAttribute("data-renaming", "");
    head.append(input);
    input.focus();
    input.select();
  }

  /* MARK: Dragging */

  listen() {
    const { win } = this;
    win.addEventListener("dragover", event => this.over(event), true);
    win.addEventListener("drop", event => this.dropped(event), true);
    win.addEventListener("dragleave", event => { if (!event.relatedTarget) this.point(null); }, true);
    win.addEventListener("dragend", () => this.end(), true);
    // Headers move with the mouse, as Lima's own buttons do.
    win.addEventListener("mousemove", event => this.moveHead(event), true);
    win.addEventListener("mouseup", event => this.dropHead(event), true);
    win.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !this.press?.moving) return;
      event.preventDefault();
      event.stopPropagation();
      this.dropHead(event, true);
    }, true);
    win.addEventListener("blur", () => { if (this.press) this.dropHead(null, true); });
    win.addEventListener("unload", () => { win.clearTimeout(this.timer); this.sizes.disconnect(); }, { once: true });
  }

  /** The tabs being dragged, when they're this window's and only being moved. */
  dragged(event) {
    const count = event.dataTransfer?.mozItemCount ?? 0;
    if (!count || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return [];
    const tabs = [];
    for (let index = 0; index < count; index++) {
      let tab = null;
      try { tab = event.dataTransfer.mozGetDataAt(TAB_TYPE, index); } catch { return []; }
      if (tab?.documentGlobal !== this.win || !tab.isConnected) return [];
      // A split view is dragged by its label.
      if (tab.localName !== "tab") tab = tab.group?.hasAttribute?.("split-view-group") ? tab.group.tabs[0] : null;
      if (!tab || tab.closing || tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("zen-glance-tab")) return [];
      tabs.push(tab);
    }
    return [...new Set(tabs.length === 1 && tabs[0].multiselected ? this.win.gBrowser.selectedTabs : tabs)];
  }

  /** Where a drop lands: { key, before, tile, after } in a section (`tile`
   * is where the mark goes), { head } on a header, { slot } for a new one. */
  target(event) {
    const node = event.target;
    if (!node?.closest?.("#zen-essentials") || !this.last) return null;
    if (node.closest(".lima-shelf-new")) return { slot: true, key: null };
    const head = node.closest(".lima-shelf-head");
    if (head) return { head, key: head.dataset.key };
    const { shelf, section } = this.last;
    if (!hasSections(shelf)) return null;
    // Between two tiles, measured where they are, not where they're moving to.
    const box = section.getBoundingClientRect();
    const x = event.clientX - box.left, y = event.clientY - box.top;
    let at = shelf[0];
    for (const item of shelf) if (item.headed && this.heads.get(item.key)?.limaTop <= y) at = item;
    const tiles = at.tiles.map(id => this.last.nodes.get(id)).filter(tile => tile?.isConnected && !tile.hasAttribute("lima-shelf-hidden"));
    if (at.closed || !tiles.length) return { head: this.heads.get(at.key) ?? null, key: at.key };
    const rtl = this.win.getComputedStyle(section).direction === "rtl";
    const next = tiles.find(tile => {
      const middle = tile.offsetLeft + tile.offsetWidth / 2;
      return y < tile.offsetTop || y <= tile.offsetTop + tile.offsetHeight + 2 && (rtl ? x > middle : x < middle);
    });
    // At a line's end the mark stays on that line.
    const last = next ? tiles[tiles.indexOf(next) - 1] : tiles.at(-1);
    const sameLine = next && y >= next.offsetTop;
    return { key: at.key, before: next ?? null, tile: next && (sameLine || !last) ? next : last, after: !(next && (sameLine || !last)) };
  }

  over(event) {
    const tabs = this.dragged(event);
    if (!tabs.length) { if (this.drag) this.point(null); return; }
    if (!this.drag) this.begin(tabs);
    const target = this.target(event);
    this.point(target);
    if (!target) return;
    this.claim(event);
    LimaZen.clearDragVisuals(this.win);
  }

  claim(event) {
    // Icons react to what's held over them even though nothing after this sees it.
    if (event.type === "dragover") try { this.win.limaIconDragOver?.(event); } catch (error) { Cu.reportError(error); }
    event.preventDefault();
    event.stopImmediatePropagation();
    event.dataTransfer.dropEffect = "move";
  }

  begin(tabs) {
    this.drag = { tabs };
    // The place for a new section shows for tiles, when there's more than one.
    if (!this.last || !tabs.every(tab => tab.hasAttribute("zen-essential")) || this.last.nodes.size < 2) return;
    this.layer();
    this.sizes.observe(this.last.section);
    this.slot.hidden = false;
    this.last.section.setAttribute("lima-shelf-drag", "");
    this.position();
  }

  end() {
    this.point(null);
    if (!this.drag) return;
    this.drag = null;
    if (this.slot) this.slot.hidden = true;
    this.last?.section.removeAttribute("lima-shelf-drag");
    this.position();
  }

  /** Marks where the drop would land, and opens a closed section held over. */
  point(target) {
    for (const head of this.heads.values()) head.toggleAttribute("data-over", head === target?.head);
    this.slot?.toggleAttribute("data-over", !!target?.slot);
    if (this.line) {
      this.line.hidden = !target?.tile;
      if (target?.tile) {
        const { tile, after } = target;
        const rtl = this.win.getComputedStyle(tile).direction === "rtl";
        this.line.removeAttribute("data-across");
        this.line.style.cssText = `inline-size: 2px; block-size: ${tile.offsetHeight - 12}px; translate: ${tile.offsetLeft + (after !== rtl ? tile.offsetWidth + 1 : -3)}px ${tile.offsetTop + 6}px`;
      }
    }
    const key = target?.head && target.head.hasAttribute("data-closed") ? target.key : null;
    if (key === this.hovering) return;
    this.win.clearTimeout(this.timer);
    this.hovering = key;
    if (key) this.timer = this.win.setTimeout(() => { if (this.drag) this.actions.setClosed(this.win, key, false); }, OPEN_DELAY);
  }

  dropped(event) {
    const tabs = this.dragged(event);
    const target = tabs.length ? this.target(event) : null;
    this.end();
    if (!target) return;
    this.claim(event);
    // The drag ends first: moving its tab now could cut it short.
    const { win, actions } = this;
    win.setTimeout(() => {
      if (target.slot) actions.newSection(win, tabs);
      else actions.place(win, tabs, { key: target.key, before: target.before ?? null });
      haptic(win, "snap");
    }, 0);
  }

  moveHead(event) {
    const { press } = this;
    if (!press) return;
    if (!(event.buttons & 1)) { this.dropHead(event, true); return; }
    if (!press.moving) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < THRESHOLD) return;
      press.moving = true;
      press.head.setAttribute("data-lifted", "");
    }
    event.preventDefault();
    event.stopPropagation();
    // Above or below the middle of each section, header and tiles.
    const { shelf, section } = this.last;
    const box = section.getBoundingClientRect();
    const y = event.clientY - box.top;
    const tops = shelf.map(item => (item.headed ? this.heads.get(item.key)?.limaTop ?? 0 : 0));
    const floor = shelf[0].headed ? 0 : 1;
    const end = section.offsetHeight;
    let to = floor;
    for (let index = floor; index < shelf.length; index++) if (y > (tops[index] + (tops[index + 1] ?? end)) / 2) to = index + 1;
    press.to = to;
    this.line.hidden = false;
    this.line.setAttribute("data-across", "");
    this.line.style.cssText = `inline-size: calc(100% - 20px); block-size: 2px; translate: 10px ${Math.max(0, (tops[to] ?? end) - 1)}px`;
  }

  dropHead(event, cancel = false) {
    const { press } = this;
    this.press = null;
    if (!press?.moving) return;
    press.head.removeAttribute("data-lifted");
    this.line.hidden = true;
    // The click that follows isn't one on the header.
    this.swallow = true;
    this.win.setTimeout(() => { this.swallow = false; }, 0);
    if (event) { event.preventDefault(); event.stopPropagation(); }
    if (!cancel && this.actions.moveSection(this.win, press.key, press.to)) haptic(this.win, "snap");
  }
}
