/* The site panel's words (LimaSitePanel), kept pure so Node can check them:
 * the connection in plain words, what the lime site button says and marks,
 * and each permission row's state. No Gecko APIs here. */

import { PERMISSION } from "./site-permissions.sys.mjs";

/** The permissions a site panel lists when the site has one, in this order. */
export const PANEL_PERMISSIONS = ["camera", "microphone", "screen", "geo", "desktop-notification", "popup", "autoplay-media",
  "persistent-storage", "midi", "xr"];

/** Device permissions whose use shows on the site button while it lasts. */
export const IN_USE_KINDS = ["camera", "microphone", "screen", "geo"];

const IN_USE_WORDS = { camera: "Camera", microphone: "Microphone", screen: "Screen sharing", geo: "Location" };

/**
 * The connection, in plain words. `page` describes the selected tab:
 * { scheme, host, secure, overridden, certError, mixedActive, mixedPassive,
 *   trustworthy, issuer, certChange: { tone, title } | null, isLima, isPrivate }.
 * Returns { kind, title, detail, tone } where tone is ok, caution, bad or
 * neutral.
 */
export function connectionWords(page = {}) {
  const { scheme = "", secure = false, overridden = false, certError = false, mixedActive = false, mixedPassive = false,
    trustworthy = false, issuer = "", certChange = null, isLima = false } = page;
  if (isLima) {
    return { kind: "lima", title: "Lima page", detail: "Part of Lima, on this Mac.", tone: "neutral" };
  }
  if (scheme === "file") return { kind: "file", title: "File on this Mac", detail: "Opened from this Mac; nothing travels over the network.", tone: "neutral" };
  if (!/^https?$/.test(scheme)) return { kind: "internal", title: "Browser page", detail: "", tone: "neutral" };
  if (certChange) {
    return { kind: "changed", title: certChange.tone === "bad" ? "Not secure: certificate changed" : "Certificate changed",
      detail: certChange.title ?? "This site's certificate changed unexpectedly.", tone: certChange.tone === "bad" ? "bad" : "caution" };
  }
  if (certError) return { kind: "not-secure", title: "Not secure", detail: "The certificate isn't valid for this site.", tone: "bad" };
  if (overridden) {
    return { kind: "not-secure", title: "Not secure", detail: "You made an exception for this site's certificate.", tone: "bad" };
  }
  if (scheme === "https" && secure) {
    if (mixedActive) return { kind: "partly", title: "Partly secure", detail: "Parts of this page load without encryption.", tone: "caution" };
    return { kind: "secure", title: "Secure", detail: issuer ? `Encrypted · verified by ${issuer}` : "Encrypted connection",
      tone: "ok", partly: mixedPassive || undefined };
  }
  if (scheme === "http" && trustworthy) {
    return { kind: "local", title: "This Mac or your network", detail: "Not encrypted, but it doesn't leave this Mac or your network.", tone: "neutral" };
  }
  return { kind: "not-secure", title: "Not secure", detail: "What you send or type here can be read on the network.", tone: "caution" };
}

/** Devices the page is using now, in a fixed order: ["camera", "microphone", …]. */
export function inUseKinds(sharing = {}) {
  const webRTC = sharing?.webRTC ?? {};
  const used = [];
  if (webRTC.camera) used.push("camera");
  if (webRTC.microphone) used.push("microphone");
  if (webRTC.screen) used.push("screen");
  if (sharing?.geo) used.push("geo");
  return used;
}

/**
 * What the lime site button marks and says: { mark, label }. `mark` is the
 * one dot it shows, most urgent first: "in-use" (a device is in use),
 * "bad" (not secure with a bad certificate), "caution" (not secure),
 * or null.
 */
export function buttonState({ host = "", connection = null, inUse = [] } = {}) {
  const parts = [host ? `Site controls for ${host}` : "Site controls"];
  if (connection && ["not-secure", "changed", "partly"].includes(connection.kind)) parts.push(connection.title);
  for (const kind of inUse) parts.push(`${IN_USE_WORDS[kind] ?? kind} in use`);
  let mark = null;
  if (inUse.length) mark = "in-use";
  else if (connection?.tone === "bad") mark = "bad";
  else if (connection && ["not-secure", "changed", "partly"].includes(connection.kind)) mark = "caution";
  return { mark, label: parts.join(" · ") };
}

/** A permission's name for the panel. */
export function permissionLabel(id, fallback = "") {
  return PERMISSION[id]?.label ?? (fallback || id.replace(/[-_]/g, " ").replace(/^\w/, c => c.toUpperCase()));
}

/**
 * A permission row's words: { label, detail, on }. `permission` is
 * { id, state: "allow" | "block", temporary, sharing }.
 */
export function permissionWords({ id, state, temporary = false, sharing = false } = {}) {
  const label = permissionLabel(id);
  const on = state === "allow";
  let detail = on ? "Allowed" : "Blocked";
  if (sharing && on) detail = "In use now";
  else if (temporary) detail = on ? "Allowed until you close the tab" : "Blocked until you close the tab";
  return { label, detail, on };
}

/** Sorts permission rows into PANEL_PERMISSIONS order, others after. */
export function sortPermissions(rows) {
  const rank = id => { const at = PANEL_PERMISSIONS.indexOf(id); return at < 0 ? PANEL_PERMISSIONS.length : at; };
  return [...rows].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
}

/** uBlock Origin's line for the page: { detail, off } or null where it doesn't run. */
export function adsWords(state) {
  if (!state?.applies) return null;
  if (state.off) return { detail: "Off for this site, in uBlock Origin", off: true };
  const count = Number(state.count) || 0;
  return { detail: count ? `Blocked ${state.countText ?? count} on this page` : "Nothing blocked on this page", off: false };
}

/** The host to show: "www." dropped, an IP or name kept as it is. */
export function displayHost(host = "") {
  return String(host ?? "").replace(/^www\./i, "");
}
