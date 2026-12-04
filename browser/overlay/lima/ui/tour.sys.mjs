/* The Welcome Tour: coach marks on the real controls instead of pages.
 * Pure (no DOM), so `browser/tests` checks the plan in Node; LimaTour.sys.mjs
 * finds the controls and draws the callouts.
 *
 * Each step points at one control. `anchors` are tried in order; a step
 * whose controls are all hidden (no temporary tabs yet, the sidebar
 * collapsed) is skipped, except the last, which sits in the middle of the
 * window when it has nothing to point at. */

export const TOUR_WORDS = ["tutorial", "tour", "onboarding", "welcome", "help"];

export const TOUR_STEPS = [
  { id: "search", anchors: ["search"], title: "Lima Search",
    lines: ["Search, go anywhere, run any command.", "⌘T, ⌘K, ⌘L or ⌘Space opens it. Try typing one thing."], tryIt: "Try It" },
  { id: "sidebar", anchors: ["essentials", "pinned", "tabs"], title: "The sidebar",
    lines: ["Essentials: the sites you use every day, always one click away.", "Pinned tabs stay put, even after Clear All.",
      "Folders keep pinned tabs together; drag a tab onto one to file it."] },
  { id: "cleanup", anchors: ["tabs-header"], title: "The broom and Clear All",
    lines: ["The broom closes duplicates and groups related tabs.", "Clear All closes temporary tabs; the one you're on and calls stay.",
      "Every change has Undo."] },
  { id: "notebook", anchors: ["notes"], title: "Save to Notebook",
    lines: ["⌥⌘S saves the page, or what you selected, to your Notebook.", "⌥⌘N writes a Quick Note."] },
  { id: "done", anchors: ["search"], title: "You're set", lines: ["Find this tour again by searching tutorial."], center: true },
];

/** The steps to show and what each points at, given which controls are
 * visible: [{ ...step, anchor }] where `anchor` is null for a centred card. */
export function planTour(visible, steps = TOUR_STEPS) {
  const shown = name => !!visible?.[name];
  const plan = [];
  for (const step of steps) {
    const anchor = step.anchors.find(shown) ?? null;
    if (!anchor && !step.center) continue;
    plan.push({ ...step, anchor });
  }
  return plan;
}

/** Where a callout goes beside a control `rect` in a window `size`: to its
 * right when there's room (the sidebar is on the left), otherwise below or
 * above, always inside the window with a 12 px margin. `card` is the
 * callout's own size. */
export function calloutPosition(rect, card, size, gap = 14, margin = 12) {
  const clampX = x => Math.max(margin, Math.min(size.width - card.width - margin, x));
  const clampY = y => Math.max(margin, Math.min(size.height - card.height - margin, y));
  if (!rect) return { x: clampX((size.width - card.width) / 2), y: clampY(size.height * 0.28), side: "center" };
  if (rect.right + gap + card.width + margin <= size.width) {
    return { x: rect.right + gap, y: clampY(rect.top + rect.height / 2 - card.height / 2), side: "right" };
  }
  if (rect.bottom + gap + card.height + margin <= size.height) return { x: clampX(rect.left), y: rect.bottom + gap, side: "below" };
  return { x: clampX(rect.left), y: clampY(rect.top - gap - card.height), side: "above" };
}
