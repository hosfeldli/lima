/* What changed, in a few lines, at the top of What's New for a release
 * that moves things around (6.1 first). What's New itself opens once after
 * the update (LimaUpdates), so this never repeats, and it isn't the
 * walkthrough: nothing to click through. Pure, so `browser/tests` checks it. */

const GUIDES = {
  "6.1": {
    title: "What changed in Lima 6.1",
    added: [
      ["Today", "The first time you open Lima each day: weather, your meetings, mail and the notes you're working on."],
      ["Stronger Automations", "Schedules, sites and coming back to your Mac start them; a preview says what they'll do, and Retry picks up where one stopped."],
      ["Send To", "Right-click a page, a selection or a tab to send it to a note, Reminders, Calendar or a QR code."],
      ["Site permissions in one place", "Settings → Privacy & Security lists every site's camera, notifications and other permissions, with Remove."],
      ["Lock and censor", "An optional PIN when Lima opens, and ⌃⌘H turns every character on screen into nonsense."],
    ],
    moved: [
      ["One Lima Search", "⌘T, ⌘K, ⌘L and ⌘Space open the same panel: pages, commands and settings in one list. ⌘L opens what you choose in this tab."],
      ["Clipboard history is ⌥⌘V", "⇧⌘V now pastes plain text on every page."],
      ["Append to Note…", "Now under Send To ▸ in the page's right-click menu."],
      ["Connections", "Apps that connect to Lima are one list in Settings → Integrations; the separate MCP connections section is gone, and older connections keep working there."],
    ],
  },
};

/** The guide for `version` ("6.1.0", "6.1.3-dev+zen…"), or null. */
export function upgradeGuide(version) {
  const match = String(version ?? "").match(/^(\d+)\.(\d+)/);
  return match ? GUIDES[`${match[1]}.${match[2]}`] ?? null : null;
}
