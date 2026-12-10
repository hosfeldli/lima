/* Lima's site panel: what opens from the lime site button at the end of the
 * address field, in place of Zen's site data panel (D5).
 *
 * The button stays Zen's element (#zen-site-data-icon-button), so popup
 * notifications, page actions and extensions keep anchoring to it, but it
 * wears a lime and opens this panel instead of Zen's: Zen's handler and its
 * keyboard path both go through gUnifiedExtensions.togglePanel, which is
 * wrapped here, and anything else that opens Zen's panel is turned into a
 * call to this one. The button marks a page that isn't secure (amber, red
 * for a bad certificate) and a camera, microphone, screen or location in
 * use, and says all of it to VoiceOver.
 *
 * The panel, top to bottom:
 *   the site (favicon, host), its connection in plain words, the container
 *   chip; certificate memory's note (H2) when the certificate changed;
 *   Share, Capture, Bookmark, Notebook and Inspect;
 *   Permissions: what the site was allowed or blocked, each with a switch;
 *   Privacy: tracking protection, uBlock Origin's count (its own switch, in
 *   its own popup), search-page cleanup, fewer protections (site health),
 *   Forget when closed, Remember what you read;
 *   the container line (LimaContainerRules), Zen's Boosts;
 *   Translate, Pop Out Part, Watch Part, Restyle;
 *   Clear Site Data (Undo puts its cookies back), Reset Site Settings,
 *   Reset Fingerprint Noise, All Site Settings…;
 *   Check Connection (H3) and Report a Problem….
 *
 * It's rebuilt each time it opens, never while closed, so it costs nothing
 * the rest of the time. It doesn't open while Lima is locked or in Censor
 * Mode. */

import {
  adsWords, buttonState, connectionWords, displayHost, inUseKinds, permissionWords, sortPermissions,
} from "resource://lima/ui/site-panel.sys.mjs";
import { describe } from "resource://lima/ui/cert-memory.sys.mjs";
import { cleanupSummary } from "resource://lima-ui/site-info.sys.mjs";
import { siteOf as forgetSiteOf } from "resource://lima/LimaForgetOnClose.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAdBlock: "resource://lima/LimaAdBlock.sys.mjs",
  LimaCertMemory: "resource://lima/LimaCertMemory.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaConnectionCheck: "resource://lima/LimaConnectionCheck.sys.mjs",
  LimaContainerRules: "resource://lima/LimaContainerRules.sys.mjs",
  LimaFingerprint: "resource://lima/LimaFingerprint.sys.mjs",
  LimaForgetOnClose: "resource://lima/LimaForgetOnClose.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  LimaPageInspector: "resource://lima/LimaPageInspector.sys.mjs",
  LimaPageParts: "resource://lima/LimaPageParts.sys.mjs",
  LimaPageWatch: "resource://lima/LimaPageWatch.sys.mjs",
  LimaRecall: "resource://lima/LimaRecall.sys.mjs",
  LimaSiteHealth: "resource://lima/LimaSiteHealth.sys.mjs",
  cleanupState: "resource://lima/LimaSiteInfo.sys.mjs",
  setCleanup: "resource://lima/LimaSiteInfo.sys.mjs",
  LimaSiteSettings: "resource://lima/LimaSiteSettings.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaTranslate: "resource://lima/LimaTranslate.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SitePermissions: "resource:///modules/SitePermissions.sys.mjs",
  changeLabel: "resource://lima/ui/site-health.sys.mjs",
  gZenBoostsManager: "resource:///modules/zen/boosts/ZenBoostsManager.sys.mjs",
  recallFeatures: "resource://lima/LimaRecall.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  webrtcUI: "resource:///modules/webrtcUI.sys.mjs",
});

export const PANEL = "lima-site-panel";
export const ANCHOR = "zen-site-data-icon-button";
const ZEN_PANEL = "zen-unified-site-data-panel";
const HTML = "http://www.w3.org/1999/xhtml";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const PERMISSION_ICON = { camera: "camera", microphone: "mic", screen: "screen", geo: "location", "desktop-notification": "bell",
  popup: "external", "autoplay-media": "play", "persistent-storage": "box", midi: "keyboard", xr: "eye" };
const log = message => Services.console.logStringMessage(`[lima] site panel: ${message}`);
const report = where => error => log(`${where}: ${error}`);

const isPrivate = win => lazy.PrivateBrowsingUtils.isWindowPrivate(win);
const locked = win => {
  const root = win.document.documentElement;
  return root.hasAttribute("lima-censor") || root.hasAttribute("lima-locked");
};

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}

const glyph = (doc, name, extra = "") => {
  const node = el(doc, "span", { class: `lima-sp-glyph ${extra}`.trim(), "aria-hidden": "true" });
  node.style.maskImage = `url("${ICON(name)}")`;
  return node;
};

function uriOf(browser) {
  try { return browser.currentURI; } catch { return null; }
}

function hostOf(browser) {
  const uri = uriOf(browser);
  try { return /^https?$/.test(uri?.scheme) ? uri.host : ""; } catch { return ""; }
}

const isWeb = browser => /^https?$/.test(uriOf(browser)?.scheme ?? "");

/** The registrable site ("example.co.uk") of the page in `browser`. */
function siteOf(browser) {
  const uri = uriOf(browser);
  if (!uri || !isWeb(browser)) return "";
  try { return Services.eTLD.getSchemelessSite(uri) || uri.host; } catch { return uri.host; }
}

// MARK: The connection

/** The page's transport security info (its certificate), as Firefox's identity panel reads it. */
function securityOf(win, browser) {
  try {
    if (browser === win?.gBrowser?.selectedBrowser) {
      const info = win.gIdentityHandler?._secInfo ?? browser.securityUI?.secInfo;
      if (info) return info;
    }
    return browser.securityUI?.secInfo ?? browser.securityInfo ?? null;
  } catch { return null; }
}

