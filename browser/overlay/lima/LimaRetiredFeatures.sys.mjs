/* One-time notices for features Lima 6 removed (docs/architecture/lima-6-brief.md).
 *
 *  - Activity recording: if Lima 5 left activity history or weekly reports,
 *    one bar offers a Markdown export. After the export, or when you choose
 *    Delete or close the bar, the stored activity is deleted. Lima records
 *    nothing new, so the bar never returns once the history is gone.
 *  - Built-in AI agents: someone who used them sees one sheet that points to
 *    connecting their AI app over MCP. It is shown once. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const AGENTS_SHOWN = "lima.retired.agentsNoticeShown";

function log(message) {
  dump(`[lima] retired features: ${message}\n`);
}

function pickFolder(win, title) {
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  picker.init(win.browsingContext, title, Ci.nsIFilePicker.modeGetFolder);
  return new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file : null)));
}

/** A folder that doesn't exist yet inside `parent`. */
function newFolder(parent, name) {
  let target = parent.clone();
  target.append(name);
  for (let n = 2; target.exists(); n++) {
    target = parent.clone();
    target.append(`${name} ${n}`);
  }
  return target;
}

async function deleteActivity() {
  try { await lazy.LimaBridge.request("legacy.deleteActivity"); } catch (error) { log(`delete failed: ${error.message ?? error}`); }
}

function activityNotice(win, activity) {
  const box = win.gNotificationBox;
  if (!box || box.getNotificationWithValue("lima-retired-activity")) return;
  const entries = activity.events + activity.reports;
  let handled = false;
  const label = `Lima no longer records your activity. It will delete the activity history and weekly reports it saved (${entries} ${entries === 1 ? "item" : "items"}). Export them as Markdown first?`;
  const buttons = [
    {
      label: "Export…",
      accessKey: "E",
      callback: () => {
        (async () => {
          const folder = await pickFolder(win, "Choose where to save your activity history");
          if (!folder) return;
          const target = newFolder(folder, `Lima Activity ${new Date().toISOString().slice(0, 10)}`);
          await lazy.LimaBridge.request("legacy.exportActivity", { path: target.path, reveal: true });
          handled = true;
          await deleteActivity();
          box.getNotificationWithValue("lima-retired-activity")?.close();
        })().catch(error => {
          log(`export failed: ${error.message ?? error}`);
          win.alert?.(`Lima couldn't export your activity history: ${error.message ?? error}. Nothing was deleted.`);
        });
        return true; // keep the bar open until the export finishes
      },
    },
    {
      label: "Delete",
      accessKey: "D",
      callback: () => { handled = true; deleteActivity(); },
    },
  ];
  const shown = box.appendNotification("lima-retired-activity", {
    label,
    priority: box.PRIORITY_INFO_MEDIUM,
    // Closing the bar is your answer too. A bar that goes away because the
    // window closed is shown again next time.
    eventCallback: event => {
      if (event === "dismissed" && !handled) { handled = true; deleteActivity(); }
    },
  }, buttons);
  Promise.resolve(shown).catch(error => log(`notice failed: ${error}`));
}

async function agentsSheet(win) {
  Services.prefs.setBoolPref(AGENTS_SHOWN, true);
  const prompt = Services.prompt;
  const flags = prompt.BUTTON_POS_0 * prompt.BUTTON_TITLE_IS_STRING + prompt.BUTTON_POS_1 * prompt.BUTTON_TITLE_IS_STRING + prompt.BUTTON_POS_1_DEFAULT;
  const result = await prompt.asyncConfirmEx(win.browsingContext, prompt.MODAL_TYPE_WINDOW,
    "AI now connects to Lima",
    "Lima no longer runs AI agents itself. To use Claude or another AI app with your tabs and notes, connect it to Lima in Settings → Integrations.\n\nYour earlier AI conversations are kept. You can save them as Markdown in Settings → Data & Backup.",
    flags, "Open Integrations", "Not Now", null, null, false);
  if (result.getProperty("buttonNumClicked") === 0) {
    lazy.LimaTabs.openOrFocus(win, "about:lima?view=integrations&section=connections");
  }
}

export const LimaRetiredFeatures = {
  /** Called once, when the first regular window has its runtime. */
  async start(win) {
    if (!win || win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    let status;
    try { status = await lazy.LimaBridge.request("legacy.status"); }
    catch (error) { log(`status unavailable: ${error.message ?? error}`); return; }
    const activity = status?.activity ?? { events: 0, reports: 0 };
    if (activity.events + activity.reports > 0) activityNotice(win, activity);
    const usedAgents = (status?.conversations ?? 0) + (status?.workspaces ?? 0) > 0;
    if (usedAgents && !Services.prefs.getBoolPref(AGENTS_SHOWN, false) && !Services.env.get("MOZ_HEADLESS")) {
      agentsSheet(win).catch(error => log(`agents notice failed: ${error}`));
    }
  },
};
