/* Motion for Settings, so changes are easy to see: a group slides a few
 * pixels and crossfades in, disclosures and expandable rows open with a
 * height transition, a saved setting shows a small check that fades, list
 * rows slide in and collapse out, and a setting you jumped to from Lima
 * Search pulses once in lime. Everything is under 220 ms (the check lingers
 * so you can see it, but it doesn't move). Under Reduce Motion nothing
 * travels or resizes: rows appear and go at once and the pulse is a still
 * tint. */
import { el, icon } from "./lib.js";

/** Settings' durations, inside DESIGN.md's 140–220 ms motion tokens. */
export const SETTINGS_MOTION = { group: 180, expand: 180, enter: 160, leave: 140, pulse: 900, check: 1400 };
const EASE = "cubic-bezier(.2, .8, .25, 1)";

export const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A Settings group coming into view: 6 px up and a crossfade. */
export function slideIn(node) {
  if (reduceMotion() || !node.animate) return null;
  return node.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
    { duration: SETTINGS_MOTION.group, easing: EASE });
}

/** Opens or closes `node` with a height transition, then sets `hidden`. */
export function expand(node, open) {
  node.limaExpand?.cancel();
  if (reduceMotion() || !node.animate) { node.hidden = !open; return Promise.resolve(); }
  if (open) node.hidden = false;
  const height = node.scrollHeight;
  node.style.overflow = "hidden";
  const animation = node.animate(open ? [{ height: "0px", opacity: 0 }, { height: `${height}px`, opacity: 1 }]
    : [{ height: `${height}px`, opacity: 1 }, { height: "0px", opacity: 0 }], { duration: SETTINGS_MOTION.expand, easing: EASE });
  node.limaExpand = animation;
  return animation.finished.then(() => {
    node.style.overflow = "";
    if (!open) node.hidden = true;
  }, () => {});
}

/** Gives every <details> under `root` a height transition when it opens or
 * closes (Advanced sections, expandable rows). The summary still toggles it. */
export function animateDisclosures(root) {
  root.addEventListener("click", event => {
    const summary = event.target.closest?.("summary");
    const details = summary?.parentElement;
    if (!details || details.localName !== "details" || !root.contains(details) || reduceMotion()) return;
    event.preventDefault();
    const body = [...details.children].filter(child => child !== summary);
    if (details.open) {
      const height = details.offsetHeight, closed = summary.offsetHeight;
      details.style.overflow = "hidden";
      details.animate([{ height: `${height}px` }, { height: `${closed}px` }], { duration: SETTINGS_MOTION.expand, easing: EASE })
        .finished.then(() => { details.open = false; details.style.overflow = ""; }, () => {});
    } else {
      const closed = details.offsetHeight;
      details.open = true;
      const height = details.offsetHeight;
      details.style.overflow = "hidden";
      details.animate([{ height: `${closed}px` }, { height: `${height}px` }], { duration: SETTINGS_MOTION.expand, easing: EASE })
        .finished.then(() => { details.style.overflow = ""; }, () => {});
      for (const child of body) child.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: SETTINGS_MOTION.expand, easing: "ease-out" });
    }
  });
}

/** A row that just joined its list slides in from 4 px above. */
export function enter(node) {
  if (reduceMotion() || !node.animate) return;
  node.dataset.motion = "enter";
  node.animate([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }],
    { duration: SETTINGS_MOTION.enter, easing: EASE });
}

/** A row leaving its list collapses out, then is removed. */
export function collapseOut(node) {
  if (reduceMotion() || !node.animate || !node.isConnected) { node.remove(); return Promise.resolve(); }
  const height = node.offsetHeight;
  node.style.overflow = "hidden";
  return node.animate([{ height: `${height}px`, opacity: 1 }, { height: "0px", opacity: 0, paddingBlock: "0px", marginBlock: "0px" }],
    { duration: SETTINGS_MOTION.leave, easing: "cubic-bezier(.5, 0, .75, .2)" }).finished.then(() => node.remove(), () => node.remove());
}

/** Replaces `list`'s rows with `rows` (each with data-key), sliding new keys
 * in and collapsing removed ones out. The first fill doesn't animate. */
export function reconcile(list, rows) {
  const old = [...list.children].filter(child => child.dataset.key && child.dataset.leaving !== "true");
  const before = new Map(old.map(child => [child.dataset.key, child]));
  const first = !list.dataset.filled;
  list.dataset.filled = "true";
  const keys = new Set(rows.map(row => row.dataset.key));
  // Each row leaving stays where it was, before the row that followed it,
  // until it has collapsed.
  const leaving = old.map((node, index) => [node, old.slice(index + 1).find(next => keys.has(next.dataset.key))?.dataset.key])
    .filter(([node]) => !keys.has(node.dataset.key));
  list.replaceChildren(...rows);
  for (const [node, nextKey] of leaving) {
    node.dataset.leaving = "true";
    list.insertBefore(node, rows.find(row => row.dataset.key === nextKey) ?? null);
    collapseOut(node);
  }
  if (!first) for (const row of rows) if (!before.has(row.dataset.key)) enter(row);
}

/** A list that changed (a filter): a quick crossfade, no travel. */
export function refresh(node) {
  if (reduceMotion() || !node.animate) return;
  node.dataset.motion = "refresh";
  node.animate([{ opacity: .35 }, { opacity: 1 }], { duration: SETTINGS_MOTION.enter, easing: "ease-out" });
}

/** Pulses `node` once in lime: the setting you jumped to. Reduce Motion
 * holds a still tint briefly instead. */
export function pulse(node) {
  node.classList.remove("setting-pulse");
  void node.offsetWidth;
  node.classList.add("setting-pulse");
  setTimeout(() => node.classList.remove("setting-pulse"), reduceMotion() ? 1500 : SETTINGS_MOTION.pulse + 50);
}

/** Shows a small check beside `control` that fades: the setting saved.
 * It sits over the layout, so nothing shifts. */
export function savedCheck(control, container) {
  if (!control?.isConnected || !container) return;
  const box = control.getBoundingClientRect(), frame = container.getBoundingClientRect();
  if (!box.width) return;
  container.querySelector(`.setting-saved[data-for="${control.limaSavedId ?? ""}"]`)?.remove();
  control.limaSavedId ??= String(Math.random()).slice(2, 8);
  const check = el("span", { class: "setting-saved", "data-for": control.limaSavedId, role: "status", "aria-label": "Saved" }, icon("check"));
  check.style.top = `${box.top - frame.top + container.scrollTop + box.height / 2 - 7}px`;
  check.style.left = `${box.left - frame.left + container.scrollLeft - 20}px`;
  container.append(check);
  setTimeout(() => check.remove(), SETTINGS_MOTION.check + 100);
}

/** Watches `container` (the Settings content) for changed controls and
 * shows the saved check once the change has stuck: the control still holds
 * what you chose and no error appeared in its group. */
export function watchSaves(container) {
  container.addEventListener("change", event => {
    const control = event.target;
    if (!control?.matches?.("input[type=checkbox], input[type=radio], select, input[type=range], input[type=number]")) return;
    if (control.closest(".mcp-activity-chips, [data-no-saved-check]")) return;
    const chosen = control.type === "checkbox" || control.type === "radio" ? control.checked : control.value;
    const group = control.closest(".card, details, .settings-pane");
    const errors = group ? group.querySelectorAll(".error").length : 0;
    setTimeout(() => {
      const now = control.type === "checkbox" || control.type === "radio" ? control.checked : control.value;
      if (now !== chosen || (group && group.querySelectorAll(".error").length > errors)) return;
      savedCheck(control, container);
    }, 350);
  });
}