/** The selected tab's connection, as connectionWords() reads it. */
function pageFacts(win) {
  const browser = win.gBrowser.selectedBrowser;
  const uri = uriOf(browser);
  const scheme = uri?.scheme ?? "";
  const spec = uri?.spec ?? "";
  const identity = win.gIdentityHandler ?? {};
  const host = hostOf(browser);
  let issuer = "";
  try {
    const cert = securityOf(win, browser)?.serverCert;
    issuer = cert?.issuerOrganization || cert?.issuerCommonName || "";
  } catch {}
  let certChange = null;
  if (host) {
    try {
      const entry = lazy.LimaCertMemory.pendingFor(host);
      const words = entry ? describe(entry.change, entry.current, host) : null;
      if (words) certChange = { tone: words.tone, title: words.title, words, entry };
    } catch (error) { log(`cert memory: ${error}`); }
  }
  let trustworthy = false;
  try { trustworthy = scheme === "http" && !!identity._isPotentiallyTrustworthy; } catch {}
  if (scheme === "http" && !trustworthy) {
    try { trustworthy = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(uri.host) || uri.host.endsWith(".localhost"); } catch {}
  }
  return {
    scheme, host, spec, issuer, certChange, trustworthy,
    secure: !!identity._isSecureConnection,
    overridden: !!identity._isCertUserOverridden,
    certError: !!(identity._isCertErrorPage || identity._isAboutHttpsOnlyErrorPage),
    mixedActive: !!identity._isMixedActiveContentLoaded,
    mixedPassive: !!identity._isMixedPassiveContentLoaded,
    isLima: /^about:lima\b/.test(spec),
  };
}

// MARK: The button

/** What the selected tab is using now (Gecko keeps it on the browser). */
function sharingOf(win) {
  const browser = win.gBrowser.selectedBrowser;
  const state = browser?._sharingState ?? win.gBrowser.selectedTab?._sharingState ?? {};
  // A paused camera or microphone isn't in use.
  return state.webRTC?.paused ? { ...state, webRTC: {} } : state;
}

/** The lime button's mark, label and pressed state, for the selected tab. */
function paintButton(win) {
  const anchor = win.document.getElementById(ANCHOR);
  if (!anchor) return;
  const facts = pageFacts(win);
  const connection = connectionWords(facts);
  const used = inUseKinds(sharingOf(win));
  const state = buttonState({ host: displayHost(facts.host), connection, inUse: used });
  anchor.setAttribute("lima-site-button", "true");
  anchor.setAttribute("aria-haspopup", "dialog");
  anchor.setAttribute("aria-label", state.label);
  anchor.setAttribute("tooltiptext", state.label);
  if (state.mark) anchor.setAttribute("lima-site-mark", state.mark);
  else anchor.removeAttribute("lima-site-mark");
  if (used.length) anchor.setAttribute("lima-site-in-use", used.join(" "));
  else anchor.removeAttribute("lima-site-in-use");
  anchor.setAttribute("aria-expanded", String(win.document.getElementById(PANEL)?.state === "open"));
}

// MARK: The panel's frame

function ensurePanel(win) {
  const doc = win.document;
  let panel = doc.getElementById(PANEL);
  if (panel) return panel;
  panel = doc.createXULElement("panel");
  panel.id = PANEL;
  panel.className = "lima-site-panel";
  panel.setAttribute("type", "arrow");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "lima-site-host");
  panel.setAttribute("aria-describedby", "lima-site-connection-state");
  panel.setAttribute("noautofocus", "true");
  panel.setAttribute("consumeoutsideclicks", "true");
  const body = el(doc, "div", { id: "lima-site-body", class: "lima-sp" });
  panel.append(body);
  (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(panel);
  panel.addEventListener("popupshowing", event => {
    if (event.target !== panel) return;
    const anchor = doc.getElementById(ANCHOR);
    anchor?.setAttribute("open", "true");
    anchor?.setAttribute("aria-expanded", "true");
  });
  panel.addEventListener("popupshown", event => {
    if (event.target !== panel) return;
    focusStart(win, panel);
    panel.dispatchEvent(new win.CustomEvent("LimaSitePanelShown"));
  });
  panel.addEventListener("popuphidden", event => {
    if (event.target !== panel) return;
    const anchor = doc.getElementById(ANCHOR);
    anchor?.removeAttribute("open");
    anchor?.setAttribute("aria-expanded", "false");
    panel.limaHiddenAt = Date.now();
    if (panel.limaKeyboard && (!doc.activeElement || doc.activeElement === doc.documentElement || panel.contains(doc.activeElement))) {
      try { anchor?.focus(); } catch {}
    }
    panel.limaKeyboard = false;
    win.clearTimeout(panel.limaRefresh);
  });
  panel.addEventListener("keydown", event => onKey(win, panel, event));
  return panel;
}

/** Focus where it helps: the asked-for permission, else the first action. */
function focusStart(win, panel) {
  const wanted = panel.limaFocus;
  panel.limaFocus = null;
  let target = null;
  if (wanted) {
    const row = panel.querySelector(`.lima-site-permission[data-permission="${win.CSS.escape(wanted)}"]`);
    if (row) {
      row.scrollIntoView({ block: "nearest" });
      row.setAttribute("lima-focus", "true");
      win.setTimeout(() => row.removeAttribute("lima-focus"), 1600);
      target = row.querySelector("moz-toggle");
    }
  }
  target ??= focusables(panel)[0];
  try { target?.focus(); } catch {}
}

function focusables(panel) {
  return [...panel.querySelectorAll("button, moz-toggle, select, a[href]")]
    .filter(node => !node.disabled && !node.closest("[hidden]") && node.getClientRects().length);
}

/** ↑/↓ move through the panel, ←/→ along the actions, Esc closes. */
function onKey(win, panel, event) {
  if (event.defaultPrevented) return;
  if (event.key === "Escape") {
    event.preventDefault();
    panel.limaKeyboard = true;
    panel.hidePopup();
    return;
  }
  const active = panel.ownerDocument.activeElement;
  if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key) || active?.localName === "select") return;
  const across = event.key === "ArrowLeft" || event.key === "ArrowRight";
  const row = active?.closest?.(".lima-sp-actions, .lima-sp-pills, .lima-sp-footer");
  if (across && !row) return;
  const list = across ? focusables(row) : focusables(panel);
  if (!list.length) return;
  const at = list.findIndex(node => node === active || node.contains(active) || node.shadowRoot?.contains(active));
  const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
  const next = list[(at < 0 ? 0 : at + (forward ? 1 : -1) + list.length) % list.length];
  event.preventDefault();
  next.focus();
}

// MARK: Sections

function section(doc, id, title, ...children) {
  const heading = title ? el(doc, "h3", { class: "lima-sp-heading", id: `${id}-title`, text: title }) : null;
  return el(doc, "section", { id, class: "lima-sp-section", "aria-labelledby": heading ? `${id}-title` : null }, heading, ...children);
}

