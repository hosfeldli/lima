/* Parts of a page: one picker for Pop Out This Part (LimaPagePopout) and
 * Watch This Part (LimaPageWatch), from the page's right-click menu and ⌘K.
 *
 * The picker runs in the page (actors/LimaPagePartChild): hover outlines a
 * part, a click chooses it, ↑ and ↓ widen or narrow it, Esc cancels. Web
 * pages only, never in private windows (a popout or a watch outlives the
 * moment, and private windows keep nothing). */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaPagePopout: "resource://lima/LimaPagePopout.sys.mjs",
  LimaPageWatch: "resource://lima/LimaPageWatch.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
});

export const ACTOR = "LimaPagePart";
const XUL = "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul";
const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;

let registered = false;
let chromeHandle = null;

/** Whether a browser shows a web page a part can come from. */
export function pickable(win, browser) {
  return !!browser && /^https?:/.test(browser.currentURI?.spec ?? "") && !lazy.PrivateBrowsingUtils.isWindowPrivate(win);
}

export function actorOf(browser) {
  try { return browser?.browsingContext?.currentWindowGlobal?.getActor(ACTOR) ?? null; } catch { return null; }
}

export const LimaPageParts = {
  /** Once: the page actor, the popout window's chrome package and ⌘K. */
  register() {
    if (registered) return;
    registered = true;
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaPagePartParent.sys.mjs" },
      child: { esModuleURI: "resource://lima/actors/LimaPagePartChild.sys.mjs" },
      matches: ["http://*/*", "https://*/*"],
      // Tabs and popouts, and watches' hidden pages.
      messageManagerGroups: ["browsers", "lima-watch"],
      safeForUntrustedWebProcess: true,
    });
    // chrome://lima/content/popout.xhtml: the popout's window.
    const aomStartup = Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(Ci.amIAddonManagerStartup);
    // Kept: the registration ends when its handle is collected.
    // The manifest location must be a file or jar: address, not resource:// (Lima lives in omni.ja).
    chromeHandle = aomStartup.registerChrome(Services.io.newURI(Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler).resolveURI(Services.io.newURI("resource://lima/"))), [["content", "lima", "resource://lima/chrome/"]]);
    const page = ctx => pickable(ctx?.win, ctx?.win?.gBrowser?.selectedBrowser);
    lazy.LimaCommands.registerAll([
      { id: "page-popout", title: "Pop Out Part of This Page", description: "Choose a part of the page; it stays live in a small window on top",
        icon: "external", group: "Tools", contexts: ["page"], aliases: ["pop out", "popout", "picture in picture", "float", "keep on top", "detach"],
        available: page, run: async ctx => { ctx.close?.(); await this.popOut(ctx.win); } },
      ...lazy.LimaPageWatch.commands(),
    ]);
    lazy.LimaPageWatch.start();
  },

  /** Every regular window: Pop Out This Part and Watch This Part… at the
   * end of the page menu's Send To ▸, so the page menu keeps at most three
   * of Lima's items. */
  install(win) {
    if (win.limaPageParts || !win.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaPageParts = true;
    this.register();
    const doc = win.document;
    const list = doc.getElementById("lima-page-send-list");
    if (!list) return;
    const make = (id, label, icon, run) => {
      const node = doc.createElementNS(XUL, "menuitem");
      node.id = id;
      node.setAttribute("label", label);
      node.setAttribute("image", MENU_ICON(icon));
      node.classList.add("menuitem-iconic", "lima-menuitem");
      node.addEventListener("command", () => run().catch(error => lazy.showSidebarNotice(win, { title: label, detail: String(error?.message ?? error), tone: "bad" })));
      return node;
    };
    const divider = doc.createElementNS(XUL, "menuseparator");
    divider.id = "lima-page-parts-sep";
    const items = [
      make("lima-page-popout", "Pop Out This Part", "external", () => this.popOut(win, win.gContextMenu?.browser)),
      make("lima-page-watch", "Watch This Part…", "bell", () => lazy.LimaPageWatch.watchFromPage(win, win.gContextMenu?.browser)),
    ];
    list.append(divider, ...items);
    // After LimaSendTo has filled the list (its listener was added first).
    list.addEventListener("popupshowing", event => {
      if (event.target !== list) return;
      const browser = win.gContextMenu?.browser;
      const show = pickable(win, browser) && !win.gContextMenu?.onEditable;
      list.append(divider, ...items);
      divider.hidden = !show || list.childElementCount === 3;
      for (const node of items) node.hidden = !show;
    });
  },

  /** The picker in `browser`'s page; resolves with the part or null. */
  async pick(browser, options = {}) {
    const actor = actorOf(browser);
    if (!actor) throw new Error("Parts can be chosen on web pages only.");
    browser.focus();
    return actor.sendQuery("pick:start", options).catch(() => null);
  },

  cancelPick(browser) {
    try { actorOf(browser)?.sendAsyncMessage("pick:cancel"); } catch {}
  },

  async popOut(win, browser = win.gBrowser.selectedBrowser) {
    if (!pickable(win, browser)) throw new Error("Pop out works on web pages, outside private windows.");
    const part = await this.pick(browser, { hint: "Choose the part to pop out" });
    if (!part) return null;
    return lazy.LimaPagePopout.open(win, browser, part);
  },
};
