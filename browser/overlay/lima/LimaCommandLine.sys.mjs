/* Command-line addresses that name where they go:
 *
 *   lima --new-tab A [B…]      tabs in your main window
 *   lima --new-window A B…     one window holding all of them
 *
 * Firefox passes each address on alone, as a link from another app, so they
 * scattered into separate small windows. Plain addresses (and links from
 * other apps) are left to Mini Lima. Only web addresses are taken here;
 * anything else, and private windows, keep Firefox's own handling. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaFocusGuard: "resource://lima/LimaFocusGuard.sys.mjs",
  mainWindow: "resource://lima/LimaTabs.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const CID = Components.ID("{c1f5b0de-6b0c-4a53-9b7e-2f1d6f7f0a4e}");
const CONTRACT = "@lima/command-line;1";
const READY_MS = 30_000;
const log = message => dump(`[lima] command line: ${message}\n`);
let queue = Promise.resolve();

const isWeb = text => {
  try { return /^https?:$/.test(new URL(text).protocol); } catch { return false; }
};

/** Removes `flag` and its addresses; null when there's nothing to take. */
function take(cmdLine, flag, minimum) {
  const at = cmdLine.findFlag(flag, false);
  if (at < 0) return null;
  const urls = [];
  for (let i = at + 1; i < cmdLine.length && !cmdLine.getArgument(i).startsWith("-"); i++) urls.push(cmdLine.getArgument(i));
  if (urls.length < minimum || !urls.every(isWeb)) return null;
  cmdLine.removeArguments(at, at + urls.length);
  return urls;
}

async function ready(find) {
  for (let waited = 0; waited < READY_MS; waited += 100) {
    const win = find();
    if (win && !win.closed && win.gBrowserInit?.delayedStartupFinished) {
      await win.gZenStartup?.promiseInitialized;
      return win;
    }
    await new Promise(resolve => lazy.setTimeout(resolve, 100));
  }
  throw new Error("no Lima window was ready");
}

async function open(urls, newWindow) {
  let find = () => lazy.mainWindow();
  if (newWindow || !find()) {
    // At launch the first window is already on its way.
    const opened = newWindow ? lazy.BrowserWindowTracker.openWindow({ private: false }) : null;
    if (opened) find = () => opened;
  }
  const win = await ready(find);
  const triggeringPrincipal = Services.scriptSecurityManager.createNullPrincipal({});
  const tabs = urls.map(url => win.gBrowser.addTab(url, { triggeringPrincipal, inBackground: true }));
  // Zen may put each new tab on top; keep the order they were given in.
  for (let i = 1; i < tabs.length; i++) win.gBrowser.moveTabAfter(tabs[i], tabs[i - 1]);
  win.gBrowser.selectedTab = tabs[0];
  win.focus();
}

const handler = {
  QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler"]),
  helpInfo: "",
  handle(cmdLine) {
    // A link or command sent to Lima from another app is you asking for
    // Lima, so its window may come forward (LimaFocusGuard).
    if (cmdLine.state !== Ci.nsICommandLine.STATE_INITIAL_LAUNCH) lazy.LimaFocusGuard.permit();
    if (["private", "private-window"].some(flag => cmdLine.findFlag(flag, false) >= 0)) return;
    const launching = cmdLine.state === Ci.nsICommandLine.STATE_INITIAL_LAUNCH;
    for (const [flag, minimum, newWindow] of [["new-tab", 1, false], ["new-window", 2, true]]) {
      for (let urls; (urls = take(cmdLine, flag, minimum));) {
        const wanted = urls;
        queue = queue.then(() => open(wanted, newWindow && !launching)).catch(error => log(`couldn't open ${wanted.length} addresses: ${error}`));
        // At launch, Firefox still has to open the first window.
        if (!launching && !cmdLine.length) cmdLine.preventDefault = true;
      }
    }
  },
};

export const LimaCommandLine = {
  register() {
    const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
    if (registrar.isCIDRegistered(CID)) return;
    registrar.registerFactory(CID, "Lima command line", CONTRACT, { createInstance: iid => handler.QueryInterface(iid) });
    // Handlers run in name order; Firefox's own start at "m-browser".
    Services.catMan.addCategoryEntry("command-line-handler", "a-lima", CONTRACT, false, true);
  },
};