/** A row: glyph, name and a line under it, and a control at the end. */
function row(doc, { id = null, icon = null, label, detail = "", control = null, tone = null, extra = {} }) {
  return el(doc, "div", { id, class: "lima-sp-row", "data-tone": tone, ...extra },
    icon ? glyph(doc, icon, "lima-sp-row-glyph") : el(doc, "span", { class: "lima-sp-row-glyph lima-sp-row-glyph-none", "aria-hidden": "true" }),
    el(doc, "div", { class: "lima-sp-row-text" },
      el(doc, "span", { class: "lima-sp-row-label", text: label }),
      detail ? el(doc, "span", { class: "lima-sp-row-detail", text: detail }) : el(doc, "span", { class: "lima-sp-row-detail", hidden: true })),
    control);
}

function toggle(doc, { label, pressed, onToggle }) {
  const node = doc.createElementNS(HTML, "moz-toggle");
  node.className = "lima-sp-toggle";
  node.setAttribute("aria-label", label);
  node.pressed = !!pressed;
  if (pressed) node.setAttribute("pressed", "");
  node.addEventListener("toggle", () => onToggle(node.pressed));
  return node;
}

const pill = (doc, id, label, run, extra = {}) =>
  el(doc, "button", { type: "button", id, class: "lima-sp-pill", onclick: event => run(event), ...extra }, label);

function closePanel(win) {
  win.document.getElementById(PANEL)?.hidePopup?.();
}

/** Runs `work` after the panel closes; reports a failure in a toast. */
function thenClose(win, title, work) {
  return async event => {
    closePanel(win);
    try { await work(event); } catch (error) {
      lazy.showToast(win, { title, detail: String(error?.message ?? error), tone: "bad" });
    }
  };
}

function header(win, facts, connection) {
  const doc = win.document;
  const tab = win.gBrowser.selectedTab;
  const icon = (() => { try { return win.gBrowser.getIcon(tab) || ""; } catch { return ""; } })();
  const favicon = el(doc, "span", { class: "lima-sp-favicon", "aria-hidden": "true" });
  if (icon) {
    favicon.append(el(doc, "img", { src: icon, alt: "", draggable: "false", onerror: event => event.target.remove() }));
  }
  if (!favicon.childElementCount) favicon.append(glyph(doc, connection.kind === "lima" ? "lima" : "globe"));
  const name = connection.kind === "lima" ? "Lima" : displayHost(facts.host) || tab.label || "This page";
  const state = el(doc, "p", { id: "lima-site-connection-state", class: "lima-sp-connection", "data-tone": connection.tone, "data-kind": connection.kind },
    el(doc, "span", { class: "lima-sp-connection-dot", "aria-hidden": "true" }),
    el(doc, "strong", { text: connection.title }),
    connection.detail ? el(doc, "span", { class: "lima-sp-connection-detail", text: connection.detail }) : null);
  // The certificate itself, for a secure page (Firefox's viewer).
  const chain = certChain(win.gBrowser.selectedBrowser);
  const details = facts.scheme === "https" && chain.length && !facts.certChange
    ? el(doc, "button", { type: "button", id: "lima-site-certificate", class: "lima-sp-link", title: "Show the certificate",
      onclick: () => {
        closePanel(win);
        win.gBrowser.selectedTab = win.gBrowser.addTrustedTab(`about:certificate?${chain.map(der => `cert=${encodeURIComponent(der)}`).join("&")}`);
      } }, "Certificate")
    : null;
  let chip = null;
  try {
    const about = lazy.LimaContainerRules.describeTab(tab);
    if (about) {
      chip = el(doc, "span", { id: "lima-site-chip", class: "lima-container-chip", "lima-container-color": about.color ?? null, title: `${about.name}: its own cookies and sign-ins` },
        el(doc, "span", { class: "lima-container-chip-dot" }), el(doc, "span", { text: about.text }));
    }
  } catch {}
  return el(doc, "header", { class: "lima-sp-head" }, favicon,
    el(doc, "div", { class: "lima-sp-title" }, el(doc, "h2", { id: "lima-site-host", text: name }), el(doc, "div", { class: "lima-sp-connection-line" }, state, details)),
    chip);
}

function certChain(browser) {
  try {
    const chain = securityOf(browser.ownerGlobal, browser)?.succeededCertChain ?? [];
    const list = [...chain].map(cert => cert.getBase64DERString());
    if (list.length) return list;
    const server = securityOf(browser.ownerGlobal, browser)?.serverCert;
    return server ? [server.getBase64DERString()] : [];
  } catch { return []; }
}

/** Certificate memory's note (H2): what changed, Details… and It's Expected. */
function certCard(win, facts) {
  const doc = win.document;
  const card = el(doc, "div", { id: "lima-site-cert", class: "lima-sp-card", role: "group", "aria-label": "Certificate change", hidden: true });
  const change = facts.certChange;
  if (!change) return card;
  card.hidden = false;
  card.dataset.tone = change.words.tone;
  card.append(
    el(doc, "strong", { text: change.words.title }),
    el(doc, "p", { text: change.words.detail }),
    el(doc, "div", { class: "lima-sp-pills" },
      pill(doc, "lima-site-cert-details", "Details…", () => {
        closePanel(win);
        win.gBrowser.selectedTab = win.gBrowser.addTrustedTab(lazy.LimaCertMemory.detailsURL(change.entry.current));
      }),
      pill(doc, "lima-site-cert-accept", "It's Expected", async () => {
        await lazy.LimaCertMemory.accept(facts.host);
        card.hidden = true;
        paintButton(win);
        const fresh = connectionWords(pageFacts(win));
        const line = doc.getElementById("lima-site-connection-state");
        if (line) {
          line.dataset.tone = fresh.tone;
          line.dataset.kind = fresh.kind;
          line.querySelector("strong").textContent = fresh.title;
          const detail = line.querySelector(".lima-sp-connection-detail");
          if (detail) detail.textContent = fresh.detail;
        }
      })));
  return card;
}

