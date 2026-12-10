/* Certificate memory: each site's certificate issuer and public-key
 * fingerprint, remembered on this Mac (LimaCertMemory; never for private
 * windows), so an unexpected change can be pointed out in the site panel.
 *
 * Quiet: the first visit, the same key, a routine renewal (a newer
 * certificate from the same issuer), and a new issuer once the old
 * certificate has expired. Said: a different issuer while the old
 * certificate was still valid, an older certificate replacing a newer one,
 * and a certificate from a non-public root (a captive portal, a company
 * proxy or other interception) where the site used a public one.
 *
 * Pure, so it's tested in Node. */

export const KEEP = 4;
const DAY = 24 * 60 * 60 * 1000;

/** A certificate as remembered: { issuer, spki, notBefore, notAfter, publicRoot }. */
export function fingerprint({ issuer = "", spki = "", notBefore = 0, notAfter = 0, publicRoot = true } = {}) {
  return { issuer: String(issuer), spki: String(spki), notBefore: Number(notBefore) || 0, notAfter: Number(notAfter) || 0, publicRoot: !!publicRoot };
}

/**
 * What changed between what's remembered for a site (`record`, { seen:
 * [fingerprint] } or null) and the certificate it shows now:
 * { kind, quiet, previous }. Kinds: "new", "same", "renewed", "issuer"
 * (a different issuer before the old certificate expired), "older" (an
 * older certificate replacing a newer one) and "intercepted" (a non-public
 * root where a public one was used).
 */
export function judge(record, current, now = Date.now()) {
  const cert = fingerprint(current);
  const seen = (record?.seen ?? []).map(fingerprint);
  if (!seen.length) return { kind: "new", quiet: true, previous: null };
  const same = seen.find(item => item.spki && item.spki === cert.spki);
  if (same) return { kind: "same", quiet: true, previous: same };
  const latest = seen.reduce((a, b) => (b.notAfter > a.notAfter ? b : a));
  if (!cert.publicRoot && seen.some(item => item.publicRoot)) return { kind: "intercepted", quiet: false, previous: latest };
  const sameIssuer = seen.filter(item => item.issuer === cert.issuer);
  if (sameIssuer.length) {
    const newest = sameIssuer.reduce((a, b) => (b.notBefore > a.notBefore ? b : a));
    // A renewal is issued after the one it replaces (a day's slack for clocks).
    if (cert.notBefore >= newest.notBefore - DAY) return { kind: "renewed", quiet: true, previous: newest };
    if (newest.notAfter > now) return { kind: "older", quiet: false, previous: newest };
    return { kind: "renewed", quiet: true, previous: newest };
  }
  // A new issuer: routine once every remembered certificate has expired.
  if (latest.notAfter && latest.notAfter <= now) return { kind: "renewed", quiet: true, previous: latest };
  return { kind: "issuer", quiet: false, previous: latest };
}

/** The record after seeing `current`: newest first, a few kept, long-expired ones dropped. */
export function remember(record, current, now = Date.now()) {
  const cert = fingerprint(current);
  const seen = [cert, ...(record?.seen ?? []).map(fingerprint).filter(item => item.spki !== cert.spki)]
    .filter(item => !item.notAfter || item.notAfter > now - 30 * DAY)
    .slice(0, KEEP);
  return { seen, at: now };
}

/** Only the certificate in front, for "It's expected": forget the others. */
export function accept(current, now = Date.now()) {
  return { seen: [fingerprint(current)], at: now };
}

function day(ms) {
  try { return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); } catch { return ""; }
}

/** What the site panel says about a change: { title, detail, tone } or null when it stays quiet. */
export function describe(change, current, host = "This site") {
  if (!change || change.quiet) return null;
  const cert = fingerprint(current);
  const before = change.previous ? fingerprint(change.previous) : null;
  const until = before?.notAfter ? ` (valid until ${day(before.notAfter)})` : "";
  switch (change.kind) {
    case "intercepted":
      return { tone: "bad", title: "Something may be inspecting this connection",
        detail: `${host} used a certificate from a public authority${before?.issuer ? `, ${before.issuer}` : ""}. Now it's from ${cert.issuer || "an authority"} that only this Mac or your network trusts, as captive portals, company proxies and some security software do. Don't sign in or type anything private unless you expect this.` };
    case "issuer":
      return { tone: "caution", title: "This site's certificate changed unexpectedly",
        detail: `It was from ${before?.issuer || "another authority"}${until}; now it's from ${cert.issuer || "a different authority"}. Sites sometimes switch, but it can also mean someone is in the middle.` };
    case "older":
      return { tone: "caution", title: "This site's certificate went back to an older one",
        detail: `${host} now shows a certificate issued before the one Lima saw last${until}. That's unusual.` };
    default: return null;
  }
}

/** A short line for the connection check about a non-public root on first sight. */
export function rootNote(current) {
  const cert = fingerprint(current);
  return cert.publicRoot ? null : `Its certificate comes from ${cert.issuer || "an authority"} that this Mac or your network trusts but that isn't public.`;
}
