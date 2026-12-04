/* One signal light: the muted lime that means "Lima just did something".
 * Every Lima action that lights something uses one of three strengths, so
 * the accent always reads the same way, in the sidebar and on Lima's pages.
 *
 *   flash  Two soft pulses behind a row over 900 ms, then gone: a new group
 *          from Cleanup or Group Tabs, a tab filed by a folder rule.
 *   glow   A steady lime outline and tint that stays until you get to it
 *          (or `ms` passes): a snoozed tab back, something waiting for you.
 *   check  A small lime check at the end of the row that fades: saved,
 *          learned, done.
 *
 * Under Reduce Motion nothing pulses: a flash holds a still tint for 1.5 s
 * and fades, a glow is still, and a check appears and fades without moving.
 *
 *   signal(node, "flash");
 *   const stop = signal(node, "glow", { until: () => tab.selected });
 *
 * The look is CSS in theme.css, keyed on the `lima-signal` attribute, so
 * chrome (sidebar rows) and about:lima pages share it. `node` is the element
 * that draws the light; in the sidebar, LimaSignal.rowOf(tab or folder) finds
 * it. No timers run once a signal has ended. */

/** How long each strength shows, in ms (Reduce Motion in brackets). */
export const SIGNAL_MS = Object.freeze({ flash: 900, check: 1400, glow: 120_000 });
export const SIGNAL_REDUCED_MS = Object.freeze({ flash: 1800, check: 1400, glow: 120_000 });
export const SIGNAL_STRENGTHS = Object.freeze(["flash", "glow", "check"]);

/** How long `strength` shows; Reduce Motion holds a flash still for 1.5 s, then a 300 ms fade. */
export function signalDuration(strength, { reduced = false, ms = null } = {}) {
  if (!SIGNAL_STRENGTHS.includes(strength)) throw new Error(`Unknown signal strength: ${strength}`);
  if (strength === "glow" && Number.isFinite(ms) && ms > 0) return ms;
  return (reduced ? SIGNAL_REDUCED_MS : SIGNAL_MS)[strength];
}

const live = new WeakMap();

/** Lights `node` with one of the three strengths. Returns a function that
 * ends it early. A new signal on the same node replaces the last one and
 * restarts its animation. `until` (a glow) is checked on focus and pointer
 * changes in the node's window, and ends the glow once it returns true. */
export function signal(node, strength = "flash", { ms = null, until = null } = {}) {
  const win = node?.ownerDocument?.defaultView;
  if (!win || !node.isConnected) return () => {};
  live.get(node)?.();
  const reduced = !!win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const duration = signalDuration(strength, { reduced, ms });
  node.removeAttribute("lima-signal");
  // Restart the animation even when the same strength lights twice.
  void node.getBoundingClientRect?.();
  node.setAttribute("lima-signal", strength);
  let timer = null;
  const events = ["TabSelect", "focus", "pointerdown"];
  const check = () => { try { if (until?.()) end(); } catch { end(); } };
  const end = () => {
    if (live.get(node) !== end) return;
    live.delete(node);
    win.clearTimeout(timer);
    if (until) for (const type of events) win.removeEventListener(type, check, true);
    if (node.getAttribute("lima-signal") === strength) node.removeAttribute("lima-signal");
  };
  live.set(node, end);
  timer = win.setTimeout(end, duration);
  if (until) for (const type of events) win.addEventListener(type, check, true);
  return end;
}

/** Whether `node` is lit right now (for tests and for not lighting twice). */
export function signalOf(node) {
  return node?.getAttribute?.("lima-signal") || null;
}