function actions(win) {
  const doc = win.document;
  const browser = win.gBrowser.selectedBrowser;
  const web = isWeb(browser);
  const privately = isPrivate(win);
  const command = id => { try { return lazy.LimaCommands.get(id); } catch { return null; } };
  const ctx = { win, isPrivate: privately, close() {}, openSearch() {}, context: { url: uriOf(browser)?.spec ?? "" } };
  const starred = !!win.BookmarkingUI?.star?.hasAttribute("starred");
  const action = (id, icon, label, title, run, { disabled = false, pressed = null, shortcut = null } = {}) =>
    el(doc, "button", { type: "button", id, class: "lima-sp-action", title: shortcut ? `${title} (${shortcut})` : title, "aria-label": title,
      "aria-keyshortcuts": shortcut ? shortcut.replace("⌘", "Meta+").replace("⌥", "Alt+").replace("⇧", "Shift+") : null,
      "aria-pressed": pressed === null ? null : String(pressed), disabled, onclick: run },
    glyph(doc, icon), el(doc, "span", { class: "lima-sp-action-label", text: label }));
  const share = action("lima-site-share", "send", "Share", "Share this page", event => {
    const uri = uriOf(win.gBrowser.selectedBrowser);
    // eslint-disable-next-line mozilla/valid-services
    const zen = Services.zen;
    if (zen?.canShare?.()) {
      const rect = event.currentTarget.getBoundingClientRect();
      zen.share(uri, "", "", rect.left, win.innerHeight - rect.bottom, rect.width, rect.height);
    } else {
      win.gZenCommonActions?.copyCurrentURLToClipboard?.();
    }
  }, { disabled: !web });
  const capture = action("lima-site-capture", "screen", "Capture", "Capture the whole page", thenClose(win, "Couldn't capture the page", async () => {
    const found = command("capture-page");
    const result = found ? await found.run(ctx) : null;
    if (result?.notice) lazy.showToast(win, { title: result.notice });
  }), { disabled: !web });
  const bookmark = action("lima-site-bookmark", "bookmark", starred ? "Bookmarked" : "Bookmark", starred ? "Edit this bookmark" : "Bookmark this page",
    event => { closePanel(win); win.BookmarkingUI?.onStarCommand?.(event); }, { disabled: !web, pressed: starred, shortcut: "⌘D" });
  const note = action("lima-site-note", "note", "Notebook", "Save page to Notebook", thenClose(win, "Couldn't save the page", () => lazy.LimaNotebook.capturePage(win)),
    { disabled: !web || privately, shortcut: "⌥⌘S" });
  const inspect = action("lima-site-inspect", "outline", "Inspect", "Inspect page", thenClose(win, "Couldn't inspect the page", () => lazy.LimaPageInspector.open(win)),
    { shortcut: "⌘I" });
  return el(doc, "div", { class: "lima-sp-actions", role: "toolbar", "aria-label": "This page" }, share, capture, bookmark, note, inspect);
}

// MARK: Permissions

/** What the site was allowed or blocked, and what it uses now, like Zen's list. */
function permissionRows(win) {
  const browser = win.gBrowser.selectedBrowser;
  const P = lazy.SitePermissions;
  let permissions = [];
  try { permissions = P.getAllPermissionDetailsForBrowser(browser); } catch {}
  const sharing = sharingOf(win);
  const rows = new Map();
  for (const permission of permissions) {
    const [id, key] = permission.id.split(P.PERM_KEY_DELIMITER);
    if (key || id === "storage-access" || id.startsWith("3rdParty") || permission.state === P.PROMPT) continue;
    const allow = permission.state === P.ALLOW;
    const blocked = permission.state === P.BLOCK || permission.state === P.AUTOPLAY_BLOCKED_ALL;
    if (!allow && !blocked) continue;
    rows.set(id, { id, state: allow ? "allow" : "block", temporary: permission.scope === P.SCOPE_TEMPORARY || permission.scope === P.SCOPE_REQUEST,
      sharing: false, raw: permission });
  }
  for (const kind of inUseKinds(sharing)) {
    const existing = rows.get(kind);
    if (existing) { existing.sharing = existing.state === "allow"; continue; }
    rows.set(kind, { id: kind, state: "allow", temporary: true, sharing: true });
  }
  return sortPermissions([...rows.values()]);
}

function setPermission(win, browser, item, on) {
  const P = lazy.SitePermissions;
  const principal = browser.contentPrincipal;
  if (!on && item.sharing && ["camera", "microphone", "screen"].includes(item.id)) {
    try { lazy.webrtcUI.clearPermissionsAndStopSharing([item.id], browser); } catch (error) { log(`stop sharing: ${error}`); }
  }
  if (item.temporary) {
    try { P.removeFromPrincipal(principal, item.id, browser); } catch {}
  }
  P.setForPrincipal(principal, item.id, on ? P.ALLOW : P.BLOCK, P.SCOPE_PERSISTENT, browser);
}

function permissionsSection(win) {
  const doc = win.document;
  const browser = win.gBrowser.selectedBrowser;
  const items = isWeb(browser) ? permissionRows(win) : [];
  const hint = el(doc, "p", { class: "lima-sp-hint", role: "status", hidden: true },
    el(doc, "span", { text: "Reload the page for the change to apply." }),
    el(doc, "button", { type: "button", class: "lima-sp-link", id: "lima-site-reload", onclick: () => { browser.reload(); hint.hidden = true; } }, "Reload"));
  const list = items.map(item => {
    const words = permissionWords(item);
    const node = row(doc, { icon: PERMISSION_ICON[item.id] ?? "globe", label: words.label, detail: words.detail,
      extra: { class: "lima-sp-row lima-site-permission", "data-permission": item.id, "data-state": item.state, "data-in-use": item.sharing || null } });
    node.append(toggle(doc, { label: `${words.label} on ${displayHost(hostOf(browser))}`, pressed: words.on, onToggle: on => {
      try {
        setPermission(win, browser, item, on);
        item.state = on ? "allow" : "block";
        item.sharing = item.sharing && on;
        item.temporary = false;
        const now = permissionWords(item);
        node.dataset.state = item.state;
        node.toggleAttribute("data-in-use", item.sharing);
        node.querySelector(".lima-sp-row-detail").textContent = now.detail;
        hint.hidden = false;
        paintButton(win);
      } catch (error) {
        lazy.showToast(win, { title: `Couldn't change ${words.label}`, detail: String(error?.message ?? error), tone: "bad" });
      }
    } }));
    return node;
  });
  const node = section(doc, "lima-site-permissions", "Permissions", ...list, hint);
  node.hidden = !list.length;
  return node;
}

// MARK: Privacy

function trackingRow(win) {
  const doc = win.document;
  const handler = win.gProtectionsHandler;
  if (!handler || !isWeb(win.gBrowser.selectedBrowser)) return null;
  let on = true;
  try { on = !handler.hasException; } catch {}
  const detail = state => state ? "On · cookies stay with the site that set them" : "Off for this site";
  const node = row(doc, { id: "lima-site-tracking", icon: "shield", label: "Tracking protection", detail: detail(on) });
  node.append(toggle(doc, { label: "Tracking protection on this site", pressed: on, onToggle: state => {
    try {
      if (state) handler.enableForCurrentPage();
      else handler.disableForCurrentPage();
      node.querySelector(".lima-sp-row-detail").textContent = `${detail(state)} · the page reloads`;
    } catch (error) { log(`tracking: ${error}`); }
  } }));
  return node;
}

