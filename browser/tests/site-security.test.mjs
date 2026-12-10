import assert from "node:assert/strict";
import test from "node:test";
import { assess, installNotice, siteOfPattern, sortChecks } from "../overlay/lima/ui/extension-check.sys.mjs";
import { accept, describe, judge, remember } from "../overlay/lima/ui/cert-memory.sys.mjs";
import { connectionLines, dnsLine, isPrivateAddress, summary } from "../overlay/lima/ui/connection-check.sys.mjs";

// MARK: Extension check (H1)

test("an add-on with privileged permissions or Lima's pages is warned about first", () => {
  const privileged = assess({ id: "x@test", name: "Helper", permissions: ["mozillaAddons", "tabs"] });
  assert.equal(privileged.level, "lima");
  assert.equal(privileged.warn, true);
  assert.equal(privileged.headline, "Helper can change Lima's own pages");
  assert.match(privileged.sees[0], /privileged access/);
  assert.ok(privileged.sees.includes("Sees the address and title of every tab"));
  const aboutPages = assess({ id: "y@test", name: "Skinner", contentScripts: ["about:*"] });
  assert.equal(aboutPages.level, "lima");
  assert.equal(assess({ id: "z", name: "Flagged", privileged: true }).level, "lima");
});

test("all-site access warns in plain words and says what it can see", () => {
  const all = assess({ id: "a@test", name: "Reader", origins: ["<all_urls>"], permissions: ["history", "cookies", "webRequestBlocking", "nativeMessaging"] });
  assert.equal(all.level, "all-sites");
  assert.equal(all.headline, "Reader can read and change every website");
  assert.deepEqual(all.sees, [
    "Can read and change everything on every website you visit, including what you type",
    "Can read and delete your browsing history",
    "Can read the cookies sites keep, which can keep you signed in",
    "Can block or change the requests pages make",
    "Can talk to other apps on your Mac",
  ]);
  assert.equal(assess({ id: "b", name: "B", contentScripts: ["*://*/*"] }).level, "all-sites");
  const notice = installNotice(all);
  assert.equal(notice.title, all.headline);
  assert.match(notice.detail, /Keep it only if you trust who made it\.$/);
});

test("uBlock Origin is described, not warned about; narrow add-ons stay quiet", () => {
  const ubo = assess({ id: "uBlock0@raymondhill.net", name: "uBlock Origin", origins: ["<all_urls>"], permissions: ["webRequestBlocking", "privacy"] });
  assert.equal(ubo.level, "bundled");
  assert.equal(ubo.warn, false);
  assert.match(ubo.sees[0], /on this Mac/);
  assert.equal(installNotice(ubo), null);
  const narrow = assess({ id: "n", name: "Docs Tweak", origins: ["https://docs.example.com/*"] });
  assert.equal(narrow.level, "some-sites");
  assert.equal(narrow.headline, "Docs Tweak works on docs.example.com");
  assert.equal(assess({ id: "q", name: "Theme" }).level, "quiet");
  assert.equal(siteOfPattern("*://*.example.org/*"), "example.org");
  assert.deepEqual(sortChecks([narrow, ubo, all(), assess({ id: "p", name: "P", permissions: ["experiment_apis"] })]).map(check => check.level),
    ["lima", "all-sites", "some-sites", "bundled"]);
  function all() { return assess({ id: "a", name: "A", origins: ["<all_urls>"] }); }
});

// MARK: Certificate memory (H2)

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 9);
const cert = (issuer, spki, from, until, publicRoot = true) => ({ issuer, spki, notBefore: now + from * DAY, notAfter: now + until * DAY, publicRoot });

test("first visits, the same key and routine renewals stay quiet", () => {
  const first = cert("Let's Encrypt", "k1", -30, 60);
  assert.equal(judge(null, first, now).kind, "new");
  let record = remember(null, first, now);
  assert.equal(judge(record, first, now).kind, "same");
  const renewal = cert("Let's Encrypt", "k2", -1, 89);
  assert.deepEqual([judge(record, renewal, now).kind, judge(record, renewal, now).quiet], ["renewed", true]);
  record = remember(record, renewal, now);
  assert.equal(record.seen.length, 2);
  // A CDN edge still serving the older certificate: remembered, so quiet.
  assert.equal(judge(record, first, now).kind, "same");
  // A new issuer after the old certificate expired is routine.
  const expired = remember(null, cert("Old CA", "k0", -400, -5), now);
  assert.equal(judge(expired, cert("New CA", "k9", -5, 85), now).quiet, true);
  assert.equal(describe(judge(record, renewal, now), renewal), null);
});

