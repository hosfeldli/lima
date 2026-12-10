/* Check Connection: what's between you and a site, in plain sentences.
 * LimaConnectionCheck gathers the facts (DNS from your Mac's resolver and
 * from Lima's encrypted DNS, the certificate, the HTTP version, a proxy or
 * VPN, the blockers and the container); this turns them into lines.
 *
 * Pure, so it's tested in Node. */

import { describe as describeCertChange, rootNote } from "./cert-memory.sys.mjs";

const PROTOCOLS = {
  h3: "It's using HTTP/3, the newest way to load pages.",
  h2: "It's using HTTP/2.",
  "http/1.1": "It's using HTTP/1.1, an older way to load pages.",
  "http/1.0": "It's using HTTP/1.0, a very old way to load pages.",
};

/** An address on this Mac or its network (or a company's). */
export function isPrivateAddress(address) {
  const text = String(address ?? "").toLowerCase();
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return text === "::1" || /^f[cd][0-9a-f]{2}:/.test(text) || /^fe[89ab][0-9a-f]:/.test(text);
}

const overlap = (a = [], b = []) => a.some(item => b.includes(item));

/** The DNS line, and the fix it suggests ("exclude": use your network's DNS for this site). */
export function dnsLine({ mode = 0, excluded = false, system = {}, doh = {}, company = false } = {}) {
  const encrypted = mode === 2 || mode === 3;
  const network = company ? "Your company DNS" : "Your network's DNS";
  const sysAddresses = system.addresses ?? [];
  const sysPrivate = sysAddresses.some(isPrivateAddress);
  if (!encrypted) {
    return system.ok ? { id: "dns", tone: "good", text: "Lima looks this site up with your Mac's DNS, which finds it." }
      : { id: "dns", tone: "bad", text: "Your Mac's DNS can't find this site. Check the address, or your network." };
  }
  if (excluded) {
    return { id: "dns", tone: system.ok ? "good" : "bad",
      text: system.ok ? `${network} looks this site up, because you chose that for it instead of Lima's encrypted DNS.`
        : `${network} looks this site up (you chose that for it), but it can't find it.`, undo: "include" };
  }
  if (system.ok && !doh.ok) {
    return { id: "dns", tone: "bad", text: `${network} knows this site; Lima's encrypted DNS doesn't.`, fix: "exclude",
      fixLabel: `Use ${company ? "Company" : "Network"} DNS for This Site` };
  }
  if (!system.ok && doh.ok) {
    return { id: "dns", tone: "good", text: "Lima's encrypted DNS finds this site; your network's DNS doesn't, so it may be blocked on this network." };
  }
  if (!system.ok && !doh.ok) {
    return { id: "dns", tone: "bad", text: "Neither Lima's encrypted DNS nor your network's DNS can find this site. Check the address." };
  }
  if (sysPrivate && !overlap(sysAddresses, doh.addresses)) {
    return { id: "dns", tone: "caution", text: `${network} points this site to an address inside your network; Lima's encrypted DNS points it elsewhere.`,
      fix: "exclude", fixLabel: `Use ${company ? "Company" : "Network"} DNS for This Site` };
  }
  if (overlap(sysAddresses, doh.addresses)) return { id: "dns", tone: "good", text: "Lima's encrypted DNS and your network's DNS agree on where this site is." };
  return { id: "dns", tone: "good", text: "Lima's encrypted DNS and your network's DNS give different addresses, which is normal for big sites served from many places." };
}

function date(ms) {
  try { return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); } catch { return ""; }
}

/** Every line, in order: [{ id, tone, text, fix?, fixLabel? }]. */
export function connectionLines(facts = {}) {
  const lines = [];
  const host = facts.host || "this site";
  if (facts.dns) lines.push(dnsLine(facts.dns));
  const cert = facts.cert;
  if (facts.secure === false) {
    lines.push({ id: "certificate", tone: "bad", text: "This page isn't encrypted, so anyone on your network can see and change it." });
  } else if (cert) {
    const note = describeCertChange(cert.change, cert, host);
    if (note) lines.push({ id: "certificate", tone: note.tone, text: `${note.title}. ${note.detail}` });
    else if (!cert.publicRoot) lines.push({ id: "certificate", tone: "caution", text: `${rootNote(cert)} Your network may be inspecting this connection.` });
    else lines.push({ id: "certificate", tone: "good", text: `Its certificate is from ${cert.issuer || "a public authority"}${cert.notAfter ? `, valid until ${date(cert.notAfter)}` : ""}.` });
  }
  const protocol = PROTOCOLS[String(facts.protocol ?? "").toLowerCase()];
  if (protocol) lines.push({ id: "http", tone: "good", text: protocol });
  const proxy = facts.proxy ?? {};
  const vpn = facts.vpn ?? {};
  if (proxy.type && proxy.type !== "direct") {
    lines.push({ id: "route", tone: "caution", text: `Lima sends this site through a ${proxy.type === "socks" || proxy.type === "socks4" ? "SOCKS proxy" : "proxy"}${proxy.host ? ` (${proxy.host})` : ""}, so the site sees the proxy, not you.` });
  }
  if (vpn.detected) {
    lines.push({ id: "vpn", tone: "good", text: `A VPN is on${vpn.interfaces?.length ? ` (${vpn.interfaces.join(", ")})` : ""}, so the site sees the VPN's address, not yours.` });
  }
  if ((!proxy.type || proxy.type === "direct") && !vpn.detected) {
    lines.push({ id: "route", tone: "good", text: "Your connection goes straight to the site: no proxy or VPN." });
  }
  const ads = facts.adblock;
  if (ads) {
    if (!ads.installed || !ads.active) lines.push({ id: "adblock", tone: "caution", text: "uBlock Origin is off, so ads and trackers load." });
    else if (ads.off) lines.push({ id: "adblock", tone: "caution", text: "uBlock Origin is off for this site." });
    else lines.push({ id: "adblock", tone: "good", text: `uBlock Origin is on here${Number.isFinite(ads.count) ? ` and blocked ${ads.count} request${ads.count === 1 ? "" : "s"}` : ""}.` });
  }
  const tracking = facts.tracking;
  if (tracking) {
    if (tracking.allowed) lines.push({ id: "tracking", tone: "caution", text: "Tracking and cookie protection is off for this site." });
    else if (tracking.on) lines.push({ id: "tracking", tone: "good", text: `Tracking protection is on${Number.isFinite(tracking.blocked) ? ` and blocked ${tracking.blocked} tracker${tracking.blocked === 1 ? "" : "s"}` : ""}.` });
    else lines.push({ id: "tracking", tone: "good", text: "Firefox's tracker blocking is off, since uBlock Origin covers it; this site's cookies stay with this site." });
  }
  if (facts.container || facts.contained) {
    lines.push({ id: "container", tone: "good", text: `This tab is in ${facts.container ? `your ${facts.container} container` : "a container"}, so the site sees only that container's cookies.` });
  }
  else lines.push({ id: "container", tone: "good", text: "This tab isn't in a container." });
  if (facts.private) lines.push({ id: "private", tone: "good", text: "This is a private window: nothing from it is kept after you close it." });
  return lines;
}

/** One sentence for a toast or the panel's headline. */
export function summary(lines) {
  const trouble = lines.filter(line => line.tone === "bad");
  if (trouble.length) return trouble[0].text;
  const caution = lines.filter(line => line.tone === "caution");
  return caution.length ? caution[0].text : "Everything between you and this site looks normal.";
}
