/* The signal light in the sidebar (ui/signal.sys.mjs has the strengths and
 * the timing; theme.css the look). This module finds the element of a tab,
 * folder or group row that draws it:
 *
 *   LimaSignal.flash(group)            // a new group, a rule match
 *   LimaSignal.glow(tab, { until })    // waiting for you
 *   LimaSignal.check(tab)              // saved, learned
 */
import { signal, signalOf, SIGNAL_MS } from "resource://lima/ui/signal.sys.mjs";

/** The part of a sidebar row that lights: a tab's background, or a folder's
 * or group's label. Anything else lights itself. */
export function rowOf(node) {
  if (!node) return null;
  if (node.localName === "tab" || node.classList?.contains("tabbrowser-tab")) {
    return node.querySelector(":scope > .tab-stack > .tab-background") ?? node;
  }
  if (node.localName === "zen-folder" || node.localName === "tab-group") {
    return node.querySelector(":scope > .tab-group-label-container") ?? node;
  }
  return node;
}

export const LimaSignal = {
  MS: SIGNAL_MS,
  rowOf,
  flash: (node, options) => signal(rowOf(node), "flash", options),
  glow: (node, options) => signal(rowOf(node), "glow", options),
  check: (node, options) => signal(rowOf(node), "check", options),
  /** The strength lighting `node`'s row now, or null. */
  of: node => signalOf(rowOf(node)),
};