test("a different issuer or key before expiry, or a non-public root, is said plainly", () => {
  const record = remember(null, cert("DigiCert", "k1", -30, 300), now);
  const switched = judge(record, cert("Other CA", "k2", -1, 89), now);
  assert.equal(switched.kind, "issuer");
  const words = describe(switched, cert("Other CA", "k2", -1, 89), "bank.example");
  assert.equal(words.title, "This site's certificate changed unexpectedly");
  assert.match(words.detail, /It was from DigiCert \(valid until .+\); now it's from Other CA\./);
  const portal = judge(record, cert("Captive Portal CA", "k3", -1, 30, false), now);
  assert.equal(portal.kind, "intercepted");
  assert.equal(describe(portal, cert("Captive Portal CA", "k3", -1, 30, false), "bank.example").tone, "bad");
  const older = judge(remember(null, cert("DigiCert", "k5", -2, 300), now), cert("DigiCert", "k4", -200, 100), now);
  assert.equal(older.kind, "older");
  // "It's expected" keeps only the new one.
  assert.equal(judge(accept(cert("Other CA", "k2", -1, 89), now), cert("Other CA", "k2", -1, 89), now).kind, "same");
});

// MARK: Connection check (H3)

test("DNS lines name company DNS and offer the exclusion", () => {
  const line = dnsLine({ mode: 2, system: { ok: true, addresses: ["10.1.2.3"] }, doh: { ok: false }, company: true });
  assert.equal(line.text, "Your company DNS knows this site; Lima's encrypted DNS doesn't.");
  assert.equal(line.fix, "exclude");
  assert.equal(dnsLine({ mode: 3, system: { ok: true, addresses: ["10.0.0.5"] }, doh: { ok: true, addresses: ["93.184.216.34"] } }).fix, "exclude");
  assert.match(dnsLine({ mode: 2, system: { ok: true, addresses: ["1.2.3.4"] }, doh: { ok: true, addresses: ["1.2.3.4"] } }).text, /agree/);
  assert.match(dnsLine({ mode: 0, system: { ok: true } }).text, /your Mac's DNS/);
  assert.equal(dnsLine({ mode: 2, excluded: true, system: { ok: true } }).undo, "include");
  assert.equal(isPrivateAddress("172.20.1.1"), true);
  assert.equal(isPrivateAddress("8.8.8.8"), false);
  assert.equal(isPrivateAddress("fd00::1"), true);
});

test("the connection check reads as sentences", () => {
  const lines = connectionLines({
    host: "intranet.example", secure: true,
    dns: { mode: 2, system: { ok: true, addresses: ["10.1.2.3"] }, doh: { ok: false }, company: true },
    cert: { issuer: "Example Corp Root", publicRoot: false, notAfter: now + 30 * DAY },
    protocol: "h2", proxy: { type: "http", host: "proxy.example:8080" }, vpn: { detected: true, interfaces: ["utun4"] },
    adblock: { installed: true, active: true, off: false, count: 3 }, tracking: { on: true, blocked: 1 }, container: "Work",
  });
  const text = lines.map(line => line.text);
  assert.deepEqual(text, [
    "Your company DNS knows this site; Lima's encrypted DNS doesn't.",
    "Its certificate comes from Example Corp Root that this Mac or your network trusts but that isn't public. Your network may be inspecting this connection.",
    "It's using HTTP/2.",
    "Lima sends this site through a proxy (proxy.example:8080), so the site sees the proxy, not you.",
    "A VPN is on (utun4), so the site sees the VPN's address, not yours.",
    "uBlock Origin is on here and blocked 3 requests.",
    "Tracking protection is on and blocked 1 tracker.",
    "This tab is in your Work container, so the site sees only that container's cookies.",
  ]);
  assert.equal(summary(lines), "Your company DNS knows this site; Lima's encrypted DNS doesn't.");
  assert.equal(connectionLines({ tracking: { on: false, allowed: true } }).find(line => line.id === "tracking").text, "Tracking and cookie protection is off for this site.");
  assert.match(connectionLines({ tracking: { on: false } }).find(line => line.id === "tracking").text, /uBlock Origin covers it/);
  const plain = connectionLines({ secure: false, protocol: "http/1.1" });
  assert.equal(plain[0].text, "This page isn't encrypted, so anyone on your network can see and change it.");
  assert.ok(plain.some(line => line.text === "Your connection goes straight to the site: no proxy or VPN."));
});
