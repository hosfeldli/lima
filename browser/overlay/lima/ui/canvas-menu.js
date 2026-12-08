/* The right-click menu for canvases and research boards: a small floating
 * list in the shape of the Notebook's format menus. Items run on click or
 * Return; the arrow keys move between them, Escape closes it and gives the
 * focus back. A row of swatches (colours) or small buttons (text style)
 * sits on one line. The same menu opens from the toolbar's buttons, from
 * ⇧F10 or the menu key, so everything in it is reachable by keyboard. */
import { el } from "./lib.js";

let open = null;
let skipClick = null;

export function closeCanvasMenu() {
  if (!open) return;
  const { node, restore, cleanup } = open;
  open = null;
  cleanup();
  node.remove();
  restore?.focus?.({ preventScroll: true });
}

/**
 * items: { label, run, key?, disabled?, checked? } | "-" | { heading } |
 *        { row: [{ label, title, run, pressed?, color? }], label }
 * at: { x, y } in client pixels, or an element to drop down from.
 */
export function showCanvasMenu(items, at, { label = "Canvas", restore = document.activeElement } = {}) {
  closeCanvasMenu();
  const choose = run => () => { closeCanvasMenu(); run(); };
  const list = items.filter(Boolean).filter((item, index, all) => item !== "-" || (index > 0 && all[index - 1] !== "-" && index < all.length - 1));
  const node = el("div", { class: "fmt-menu canvas-menu", role: "menu", "aria-label": label },
    list.map(item => {
      if (item === "-") return el("div", { class: "fmt-menu-sep", role: "separator" });
      if (item.heading) return el("div", { class: "canvas-menu-heading", text: item.heading });
      if (item.row) return el("div", { class: "canvas-menu-row", role: "group", "aria-label": item.label },
        item.row.map(entry => el("button", { type: "button", role: "menuitemradio", class: `canvas-menu-chip${entry.color ? " swatch" : ""}`,
          "aria-checked": String(!!entry.pressed), title: entry.title ?? entry.label, "aria-label": entry.title ?? entry.label,
          "data-color": entry.color ?? null, onclick: choose(entry.run) }, entry.color ? "" : entry.label)));
      return el("button", { type: "button", class: "fmt-menu-item", role: item.checked === undefined ? "menuitem" : "menuitemcheckbox",
        "aria-checked": item.checked === undefined ? null : String(!!item.checked), disabled: item.disabled ? "" : null, onclick: choose(item.run) },
      el("span", { class: "canvas-menu-check", "aria-hidden": "true", text: item.checked ? "✓" : "" }), el("span", { text: item.label }), item.key ? el("kbd", { text: item.key }) : el("span"));
    }));
  document.body.append(node);
  // Place it at the pointer (or under the button), kept on screen.
  const anchor = at instanceof Element ? at.getBoundingClientRect() : null;
  const x = anchor ? anchor.left : at.x, y = anchor ? anchor.bottom + 4 : at.y;
  const { width, height } = node.getBoundingClientRect();
  node.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  node.style.top = `${Math.max(8, y + height > innerHeight - 8 ? Math.max(8, y - height) : y)}px`;
  const focusable = () => [...node.querySelectorAll("button:not([disabled])")];
  const onKey = event => {
    const buttons = focusable();
    const index = buttons.indexOf(document.activeElement);
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); closeCanvasMenu(); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = index < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : (index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length;
      buttons[next]?.focus();
    } else if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && document.activeElement?.closest(".canvas-menu-row")) {
      event.preventDefault();
      buttons[(index + (event.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    }
    event.stopPropagation();
  };
  const onPointer = event => {
    if (node.contains(event.target)) return;
    // Pressing the button that opened it closes it (and doesn't reopen it).
    if (open?.button?.contains(event.target)) skipClick = open.button;
    closeCanvasMenu();
  };
  const onBlur = () => setTimeout(() => { if (open?.node === node && !node.contains(document.activeElement)) closeCanvasMenu(); }, 0);
  node.addEventListener("keydown", onKey);
  node.addEventListener("focusout", onBlur);
  document.addEventListener("pointerdown", onPointer, true);
  addEventListener("blur", closeCanvasMenu);
  open = { node, restore, cleanup: () => { document.removeEventListener("pointerdown", onPointer, true); removeEventListener("blur", closeCanvasMenu); } };
  focusable()[0]?.focus({ preventScroll: true });
  return node;
}

/** A toolbar button that opens a menu built when it's pressed. */
export function menuButton(text, build, { title = text, label = text } = {}) {
  const button = el("button", { type: "button", class: "ghost canvas-menu-button", "aria-haspopup": "menu", title,
    onclick: () => { if (skipClick === button) { skipClick = null; return; } showCanvasMenu(build(), button, { label, restore: button }); if (open) open.button = button; } }, text);
  return button;
}