/** uBlock Origin's count for the page; its own popup has the site switch. */
function adsRow(win) {
  const doc = win.document;
  let words = null;
  try { words = adsWords(lazy.LimaAdBlock.siteState(win, win.gBrowser.selectedBrowser)); } catch {}
  if (!words) return null;
  const open = el(doc, "button", { type: "button", id: "lima-site-ads-open", class: "lima-sp-link", title: "uBlock Origin's own switch and settings for this site",
    onclick: () => { closePanel(win); win.setTimeout(() => lazy.LimaAdBlock.openPopup(win).catch(report("uBlock Origin")), 0); } }, "uBlock Origin…");
  return row(doc, { id: "lima-site-ads", icon: "block", label: "Ads and trackers", detail: words.detail, control: open, tone: words.off ? "off" : null });
}

/** Search-page cleanup on this page (LimaSiteInfo), when it applies. */
function cleanupRow(win) {
  const doc = win.document;
  const node = row(doc, { id: "lima-site-cleanup", icon: "broom", label: "", detail: "" });
  node.hidden = true;
  const browser = win.gBrowser.selectedBrowser;
  lazy.cleanupState(browser).then(state => {
    if (!state?.applies || win.gBrowser.selectedBrowser !== browser) return;
    const summary = cleanupSummary(state);
    if (!state.off && !summary) return;
    const label = node.querySelector(".lima-sp-row-label");
    const detail = node.querySelector(".lima-sp-row-detail");
    const paint = on => {
      label.textContent = on ? summary ?? "Search-page cleanup is on for this site" : "Search-page cleanup is off for this site";
      detail.textContent = on ? "Turn off to show them on this site." : "AI answers, ads and Shorts show here.";
      detail.hidden = false;
      node.toggleAttribute("off", !on);
    };
    paint(!state.off);
    node.append(toggle(doc, { label: "Search-page cleanup on this site", pressed: !state.off, onToggle: on => {
      lazy.setCleanup(browser, on);
      paint(on);
    } }));
    node.hidden = false;
  }).catch(report("cleanup"));
  return node;
}

/** "Fewer protections on this site" after Try Again with Fewer Protections (site health). */
function siteFixRow(win) {
  const doc = win.document;
  const browser = win.gBrowser.selectedBrowser;
  const host = hostOf(browser);
  const fix = host ? lazy.LimaSiteHealth.fixFor(host) : null;
  if (!fix) return null;
  const changes = fix.changes.filter(id => id !== "connections").map(id => lazy.changeLabel(id));
  const node = row(doc, { id: "lima-site-fix", icon: "redo", label: "Fewer protections on this site",
    detail: changes.length ? `So it loads: ${changes.join(", ")}. Turn on to restore them.` : "Turn on to restore them.", extra: { off: true } });
  node.append(toggle(doc, { label: "Lima's protections on this site", pressed: false, onToggle: on => {
    if (!on) return;
    node.removeAttribute("off");
    node.querySelector(".lima-sp-row-label").textContent = "Protections restored";
    node.querySelector(".lima-sp-row-detail").textContent = "The page reloads with them on.";
    lazy.LimaSiteHealth.restore(fix.host, browser).catch(report("restore"));
  } }));
  return node;
}

function forgetRow(win) {
  const doc = win.document;
  const url = uriOf(win.gBrowser.selectedBrowser)?.spec ?? "";
  const site = isPrivate(win) ? null : forgetSiteOf(url);
  if (!site) return null;
  const detail = on => on ? `When the last ${site} tab closes, its cookies and history are cleared.` : "Clear this site's cookies and history when its last tab closes.";
  const on = lazy.LimaForgetOnClose.forgets(url);
  const node = row(doc, { id: "lima-site-forget-close", icon: "sweep", label: "Forget when closed", detail: detail(on) });
  node.append(toggle(doc, { label: "Forget this site when its last tab closes", pressed: on, onToggle: state => {
    const now = lazy.LimaForgetOnClose.set(url, state).on;
    node.querySelector(".lima-sp-row-detail").textContent = detail(now);
  } }));
  return node;
}

/** Remember what you read, for this site: off excludes it (and forgets it). */
function recallRow(win) {
  const doc = win.document;
  if (isPrivate(win)) return null;
  let features = {};
  try { features = lazy.recallFeatures(); } catch {}
  if (!features.read && !features.images) return null;
  const site = siteOf(win.gBrowser.selectedBrowser);
  if (!site) return null;
  const detail = on => on ? "Kept on this Mac, encrypted, for Lima Search" : `Lima doesn't keep what you read on ${site}`;
  const on = !lazy.LimaRecall.siteExcluded(site);
  const node = row(doc, { id: "lima-site-recall", icon: "history", label: "Remember what you read", detail: detail(on) });
  node.append(toggle(doc, { label: `Remember what you read on ${site}`, pressed: on, onToggle: state => {
    if (state) lazy.LimaRecall.includeSite(site);
    else lazy.LimaRecall.excludeSite(site);
    node.querySelector(".lima-sp-row-detail").textContent = detail(state);
  } }));
  return node;
}

function privacySection(win) {
  const doc = win.document;
  const rows = [trackingRow(win), adsRow(win), cleanupRow(win), siteFixRow(win), forgetRow(win), recallRow(win)].filter(Boolean);
  const node = section(doc, "lima-site-privacy", "Privacy", ...rows);
  node.hidden = !isWeb(win.gBrowser.selectedBrowser);
  return node;
}

// MARK: Boosts (Zen)

