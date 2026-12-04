/* Download rules (Settings → Integrations → Automations → Downloads): when
 * a download from a regular window finishes, the first rule that fits moves
 * the file into the folder you picked for it, and a notice at the foot of
 * the sidebar says so, with Undo (back where it was) and Show. Off until
 * you add a rule; private windows' downloads are never moved, nor downloads
 * from before Lima opened. ui/download-rules.sys.mjs has the rules. */

import { cleanRules, freeName, matchRule, ruleSummary } from "resource://lima/ui/download-rules.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
});

const PREF = "lima.downloads.rules";
const startedAt = Date.now();
const handled = new WeakSet();
let started = false;

function rules() {
  try { return cleanRules(JSON.parse(Services.prefs.getStringPref(PREF, "[]"))); } catch { return []; }
}

function save(next) {
  const clean = cleanRules(next);
  if (clean.length) Services.prefs.setStringPref(PREF, JSON.stringify(clean));
  else Services.prefs.clearUserPref(PREF);
  return clean;
}

function frontWindow() {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  return win && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) ? win : null;
}

/** Moves `download`'s file to `folder` under a free name; returns the new path. */
async function moveInto(download, folder) {
  const from = download.target.path;
  const name = PathUtils.filename(from);
  await IOUtils.makeDirectory(folder, { ignoreExisting: true, createAncestors: true });
  const takenNames = new Set((await IOUtils.getChildren(folder).catch(() => [])).map(path => PathUtils.filename(path)));
  const to = PathUtils.join(folder, freeName(name, takenNames));
  await IOUtils.move(from, to, { noOverwrite: true });
  return { from, to };
}

async function retarget(download, path) {
  download.target.path = path;
  try { await download.refresh(); } catch {}
}

async function apply(download) {
  if (handled.has(download) || !download.succeeded || !download.target?.path) return;
  handled.add(download);
  if (new Date(download.startTime).getTime() < startedAt) return;
  const rule = matchRule(rules(), { name: PathUtils.filename(download.target.path), url: download.source?.url, referrer: download.source?.referrerInfo?.originalReferrer?.spec ?? "" });
  if (!rule) return;
  const win = frontWindow();
  try {
    const { from, to } = await moveInto(download, rule.folder);
    await retarget(download, to);
    win && lazy.showSidebarNotice(win, { title: `Moved ${PathUtils.filename(to)}`, detail: ruleSummary(rule), actions: [
      ["Undo", async () => {
        try { await IOUtils.move(to, from, { noOverwrite: true }); await retarget(download, from); }
        catch (error) { lazy.showSidebarNotice(win, { title: "Couldn't move it back", detail: String(error?.message ?? error), tone: "bad" }); }
      }],
      ["Show", () => download.showContainingDirectory().catch(() => {})],
    ] });
  } catch (error) {
    win && lazy.showSidebarNotice(win, { title: "Download rule didn't move a file", detail: `${ruleSummary(rule)}: ${error?.message ?? error}`, tone: "bad" });
  }
}

export const LimaDownloadRules = {
  /** Watches regular downloads once a rule exists (checked on each finish). */
  async start() {
    if (started) return;
    started = true;
    const list = await lazy.Downloads.getList(lazy.Downloads.PUBLIC);
    await list.addView({
      onDownloadAdded(download) { if (download.succeeded) handled.add(download); },
      onDownloadChanged(download) {
        if (!download.succeeded || handled.has(download)) return;
        if (rules().length) apply(download).catch(Cu.reportError);
        else {
          handled.add(download);
          ChromeUtils.importESModule("resource://lima/LimaTips.sys.mjs").LimaTips.downloaded();
        }
      },
    });
  },

  rules,

  /** From Settings: list, add, remove or pick a folder. */
  async handle(win, payload) {
    const data = payload && typeof payload === "object" ? payload : {};
    switch (data.action) {
      case "list": return rules();
      case "add": {
        const rule = { id: Services.uuid.generateUUID().toString().slice(1, 9), kind: data.kind, match: data.match, folder: data.folder };
        const next = save([...rules().filter(item => !(item.kind === rule.kind && item.match === rule.match)), rule]);
        if (!next.some(item => item.id === rule.id)) throw new Error(data.kind === "site" ? "That isn't a site, like github.com." : "Choose a kind of file and a folder.");
        return next;
      }
      case "remove": return save(rules().filter(rule => rule.id !== data.id));
      case "pickFolder": {
        const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        picker.init(win.browsingContext, "Move these downloads to", Ci.nsIFilePicker.modeGetFolder);
        return new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null)));
      }
    }
    throw new Error("Lima doesn't know that download rule action.");
  },

  /** For tests: runs the rules on a finished download now. */
  apply,
};
