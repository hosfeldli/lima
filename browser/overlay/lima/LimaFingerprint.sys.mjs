/* Fingerprint noise. Firefox's fingerprinting protection is on in every
 * window (lima.cfg: privacy.fingerprintingProtection), with Firefox's own
 * choice of targets, so canvas readouts get noise only where its
 * protection adds it and common sites keep working. Gecko derives the noise
 * from a random key per site and per container (its origin attributes), so
 * a site reads the same canvas on every reload in one container and a
 * different one in another. Reset Fingerprint Noise (⌘K) draws new keys
 * for every site; the site panel resets one site, in every container. */

const rfp = () => Cc["@mozilla.org/rfp-service;1"].getService(Ci.nsIRFPService);

/** The site (eTLD+1) a key belongs to, for `uri`. */
export function siteOf(uri) {
  try { return Services.eTLD.getSchemelessSite(uri); } catch { try { return uri.host; } catch { return ""; } }
}

export const LimaFingerprint = {
  /** Whether noise is on for regular windows. */
  enabled() { return Services.prefs.getBoolPref("privacy.fingerprintingProtection", false); },

  /** New noise for every site and container. */
  resetAll() {
    rfp().cleanAllRandomKeys();
    return true;
  },

  /** New noise for one site, in every container. */
  resetSite(host) {
    if (!host) return false;
    rfp().cleanRandomKeyBySite(host, {});
    return true;
  },

  /** The site panel's and ⌘K's reset for the page in `browser`, with a toast and a reload. */
  resetFor(win, browser) {
    const site = siteOf(browser.currentURI);
    if (!site || !/^https?$/.test(browser.currentURI.scheme)) return null;
    this.resetSite(site);
    browser.reload();
    const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
    showToast(win, { title: `New fingerprint noise for ${site}`, detail: "It looks like a different device to this site now." });
    return site;
  },

  commands() {
    return [
      { id: "fingerprint-reset", title: "Reset Fingerprint Noise", icon: "redo", group: "Window", order: 8.8,
        description: "Give every site new fingerprint noise, so they can't link your next visit to your last",
        aliases: ["fingerprint", "fingerprinting", "canvas noise", "new identity", "randomize"],
        available: () => this.enabled(),
        run: ctx => {
          this.resetAll();
          ctx?.win?.gBrowser?.selectedBrowser?.reload();
          return { notice: "Every site gets new fingerprint noise. Pages pick it up when they load again." };
        } },
    ];
  },
};
