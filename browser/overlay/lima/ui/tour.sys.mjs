/* The Welcome Tour: a minute or two of trying Lima, on the real interface.
 * Pure (no DOM), so `browser/tests` checks the plan in Node; LimaTour.sys.mjs
 * finds the controls, draws the callouts, runs each "Try It" and notices
 * when you do the thing yourself.
 *
 * Five cards for what everyone meets on day one (Lima Search, keeping a
 * tab, the broom and Clear All, the Notebook, Browsing Rewind), each one
 * thing in two short lines, then "More to try": the rest, each a button
 * that opens Lima Search with its name typed, so nobody meets a power
 * feature they didn't ask for. A card with `tryIt` has a button that opens
 * or does it for real (nothing is changed without Undo); a card with
 * `detect` ticks itself off when you do it (open Lima Search, pin a tab,
 * save a note…) and moves on. `anchors` are tried in order; a card whose
 * controls are hidden sits in the middle of the window instead (`center`),
 * or is skipped. */

export const TOUR_WORDS = ["tutorial", "tour", "onboarding", "welcome", "help"];

export const CHAPTERS = { around: "Getting around", organize: "Staying organized", remember: "Remembering", more: "More to try" };

/** "More to try": each opens Lima Search with `query` typed. */
export const MORE_TO_TRY = [
  { label: "Glance and split view", query: "split view" },
  { label: "Mini Lima", query: "mini lima" },
  { label: "Containers", query: "new container" },
  { label: "Sync between Macs", query: "sync" },
  { label: "Lock Lima", query: "lock lima" },
  { label: "Automations", query: "automations" },
];

export const TOUR_STEPS = [
  { id: "search", chapter: "around", anchors: ["search"], title: "Lima Search",
    lines: ["Go anywhere, find any tab, note or page you've seen, and run any command.", "⌘K, ⌘T or ⌘L. Try typing a site, or “clear”."],
    tryIt: "Try It", action: "openSearch", detect: "search" },
  { id: "sidebar", chapter: "organize", anchors: ["essentials", "pinned", "tabs"], center: true, title: "Keep a tab, or let it go",
    lines: ["The Shelf, pinned tabs and folders keep what you come back to; other tabs are temporary.", "Right-click a tab and choose Pin Tab, or drag it onto a folder."],
    detect: "pinOrFolder" },
  { id: "cleanup", chapter: "organize", anchors: ["tabs-header"], center: true, title: "The broom and Clear All",
    lines: ["The broom closes duplicates and groups related tabs; Clear All closes temporary ones.", "The tab you're on and calls stay, and Undo brings everything back."],
    detect: "cleanup" },
  { id: "notebook", chapter: "remember", anchors: ["notes"], center: true, title: "Save to Notebook",
    lines: ["⌥⌘S saves this page, or what you selected, as a note. ⌥⌘N writes a Quick Note.", "Your notes stay on this Mac, and Lima Search finds them."],
    tryIt: "Write a Note", action: "newNote", detect: "note" },
  { id: "rewind", chapter: "remember", anchors: [], center: true, title: "Browsing Rewind",
    lines: ["A timeline of the pages you visited, closed or cleared, kept on this Mac only.", "Find the page you lost and bring it back; private windows are never kept."],
    tryIt: "Open Rewind", action: "openRewind" },
  { id: "more", chapter: "more", anchors: [], center: true, title: "More to try",
    lines: ["When you want them, each of these opens in Lima Search:"], more: MORE_TO_TRY },
  { id: "done", anchors: [], title: "You're set", lines: ["Find this tour again by searching tutorial."], center: true },
];

/** The last card's first line: how much you tried. */
export function tourSummary(done, plan) {
  const counted = (plan ?? []).filter(step => step.detect || step.tryIt);
  const total = counted.length;
  const count = counted.filter(step => done?.has(step.id)).length;
  if (!total) return "That's the tour.";
  if (!count) return "That's the tour. Everything in it is in Lima Search too.";
  return count >= total ? `You tried all ${total}. Nicely done.` : `You tried ${count} of ${total}. The rest are in Lima Search when you want them.`;
}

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
