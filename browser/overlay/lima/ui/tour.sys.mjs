/* The Welcome Tour: a few minutes of trying Lima, on the real interface.
 * Pure (no DOM), so `browser/tests` checks the plan in Node; LimaTour.sys.mjs
 * finds the controls, draws the callouts, runs each "Try It" and notices
 * when you do the thing yourself.
 *
 * Each card is one thing Lima does, in two short lines, grouped in
 * chapters: browsing, staying organized, remembering, out of your way, and
 * your own tools. A card with `tryIt` has a button that opens or does it for
 * real (nothing is changed without Undo); a card with `detect` ticks itself
 * off when you do it (open Lima Search, pin a tab, save a note…) and moves
 * on. `anchors` are tried in order; a card whose controls are hidden sits
 * in the middle of the window instead (`center`), or is skipped. */

export const TOUR_WORDS = ["tutorial", "tour", "onboarding", "welcome", "help"];

export const CHAPTERS = { around: "Getting around", organize: "Staying organized", remember: "Remembering", way: "Browsing your way", privacy: "Privacy", tools: "Your own tools" };

export const TOUR_STEPS = [
  { id: "search", chapter: "around", anchors: ["search"], title: "Lima Search",
    lines: ["Go anywhere, find any tab, note or page you've seen, and run any command.", "⌘K, ⌘T or ⌘L. Try typing a site, or “clear”."],
    tryIt: "Try It", action: "openSearch", detect: "search" },
  { id: "sidebar", chapter: "organize", anchors: ["essentials", "pinned", "tabs"], center: true, title: "Tabs that stay put",
    lines: ["Essentials sit at the top; pinned tabs and folders keep what you come back to.", "Right-click a tab and choose Pin, or drag it onto a folder."],
    detect: "pinOrFolder" },
  { id: "cleanup", chapter: "organize", anchors: ["tabs-header"], center: true, title: "The broom and Clear All",
    lines: ["The broom closes duplicates and groups related tabs; Clear All closes temporary ones.", "The tab you're on and calls stay, and ⌘Z undoes it."],
    detect: "cleanup" },
  { id: "notebook", chapter: "remember", anchors: ["notes"], center: true, title: "Your Notebook",
    lines: ["⌥⌘S saves this page, or what you selected. ⌥⌘N writes a Quick Note.", "A note can be a page of text or a free canvas."],
    tryIt: "Write a Note", action: "newNote", detect: "note" },
  { id: "rewind", chapter: "remember", anchors: ["history"], center: true, title: "Browsing Rewind",
    lines: ["A timeline of the pages you visited, kept on this Mac only.", "Scrub back to find the page you lost; private windows are never kept."],
    tryIt: "Open Rewind", action: "openRewind" },
  { id: "glance", chapter: "way", anchors: [], center: true, title: "Glance and split view",
    lines: ["⌥-click a link to peek at it without leaving your page; ⌘O keeps it as a tab.", "Drag a tab onto the page to see two side by side."],
    detect: "glance" },
  { id: "mini", chapter: "way", anchors: [], center: true, title: "Mini Lima",
    lines: ["Links from Slack, Mail and other apps can open in a small window: Esc closes it, ⌘O moves it here.", "Turn it on in Settings → Browsing."],
    tryIt: "Open Mini Lima", action: "openMini", detect: "mini" },
  { id: "music", chapter: "way", anchors: ["music"], center: true, title: "Music and sound",
    lines: ["The player at the foot of the sidebar runs Spotify, Music or any tab, and picks where the sound goes.", "Its notes dance to the beat you hear."] },
  { id: "privacy", chapter: "privacy", anchors: [], center: true, title: "Censor Mode and App Lock",
    lines: ["⌃⌘H blurs everything until your PIN or Touch ID: for sharing your screen or stepping away.", "App Lock keeps all of Lima behind your PIN."],
    detect: "censor" },
  { id: "automate", chapter: "tools", anchors: [], center: true, title: "Automations and Teach Lima",
    lines: ["Show Lima something once and it does it for you: from ⌘K, a shortcut or a schedule.", "Search “Teach Lima” to start."],
    tryIt: "Open Automations", action: "openAutomations", detect: "teach" },
  { id: "connect", chapter: "tools", anchors: [], center: true, title: "Your AI apps",
    lines: ["Lima has no AI of its own. Connect Claude, ChatGPT or another app, and it can read the tabs and notes you allow.", "Settings → Integrations."],
    tryIt: "Open Integrations", action: "openIntegrations" },
  { id: "site", chapter: "tools", anchors: ["site"], center: true, title: "When a site won't load",
    lines: ["Lima offers Try Again with Fewer Protections, and Report Issue says what happened.", "uBlock Origin's button beside the address turns ad blocking off for one site."] },
  { id: "done", anchors: [], title: "You're set", lines: ["Find this tour again by searching tutorial."], center: true },
];

/** The last card's first line: how much you tried. */
export function tourSummary(done, plan) {
  const total = (plan ?? []).filter(step => step.detect || step.tryIt).length;
  const count = Math.min(done?.size ?? 0, total);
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
