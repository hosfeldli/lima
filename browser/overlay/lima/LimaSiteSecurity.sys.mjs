/* Security lines in the site panel (Zen's padlock panel) and their ⌘K
 * commands, kept apart from LimaSiteInfo:
 *
 * - certificate memory (LimaCertMemory): an unexpected certificate change,
 *   with Details and It's Expected;
 * - Check Connection (LimaConnectionCheck): plain sentences about DNS, the
 *   certificate, HTTP version, proxy or VPN, blockers and container, with a
 *   DNS fix that has Undo;
 * - Reset Fingerprint Noise for this site (LimaFingerprint).
 *
 * start() runs once (certificate memory, the extension check); install()
 * per window. */

import { describe } from "resource://lima/ui/cert-memory.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaCertMemory: "resource://lima/LimaCertMemory.sys.mjs",
  LimaConnectionCheck: "resource://lima/LimaConnectionCheck.sys.mjs",
  LimaExtensionCheck: "resource://lima/LimaExtensionCheck.sys.mjs",
  LimaFingerprint: "resource://lima/LimaFingerprint.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const PANEL = "zen-unified-site-data-panel";
const HTML = "http://www.w3.org/1999/xhtml";

function hostOf(browser) {
  try { return /^https?$/.test(browser.currentURI.scheme) ? browser.currentURI.host : ""; } catch { return ""; }
}

function button(doc, id, label, run) {
  const node = doc.createXULElement("toolbarbutton");
  node.id = id;
  node.className = "lima-site-overview-link";
  node.setAttribute("label", label);
  node.addEventListener("command", run);
  return node;
}

/** The section, created once, placed before `before`. */
function sectionNode(doc, before) {
  let node = doc.getElementById("lima-site-security");
  if (!node) {
    node = doc.createXULElement("vbox");
    node.id = "lima-site-security";
    node.className = "zen-site-data-section lima-site-security";
    const cert = doc.createElementNS(HTML, "div");
    cert.id = "lima-site-cert";
    cert.className = "lima-site-security-card";
    cert.hidden = true;
    const check = doc.createElementNS(HTML, "div");
    check.id = "lima-site-connection";
    check.className = "lima-site-security-card";
    check.setAttribute("aria-live", "polite");
    check.hidden = true;
    const links = doc.createXULElement("hbox");
    links.className = "lima-site-security-links";
    links.setAttribute("align", "center");
    node.append(cert, check, links);
  }
  if (node.nextSibling !== before) before.before(node);
  return node;
}

function paintCert(win, node, browser) {
  const doc = win.document;
  const box = node.querySelector("#lima-site-cert");
  const host = hostOf(browser);
  const entry = host ? lazy.LimaCertMemory.pendingFor(host) : null;
  const words = entry ? describe(entry.change, entry.current, host) : null;
  box.hidden = !words;
  if (!words) return;
  box.dataset.tone = words.tone;
  const title = doc.createElementNS(HTML, "strong");
  title.textContent = words.title;
  const detail = doc.createElementNS(HTML, "p");
  detail.textContent = words.detail;
  const row = doc.createXULElement("hbox");
  row.append(
    button(doc, "lima-site-cert-details", "Details…", () => {
      doc.getElementById(PANEL)?.hidePopup?.();
      win.gBrowser.selectedTab = win.gBrowser.addTrustedTab(lazy.LimaCertMemory.detailsURL(entry.current));
    }),
    button(doc, "lima-site-cert-accept", "It's Expected", async () => {
      await lazy.LimaCertMemory.accept(host);
      box.hidden = true;
    }));
  box.replaceChildren(title, detail, row);
}

/** Shows the check's sentences in the panel. */
export function paintCheck(win, result) {
  const doc = win.document;
  const box = doc.getElementById("lima-site-connection");
  if (!box) return;
  box.hidden = false;
  if (!result) { box.textContent = "Check Connection works on web pages."; return; }
  const title = doc.createElementNS(HTML, "strong");
  title.textContent = "Connection";
  const list = doc.createElementNS(HTML, "ul");
  for (const line of result.lines) {
    const item = doc.createElementNS(HTML, "li");
    item.dataset.id = line.id;
    item.dataset.tone = line.tone;
    item.textContent = line.text;
    if (line.fix) {
      const fix = doc.createElementNS(HTML, "button");
      fix.className = "lima-site-connection-fix";
      fix.textContent = line.fixLabel;
      fix.addEventListener("click", () => lazy.LimaConnectionCheck.applyFix(win, result.host, line.fix).then(() => fix.remove()));
      item.append(" ", fix);
    }
    list.append(item);
  }
  box.replaceChildren(title, list);
}

async function runCheck(win) {
  const doc = win.document;
  const box = doc.getElementById("lima-site-connection");
  if (box) { box.hidden = false; box.textContent = "Checking the connection…"; }
  const result = await lazy.LimaConnectionCheck.check(win.gBrowser.selectedBrowser);
  paintCheck(win, result);
  return result;
}

function paint(win) {
  const doc = win.document;
  const panel = doc.getElementById(PANEL);
  const footer = panel?.querySelector("#zen-site-data-footer");
  if (!footer) return;
  const before = doc.getElementById("lima-site-overview")?.parentNode === footer.parentNode ? doc.getElementById("lima-site-overview") : footer;
  const node = sectionNode(doc, before);
  const browser = win.gBrowser.selectedBrowser;
  const host = hostOf(browser);
  node.hidden = !host;
  if (!host) return;
  paintCert(win, node, browser);
  const check = node.querySelector("#lima-site-connection");
  if (check.dataset.host !== host) { check.hidden = true; check.replaceChildren(); }
  check.dataset.host = host;
  const links = node.querySelector(".lima-site-security-links");
  if (!links.childElementCount) {
    links.append(
      button(doc, "lima-site-check-connection", "Check Connection", () => runCheck(win).catch(error => Cu.reportError(error))),
      button(doc, "lima-site-fingerprint-reset", "Reset Fingerprint Noise", () => {
        doc.getElementById(PANEL)?.hidePopup?.();
        lazy.LimaFingerprint.resetFor(win, win.gBrowser.selectedBrowser);
      }));
  }
  links.querySelector("#lima-site-fingerprint-reset").hidden = !lazy.LimaFingerprint.enabled() && !lazy.PrivateBrowsingUtils.isWindowPrivate(win);
}

/** Opens the site panel on the current tab and runs the check in it. */
async function openAndCheck(win) {
  const panel = win.document.getElementById(PANEL);
  if (panel && panel.state !== "open") {
    const shown = new Promise(resolve => panel.addEventListener("popupshown", resolve, { once: true }));
    try {
      if (win.gZenSiteDataPanel?.showPanel) win.gZenSiteDataPanel.showPanel();
      else panel.openPopup(win.document.getElementById("identity-box") ?? win.document.documentElement, "bottomleft topleft");
    } catch {}
    await Promise.race([shown, new Promise(resolve => win.setTimeout(resolve, 1500))]);
  }
  return runCheck(win);
}

export const LimaSiteSecurity = {
  start() {
    lazy.LimaCertMemory.start();
    lazy.LimaExtensionCheck.start();
  },

  install(win) {
    if (win.limaSiteSecurity) return;
    win.limaSiteSecurity = true;
    win.addEventListener("popupshowing", event => {
      if (event.target.id === PANEL) { try { paint(win); } catch (error) { Cu.reportError(error); } }
    });
  },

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