function boostsSection(win) {
  const doc = win.document;
  const browser = win.gBrowser.selectedBrowser;
  const node = section(doc, "lima-site-boosts", "Boosts");
  node.hidden = true;
  const host = hostOf(browser);
  if (!host) return node;
  try {
    const manager = lazy.gZenBoostsManager;
    if (!manager.canBoostSite(uriOf(browser))) return node;
    const boosts = (manager.loadBoostsFromStore(host) ?? []).filter(boost => boost.boostEntry?.boostData?.changeWasMade);
    if (!boosts.length) return node;
    const active = manager.getActiveBoostId(host);
    for (const boost of boosts) {
      const data = boost.boostEntry.boostData;
      const item = row(doc, { icon: "highlighter", label: data.boostName || "Boost", detail: boost.id === active ? "On" : "Off", extra: { class: "lima-sp-row lima-site-boost", "data-boost": boost.id } });
      const edit = el(doc, "button", { type: "button", class: "lima-sp-link", title: `Edit ${data.boostName || "this boost"}`, onclick: () => {
        closePanel(win);
        manager.openBoostWindow(win, manager.loadBoostFromStore(host, boost.id), uriOf(browser));
      } }, "Edit");
      item.append(edit, toggle(doc, { label: `${data.boostName || "Boost"} on ${host}`, pressed: boost.id === active, onToggle: () => {
        manager.toggleBoostActiveForDomain(host, boost.id);
        const now = manager.getActiveBoostId(host);
        for (const other of node.querySelectorAll(".lima-site-boost")) {
          const isOn = other.dataset.boost === now;
          other.querySelector(".lima-sp-row-detail").textContent = isOn ? "On" : "Off";
          const control = other.querySelector("moz-toggle");
          if (control && control.pressed !== isOn) control.pressed = isOn;
        }
      } }));
      node.append(item);
    }
    node.hidden = false;
  } catch (error) { log(`boosts: ${error}`); }
  return node;
}

// MARK: Tools and site data

function toolsRow(win) {
  const doc = win.document;
  const browser = win.gBrowser.selectedBrowser;
  const web = isWeb(browser);
  const privately = isPrivate(win);
  const translate = pill(doc, "lima-site-translate", "Translate This Page", thenClose(win, "Couldn't translate this page", async () => {
    if (lazy.LimaTranslate.translated(win.gBrowser.selectedBrowser)) return void lazy.LimaTranslate.restore(win);
    const result = await lazy.LimaTranslate.translate(win);
    if (result?.notice) lazy.showToast(win, { title: result.notice, undo: result.undo });
  }), { hidden: true });
  paintTranslate(win, translate).catch(report("translate"));
  let canBoost = false;
  try { canBoost = web && lazy.gZenBoostsManager.canBoostSite(uriOf(browser)); } catch {}
  const pills = [
    translate,
    web && !privately ? pill(doc, "lima-site-popout", "Pop Out Part…", thenClose(win, "Couldn't pop out", () => lazy.LimaPageParts.popOut(win)),
      { title: "Choose part of the page; it stays live in a small window on top" }) : null,
    web && !privately ? pill(doc, "lima-site-watch", "Watch Part…", thenClose(win, "Couldn't watch", () => lazy.LimaPageWatch.watchFromPage(win)),
      { title: "Choose part of the page; Lima tells you when it changes" }) : null,
    canBoost ? pill(doc, "lima-site-boost", "Restyle…", () => {
      closePanel(win);
      const manager = lazy.gZenBoostsManager;
      manager.openBoostWindow(win, manager.createNewBoost(hostOf(browser)), uriOf(browser));
    }, { title: "Change this site's colours, fonts and size (Zen Boosts)" }) : null,
  ].filter(Boolean);
  const node = el(doc, "div", { id: "lima-site-tools", class: "lima-sp-pills", role: "group", "aria-label": "Page tools" }, ...pills);
  return node;
}

/** "Translate from French" for a page in another language, "Show Original" once it's translated. */
async function paintTranslate(win, button) {
  const browser = win.gBrowser.selectedBrowser;
  if (!isWeb(browser)) return;
  const state = await lazy.LimaTranslate.state(browser);
  if (!state || win.gBrowser.selectedBrowser !== browser) return;
  if (state.translated) button.textContent = "Show Original";
  else if (state.foreign && state.supported) button.textContent = `Translate from ${state.fromName}`;
  else return;
  button.hidden = false;
  if (button.parentElement) button.parentElement.hidden = false;
  const group = button.closest(".lima-sp-section");
  if (group) group.hidden = false;
}

function dataRow(win) {
  const doc = win.document;
  const tab = win.gBrowser.selectedTab;
  const browser = win.gBrowser.selectedBrowser;
  const web = isWeb(browser);
  const host = hostOf(browser);
  let inContainer = false;
  try { inContainer = !!lazy.LimaContainerRules.describeTab(tab); } catch {}
  const clear = web && !inContainer ? pill(doc, "lima-site-clear", "Clear Site Data", () => {
    closePanel(win);
    LimaSitePanel.clearSiteData(win, tab).catch(error => lazy.showToast(win, { title: "Couldn't clear this site", detail: String(error?.message ?? error), tone: "bad" }));
  }, { title: "Clear this site's cookies, storage and cache. Undo puts its cookies back." }) : null;
  const reset = web ? pill(doc, "lima-site-reset", "Reset Site Settings", () => {
    closePanel(win);
    lazy.LimaSiteSettings.resetWithToast(win, tab).catch(report("reset"));
  }, { disabled: true, title: "Your permissions, zoom and cleanup choice for this site, back to their defaults" }) : null;
  if (reset) {
    lazy.LimaSiteSettings.changedCount(tab).then(count => {
      reset.disabled = !count;
      reset.textContent = count ? `Reset Site Settings (${count})` : "Reset Site Settings";
    }).catch(report("reset count"));
  }
  let fingerprint = null;
  if (web && (lazy.LimaFingerprint.enabled() || isPrivate(win))) {
    fingerprint = pill(doc, "lima-site-fingerprint-reset", "Reset Fingerprint Noise", () => {
      closePanel(win);
      lazy.LimaFingerprint.resetFor(win, win.gBrowser.selectedBrowser);
    }, { title: "New fingerprint noise for this site: it looks like a different device" });
  }
  const all = isPrivate(win) ? null : pill(doc, "lima-site-all-permissions", "All Site Settings…", () => {
    closePanel(win);
    const query = host ? `&site=${encodeURIComponent(displayHost(host))}` : "";
    lazy.LimaTabs.openOrFocus(win, `about:lima?view=integrations&section=permissions${query}`);
  }, { title: "Settings → Privacy → Site permissions, for this site" });
  return el(doc, "div", { id: "lima-site-data", class: "lima-sp-pills", role: "group", "aria-label": "This site's data and settings" },
    ...[clear, reset, fingerprint, all].filter(Boolean));
}

// MARK: Connection check and problems

function checkCard(doc, host) {
  return el(doc, "div", { id: "lima-site-connection", class: "lima-sp-card", "aria-live": "polite", "data-host": host, hidden: true });
}

