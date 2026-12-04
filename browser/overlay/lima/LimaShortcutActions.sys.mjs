/* What Apple Shortcuts can ask Lima's window to do (App Intents in the
 * native helper → runtime `shortcuts.run` → browser.request kind
 * "shortcut"). Each action reuses the ⌘K command or module that already
 * does it, so a Shortcut behaves exactly like the command. You ran the
 * Shortcut, so Lima may come forward for the actions that open something
 * (LimaFocusGuard.permit); Cleanup, Clear All and Save Page work without
 * bringing Lima forward. */

import { noteURL } from "resource://lima/LimaNotesBookmarks.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAutomations: "resource://lima/LimaAutomations.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaFocusGuard: "resource://lima/LimaFocusGuard.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
});

const isWeb = text => { try { return /^https?:$/.test(new URL(text).protocol); } catch { return false; } };

/** Runs a ⌘K command the way the palette does, and says what it reported. */
async function command(win, id, values = {}) {
  const spec = lazy.LimaCommands.get(id);
  if (!spec) throw new Error(`Lima has no “${id}” command.`);
  const ctx = { win, context: {}, isPrivate: false, close() {}, openSearch() {} };
  const result = await spec.run(ctx, values);
  return result?.notice ?? result?.text ?? `${spec.title}: done`;
}

const folderNamed = (win, name) => {
  const wanted = String(name ?? "").trim().toLowerCase();
  const folders = [...lazy.LimaZen.activeSpace(win)?.querySelectorAll("zen-folder") ?? []];
  return folders.find(folder => String(folder.label ?? "").toLowerCase() === wanted)
    ?? folders.find(folder => String(folder.label ?? "").toLowerCase().includes(wanted));
};

export const shortcutActions = {
  /** Opens an address in a new tab of your main window. */
  openURL(win, { url }) {
    if (!isWeb(url)) throw new Error("Give Lima a web address starting with http:// or https://.");
    lazy.LimaFocusGuard.permit();
    lazy.LimaTabs.openOrFocus(win, url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
    win.focus();
    return "Opened " + new URL(url).host;
  },
  /** Opens a folder in the sidebar and shows its first tab. */
  openFolder(win, { name }) {
    const folder = folderNamed(win, name);
    if (!folder) throw new Error(`No folder is called “${String(name ?? "").slice(0, 60)}”.`);
    lazy.LimaFocusGuard.permit();
    if (folder.collapsed) folder.collapsed = false;
    const first = folder.querySelector("tab:not([zen-empty-tab])");
    if (first) win.gBrowser.selectedTab = first;
    win.focus();
    return `Opened ${folder.label}`;
  },
  /** Opens a note (a Spotlight result you chose, via Lima's helper). */
  openNote(win, { id }) {
    const noteId = String(id ?? "");
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(noteId)) throw new Error("That isn't a Lima note.");
    lazy.LimaFocusGuard.permit();
    lazy.LimaTabs.openOrFocus(win, noteURL(noteId));
    win.focus();
    return "Opened the note";
  },
  folders(win) {
    return [...lazy.LimaZen.activeSpace(win)?.querySelectorAll("zen-folder") ?? []].map(folder => String(folder.label ?? "")).filter(Boolean);
  },
  savePage: win => command(win, "save-page"),
  cleanup: win => command(win, "cleanup"),
  clearAll: win => command(win, "clear-all"),
  async runAutomation(win, { name }) {
    const wanted = String(name ?? "").trim().toLowerCase();
    const list = lazy.LimaAutomations.list() ?? [];
    const automation = list.find(item => item.title?.toLowerCase() === wanted) ?? list.find(item => item.title?.toLowerCase().includes(wanted));
    if (!automation) throw new Error(`No automation is called “${String(name ?? "").slice(0, 60)}”.`);
    const outcome = await lazy.LimaAutomations.run(win, automation, { trigger: "command" });
    if (!outcome.ok) throw new Error(lazy.LimaAutomations.failureText(outcome));
    return `“${automation.title}” finished`;
  },
};

/** One Shortcut action in `win`; resolves with a short sentence (or a list). */
export async function runShortcutAction(win, { action, ...values }) {
  if (!Object.hasOwn(shortcutActions, action)) throw new Error("Lima doesn't know this Shortcut action. Update Lima.");
  return shortcutActions[action](win, values);
}
