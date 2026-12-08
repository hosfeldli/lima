/* Firefox's and Zen's settings, from Lima's Settings page (LimaParent's
 * `browserSetting` and `browserSettingAction`). Only the preferences listed
 * in ui/browser-settings.sys.mjs can be read or changed, each with the values
 * its control allows; locked preferences stay as they are. */
import { BROWSER_ACTIONS, BROWSER_SETTINGS, browserSettingById, readBrowserSetting, writeBrowserSetting } from "resource://lima/ui/browser-settings.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  ShellService: "moz-src:///browser/components/shell/ShellService.sys.mjs",
  UIState: "resource://services-sync/UIState.sys.mjs",
  ZoomUI: "resource:///modules/ZoomUI.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
});

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.2, 1.33, 1.5, 1.7, 2, 2.4, 3];

/** A localized default (intl.accept_languages) reads through the string bundle it names. */
function localizedDefault(setting) {
  try { return Services.prefs.getComplexValue(setting.pref, Ci.nsIPrefLocalizedString).data; } catch { return ""; }
}

function state(setting) {
  let value = readBrowserSetting(Services.prefs, setting);
  if (setting.localized && !Services.prefs.prefHasUserValue(setting.pref)) value = localizedDefault(setting);
  if (setting.localized && /^(und|chrome:)/.test(String(value))) value = "";
  return { id: setting.id, value, locked: Services.prefs.prefIsLocked(setting.pref) };
}

function pickFolder(win, title) {
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  picker.init(win.browsingContext, title, Ci.nsIFilePicker.modeGetFolder);
  return new Promise(resolve => picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file : null)));
}

async function engines(isPrivate) {
  const [all, current] = await Promise.all([lazy.SearchService.getVisibleEngines(),
    isPrivate ? lazy.SearchService.getDefaultPrivate() : lazy.SearchService.getDefault()]);
  return { choices: all.map(engine => [engine.id, engine.name]), value: current?.id ?? null };
}

const ACTIONS = {
  async defaultBrowser(win, change) {
    let shell = null;
    try { shell = lazy.ShellService; } catch {}
    if (change === "set") shell?.setDefaultBrowser?.(false);
    let isDefault = false;
    try { isDefault = !!shell?.isDefaultBrowser(false, false); } catch {}
    return { value: isDefault, label: isDefault ? "Lima is your default browser." : "Another browser opens your links." };
  },
  async downloadFolder(win, change) {
    if (change === "pick") {
      const folder = await pickFolder(win, "Choose where downloads go");
      if (folder) {
        Services.prefs.setStringPref("browser.download.dir", folder.path);
        Services.prefs.setIntPref("browser.download.folderList", 2);
        Services.prefs.setBoolPref("browser.download.useDownloadDir", true);
      }
    }
    const path = await lazy.Downloads.getPreferredDownloadsDirectory();
    return { value: path, label: String(path).replace(/^\/Users\/[^/]+/, "~") };
  },
  async defaultZoom(win, change, value) {
    if (change === "set") {
      const zoom = ZOOMS.find(item => item === Number(value));
      if (!zoom) throw new Error("Choose a zoom from the list.");
      const prefs = Cc["@mozilla.org/content-pref/service;1"].getService(Ci.nsIContentPrefService2);
      await new Promise((resolve, reject) => prefs.setGlobal("browser.content.full-zoom", zoom, Cu.createLoadContext(),
        { handleCompletion: resolve, handleError: reject }));
    }
    const current = await lazy.ZoomUI.getGlobalValue();
    return { value: ZOOMS.reduce((best, zoom) => Math.abs(zoom - current) < Math.abs(best - current) ? zoom : best, 1),
      choices: ZOOMS.map(zoom => [zoom, `${Math.round(zoom * 100)}%`]) };
  },
  async searchEngine(win, change, value, isPrivate = false) {
    if (change === "set") {
      const engine = (await lazy.SearchService.getVisibleEngines()).find(item => item.id === value);
      if (!engine) throw new Error("That search engine isn't installed.");
      if (isPrivate) await lazy.SearchService.setDefaultPrivate(engine, lazy.SearchService.CHANGE_REASON.USER);
      else await lazy.SearchService.setDefault(engine, lazy.SearchService.CHANGE_REASON.USER);
    }
    return engines(isPrivate);
  },
  privateSearchEngine(win, change, value) { return ACTIONS.searchEngine(win, change, value, true); },
  async savedLogins(win, change) {
    if (change === "open") lazy.LimaTabs.openOrFocus(win, "about:logins");
    return { label: "Lima's own password manager. Apple Passwords is above." };
  },
  async certificates(win, change) {
    if (change === "open") win.openDialog("chrome://pippki/content/certManager.xhtml", "mozilla:certmanager", "chrome,resizable,centerscreen");
    return {};
  },
  async securityDevices(win, change) {
    if (change === "open") win.openDialog("chrome://pippki/content/device_manager.xhtml", "mozilla:devicemanager", "chrome,resizable,centerscreen");
    return {};
  },
  async syncAccount(win, change) {
    if (change === "signIn") await win.gSync?.openFxAEmailFirstPage("lima-settings");
    if (change === "manage") await win.gSync?.openFxAManagePage("lima-settings");
    let ui = null;
    try { ui = lazy.UIState.get(); } catch {}
    const signedIn = ui?.status === "signed_in";
    return { value: signedIn, label: signedIn ? `Signed in as ${ui.email}.` : "Not signed in. Lima's Notebook sync (above) doesn't need an account." };
  },
};

export const LimaBrowserSettings = {
  /** { id, value? } → one setting's state; { section } → that group's. */
  handle(payload) {
    if (typeof payload?.id === "string") {
      const setting = browserSettingById(payload.id);
      if (!setting) throw new Error("Lima doesn't have that setting.");
      if ("value" in payload) writeBrowserSetting(Services.prefs, setting, payload.value);
      return state(setting);
    }
    const section = String(payload?.section ?? "");
    return BROWSER_SETTINGS.filter(setting => setting.section === section).map(state);
  },

  /** A picker or button: { id, change?, value? }. */
  async action(win, payload) {
    const action = BROWSER_ACTIONS.find(item => item.id === payload?.id);
    if (!action || !ACTIONS[action.action]) throw new Error("Lima doesn't have that setting.");
    const change = typeof payload.change === "string" ? payload.change : null;
    return ACTIONS[action.action](win, change, payload.value);
  },
};
