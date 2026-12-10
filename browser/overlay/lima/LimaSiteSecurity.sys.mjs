/* The site panel's security lines' ⌘K commands and their start-up. The
 * lines themselves are LimaSitePanel's:
 *
 * - certificate memory (LimaCertMemory): an unexpected certificate change,
 *   with Details and It's Expected;
 * - Check Connection (LimaConnectionCheck): plain sentences about DNS, the
 *   certificate, HTTP version, proxy or VPN, blockers and container, with a
 *   DNS fix that has Undo;
 * - Reset Fingerprint Noise for this site (LimaFingerprint).
 *
 * start() runs once (certificate memory, the extension check). */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaCertMemory: "resource://lima/LimaCertMemory.sys.mjs",
  LimaExtensionCheck: "resource://lima/LimaExtensionCheck.sys.mjs",
  LimaFingerprint: "resource://lima/LimaFingerprint.sys.mjs",
  LimaSitePanel: "resource://lima/LimaSitePanel.sys.mjs",
});

function hostOf(browser) {
  try { return /^https?$/.test(browser.currentURI.scheme) ? browser.currentURI.host : ""; } catch { return ""; }
}

/** Shows the check's sentences in the site panel. */
export function paintCheck(win, result) {
  return lazy.LimaSitePanel.paintCheck(win, result);
}

/** Opens the site panel on the current tab and runs the check in it. */
function openAndCheck(win) {
  return lazy.LimaSitePanel.openAndCheck(win);
}

export const LimaSiteSecurity = {
  start() {
    lazy.LimaCertMemory.start();
    lazy.LimaExtensionCheck.start();
  },

  // The panel's lines are LimaSitePanel's now.
  install() {},

  openAndCheck,

  commands() {
    const browserOf = ctx => ctx?.win?.gBrowser?.selectedBrowser ?? null;
    return [
      { id: "check-connection", title: "Check Connection", icon: "globe", group: "Window", order: 8.7, contexts: ["page"],
        description: "DNS, the certificate, HTTP version, VPN or proxy, blockers and container for this site, in plain words",
        aliases: ["connection", "dns", "doh", "vpn", "proxy", "certificate", "why won't this load", "network check"],
        available: ctx => !!hostOf(browserOf(ctx) ?? {}),
        run: async ctx => {
          const result = await openAndCheck(ctx.win);
          return result ? undefined : { notice: "Check Connection works on web pages." };
        } },
      ...lazy.LimaFingerprint.commands(),
    ];
  },
};