/** Shows the check's sentences in the panel (LimaSiteSecurity's command too). */
export function paintCheck(win, result) {
  const doc = win.document;
  const box = doc.getElementById("lima-site-connection");
  if (!box) return;
  box.hidden = false;
  if (!result) { box.textContent = "Check Connection works on web pages."; return; }
  const list = el(doc, "ul");
  for (const line of result.lines) {
    const item = el(doc, "li", { "data-id": line.id, "data-tone": line.tone }, line.text);
    if (line.fix) {
      const fix = el(doc, "button", { type: "button", class: "lima-site-connection-fix lima-sp-link", text: line.fixLabel });
      fix.addEventListener("click", () => lazy.LimaConnectionCheck.applyFix(win, result.host, line.fix).then(() => fix.remove()));
      item.append(" ", fix);
    }
    list.append(item);
  }
  box.replaceChildren(el(doc, "strong", { text: "Connection" }), list);
}

async function runCheck(win) {
  const box = win.document.getElementById("lima-site-connection");
  if (box) { box.hidden = false; box.textContent = "Checking the connection…"; }
  const result = await lazy.LimaConnectionCheck.check(win.gBrowser.selectedBrowser);
  paintCheck(win, result);
  return result;
}

function reportMenu(win) {
  const doc = win.document;
  let menu = doc.getElementById("lima-site-report-menu");
  if (menu) return menu;
  menu = doc.createXULElement("menupopup");
  menu.id = "lima-site-report-menu";
  const item = (id, label, run) => {
    const node = doc.createXULElement("menuitem");
    node.id = id;
    node.setAttribute("label", label);
    node.addEventListener("command", () => { closePanel(win); run(); });
    return node;
  };
  menu.append(
    item("lima-site-fewer-protections", "Try Again with Fewer Protections", () => {
      lazy.LimaSiteHealth.tryFewerProtections(win.gBrowser.selectedBrowser).catch(report("fewer protections"));
    }),
    item("lima-site-report-issue", "Report Issue…", () => lazy.LimaOps.openReportIssue(win)));
  menu.addEventListener("popupshowing", event => {
    if (event.target !== menu) return;
    const host = hostOf(win.gBrowser.selectedBrowser);
    menu.querySelector("#lima-site-fewer-protections").hidden = !host || !!lazy.LimaSiteHealth.fixFor(host);
  });
  (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(menu);
  return menu;
}

function footer(win) {
  const doc = win.document;
  const browser = win.gBrowser.selectedBrowser;
  const web = !!hostOf(browser);
  const check = web ? el(doc, "button", { type: "button", id: "lima-site-check-connection", class: "lima-sp-footer-button",
    title: "DNS, the certificate, HTTP version, VPN or proxy, blockers and container, in plain words",
    onclick: () => runCheck(win).catch(report("check")) }, glyph(doc, "globe"), el(doc, "span", { text: "Check Connection" })) : null;
  const problem = el(doc, "button", { type: "button", id: "lima-site-report", class: "lima-sp-footer-button", "aria-haspopup": "menu",
    title: "Try again with fewer protections, or tell Lima's maker",
    onclick: event => reportMenu(win).openPopup(event.currentTarget, "after_end", 0, 4, false, false) },
  glyph(doc, "warning"), el(doc, "span", { text: "Report a Problem…" }));
  return el(doc, "footer", { class: "lima-sp-footer", role: "group", "aria-label": "Problems" }, check, problem);
}

// MARK: Painting

function paint(win, panel) {
  const doc = win.document;
  const body = panel.querySelector("#lima-site-body");
  const facts = pageFacts(win);
  const connection = connectionWords(facts);
  const web = isWeb(win.gBrowser.selectedBrowser);
  const parts = [header(win, facts, connection), certCard(win, facts)];
  if (web) parts.push(actions(win));
  const scroller = el(doc, "div", { class: "lima-sp-scroll" });
  const container = section(doc, "lima-site-container", null);
  container.classList.add("lima-site-container");
  container.hidden = true;
  scroller.append(permissionsSection(win), privacySection(win), container, boostsSection(win));
  if (web) scroller.append(section(doc, "lima-site-tools-section", "This page", toolsRow(win)));
  scroller.append(section(doc, "lima-site-data-section", "Site data and settings", dataRow(win)), checkCard(doc, facts.host));
  parts.push(scroller, footer(win));
  body.replaceChildren(...parts);
  body.dataset.kind = connection.kind;
  try { if (web) lazy.LimaContainerRules.paintPanel(win, container); } catch (error) { log(`container: ${error}`); }
  for (const pills of body.querySelectorAll(".lima-sp-pills")) {
    pills.hidden = !pills.querySelector("button:not([hidden])");
    const group = pills.parentElement?.closest(".lima-sp-section");
    if (group && group.querySelectorAll(".lima-sp-pills").length === 1) group.hidden = pills.hidden;
  }
  paintButton(win);
}

/** Zen's own ways of opening its panel lead here. */
function takeOver(win) {
  const ext = win.gUnifiedExtensions;
  if (ext && !ext.limaSitePanelWrapped) {
    const original = ext.togglePanel;
    ext.togglePanel = function (event, reason, panel, ...rest) {
      if (panel?.id === ZEN_PANEL || (panel == null && this._panel?.id === ZEN_PANEL)) {
        if (event?.type === "mousedown" && (event.button !== 0 || event.ctrlKey)) return Promise.resolve();
        if (event?.type === "keypress" && event.key !== " " && event.key !== "Enter") return Promise.resolve();
        LimaSitePanel.toggle(win, { event });
        win.dispatchEvent(new win.CustomEvent("UnifiedExtensionsTogglePanel"));
        return Promise.resolve();
      }
      return original.call(this, event, reason, panel, ...rest);
    };
    ext.limaSitePanelWrapped = true;
  }
  // Anything else that opens Zen's panel (an add-on, an old path) opens Lima's.
  const zen = win.document.getElementById(ZEN_PANEL);
  zen?.addEventListener("popupshowing", event => {
    if (event.target !== zen) return;
    event.preventDefault();
    win.setTimeout(() => LimaSitePanel.open(win).catch(report("open")), 0);
  });
}

// MARK: Cookies for Undo

function cookiesOf(site, attributes) {
  try { return Services.cookies.getCookiesFromHost(site, attributes); } catch { return []; }
}

function restoreCookies(cookies) {
  let added = 0;
  for (const cookie of cookies) {
    try {
      Services.cookies.add(cookie.host, cookie.path || "/", cookie.name, cookie.value, cookie.isSecure, cookie.isHttpOnly, cookie.isSession,
        cookie.expiry || Date.now() + 86400000, cookie.originAttributes ?? {}, cookie.sameSite, cookie.schemeMap, !!cookie.isPartitioned);
      added++;
    } catch (error) { log(`cookie: ${error}`); }
  }
  return added;
}

export const LimaSitePanel = {
  PANEL,
  ANCHOR,

  install(win) {
    if (win.limaSitePanel || !win.gBrowser) return;
    win.limaSitePanel = true;
    const doc = win.document;
    takeOver(win);
    const repaint = () => { try { paintButton(win); } catch (error) { log(`button: ${error}`); } };
    const soon = () => { win.clearTimeout(win.limaSiteButtonTimer); win.limaSiteButtonTimer = win.setTimeout(repaint, 60); };
    const listener = {
      onLocationChange: (progress) => { if (progress.isTopLevel) soon(); },
      onSecurityChange: soon,
      onStateChange: (progress, _request, flags) => {
        if (progress.isTopLevel && flags & Ci.nsIWebProgressListener.STATE_STOP) win.setTimeout(soon, 400);
      },
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    };
    win.gBrowser.addProgressListener(listener);
    const tabs = win.gBrowser.tabContainer;
    tabs.addEventListener("TabSelect", soon);
    tabs.addEventListener("TabAttrModified", event => {
      if (event.target === win.gBrowser.selectedTab && event.detail?.changed?.includes?.("sharing")) soon();
    });
    // Gecko's sharing state changes without a tab attribute for location.
    // Location and VR in use change the tab's sharing state without an attribute.
    const updateSharing = win.gBrowser.updateBrowserSharing;
    if (typeof updateSharing === "function" && !win.gBrowser.limaSharingWrapped) {
      win.gBrowser.limaSharingWrapped = true;
      win.gBrowser.updateBrowserSharing = function (browser, state) {
        const result = updateSharing.call(this, browser, state);
        if (browser === this.selectedBrowser) soon();
        return result;
      };
    }
    const observe = () => soon();
    Services.obs.addObserver(observe, "perm-changed");
    win.addEventListener("unload", () => {
      try { win.gBrowser.removeProgressListener(listener); } catch {}
      Services.obs.removeObserver(observe, "perm-changed");
    }, { once: true });
    // Return and Space on the focused button (Zen's keyboard path only
    // reaches it inside the sidebar's toolbox, not in the top toolbar).
    const onKey = event => {
      if (event.target?.id !== ANCHOR || event.repeat || event.defaultPrevented) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      LimaSitePanel.toggle(win, { event });
    };
    // Zen adds its button as the window starts; wait for it if it's late.
    let tries = 0;
    const ready = () => {
      const anchor = doc.getElementById(ANCHOR);
      if (anchor && !anchor.limaKeys) { anchor.limaKeys = true; anchor.addEventListener("keydown", onKey, true); }
      if (anchor) return repaint();
      if (++tries < 40) win.setTimeout(ready, 250);
    };
    ready();
  },

  /** True while the panel is open in `win`. */
  isOpen(win) { return win.document.getElementById(PANEL)?.state === "open"; },

  /** Opens the panel for the selected tab; resolves once it shows (or null). */
  async open(win, { focus = null, event = null } = {}) {
    if (locked(win)) return null;
    const doc = win.document;
    const anchor = doc.getElementById(ANCHOR);
    // No button to open from (an empty tab, the address field open).
    if (!anchor || !anchor.getBoundingClientRect().width) return null;
    const panel = ensurePanel(win);
    if (panel.state === "open" || panel.state === "showing") {
      if (focus) { panel.limaFocus = focus; focusStart(win, panel); }
      return panel;
    }
    panel.limaFocus = focus;
    panel.limaKeyboard = event?.type === "keypress" || event?.type === "keydown" || event?.mozInputSource === 6 || event?.inputSource === 6;
    paint(win, panel);
    const shown = new Promise(resolve => panel.addEventListener("popupshown", resolve, { once: true }));
    const position = (() => { try { return win.gZenUIManager?.panelUIPosition?.(panel, anchor); } catch { return null; } })() ?? "bottomright topright";
    panel.openPopup(anchor, { position, triggerEvent: event ?? null });
    await Promise.race([shown, new Promise(resolve => win.setTimeout(resolve, 2500))]);
    return panel.state === "open" ? panel : null;
  },

  close(win) {
    const panel = win.document.getElementById(PANEL);
    if (!panel || panel.state === "closed") return Promise.resolve();
    const hidden = new Promise(resolve => panel.addEventListener("popuphidden", resolve, { once: true }));
    panel.hidePopup();
    return Promise.race([hidden, new Promise(resolve => win.setTimeout(resolve, 1500))]);
  },

  toggle(win, { event = null } = {}) {
    const panel = win.document.getElementById(PANEL);
    if (panel && (panel.state === "open" || panel.state === "showing")) return this.close(win);
    // The click that closed it on the button shouldn't open it again.
    if (panel?.limaHiddenAt && Date.now() - panel.limaHiddenAt < 250 && ["click", "mousedown"].includes(event?.type)) return Promise.resolve();
    return this.open(win, { event }).catch(report("open"));
  },

  /** A section of the panel to paint into (LimaContainerRules), built if needed. */
  sectionFor(win, id) {
    const panel = ensurePanel(win);
    let node = panel.querySelector(`#${id}`);
    if (!node) {
      paint(win, panel);
      node = panel.querySelector(`#${id}`);
    }
    return node;
  },

  /** Runs Check Connection in the open panel, opening it first. */
  async openAndCheck(win) {
    await this.open(win);
    return runCheck(win);
  },

  paintButton,
  paintCheck,

  /** Clears the site in `tab` (cookies, storage and caches) in its own
   * container and window kind, with Undo that puts its cookies back. */
  async clearSiteData(win, tab = win.gBrowser.selectedTab) {
    const browser = tab.linkedBrowser;
    const site = siteOf(browser);
    if (!site) throw new Error("Only websites have site data.");
    const attributes = browser.contentPrincipal?.originAttributes ?? {};
    const pattern = { userContextId: attributes.userContextId ?? 0, privateBrowsingId: attributes.privateBrowsingId ?? 0 };
    const saved = cookiesOf(site, pattern);
    const flags = Ci.nsIClearDataService.CLEAR_COOKIES_AND_SITE_DATA | Ci.nsIClearDataService.CLEAR_ALL_CACHES;
    await new Promise(resolve => Services.clearData.deleteDataFromSite(site, pattern, true, flags, { onDataDeleted: resolve }));
    const count = saved.length;
    lazy.showToast(win, { title: `Cleared ${site}`, detail: count ? "Cookies, storage and cache. Undo puts its cookies back." : "Storage and cache",
      undo: count ? () => { restoreCookies(saved); } : null });
    return { site, cookies: count, undo: () => restoreCookies(saved) };
  },
};
