import test from "node:test";
import assert from "node:assert/strict";
import { describeError, errorPageOf, errorTabTitle, flip, insightLines, newGame, placePackets, random, siteOf, step, TAU } from "../overlay/lima/ui/error-page.sys.mjs";
import { firefoxPageOf, PAGES, redirectFor } from "../overlay/lima/ui/firefox-pages.sys.mjs";

test("an error page's address names the page, the error and the address that failed", () => {
  assert.deepEqual(errorPageOf("about:neterror?e=dnsNotFound&u=https%3A//nowhere.invalid/&c=UTF-8"),
    { page: "neterror", code: "dnsNotFound", url: "https://nowhere.invalid/" });
  assert.equal(errorPageOf("about:certerror?e=nssBadCert&u=https%3A//x.test/").page, "certerror");
  assert.equal(errorPageOf("about:blocked?e=deceptiveBlocked&u=x").code, "deceptiveBlocked");
  assert.equal(errorPageOf("https://example.com/"), null);
  assert.equal(errorPageOf("about:lima?view=notes"), null);
  assert.equal(siteOf("https://www.example.com/a?b"), "example.com");
  assert.equal(siteOf("not a url"), "this site");
});

test("a network failure says what happened in plain words, retries and offers the game", () => {
  const info = describeError({ page: "neterror", code: "dnsNotFound", url: "https://www.nowhere.invalid/" });
  assert.equal(info.kind, "network");
  assert.equal(info.title, "Lima can't find nowhere.invalid");
  assert.ok(info.retry && info.game && info.saved && info.insights);
  assert.ok(info.steps.length >= 2);
  assert.doesNotMatch(info.title + info.body, /Firefox|Hmm|NS_ERROR/);
  const offline = describeError({ page: "neterror", code: "connectionFailure", url: "https://a.test/", online: false });
  assert.equal(offline.title, "You're offline");
  const unknown = describeError({ page: "neterror", code: "somethingNew", url: "https://a.test/" });
  assert.equal(unknown.title, "Lima can't load a.test");
  assert.equal(unknown.game, false);
});

test("each failure has one short name, for the label and the tab, and no developer words", () => {
  assert.equal(describeError({ code: "dnsNotFound", url: "https://a.test/" }).label, "Site not found");
  assert.equal(describeError({ code: "connectionFailure", url: "https://a.test/", online: false }).label, "Offline");
  assert.equal(describeError({ code: "somethingNew", url: "https://a.test/" }).label, "Can't load page");
  for (const code of ["dnsNotFound", "connectionFailure", "netTimeout", "netReset", "redirectLoop", "malformedURI"]) {
    assert.doesNotMatch(describeError({ code, url: "https://a.test/" }).label, /Server|NS_|Firefox/, code);
  }
});

test("certificate and Safe Browsing pages keep Firefox's choices: no retry, no game, no saved copy", () => {
  const cert = describeError({ page: "certerror", code: "nssBadCert", url: "https://self-signed.test/", certCode: "MOZILLA_PKIX_ERROR_SELF_SIGNED_CERT" });
  assert.equal(cert.kind, "cert");
  assert.equal(cert.retry, false);
  assert.equal(cert.game, false);
  assert.equal(cert.saved, false);
  assert.match(cert.reason, /vouched for itself/);
  for (const code of ["deceptiveBlocked", "malwareBlocked", "unwantedBlocked", "harmfulBlocked", "unknownBlocked"]) {
    const blocked = describeError({ page: "blocked", code, url: "https://bad.test/" });
    assert.equal(blocked.kind, "blocked");
    assert.equal(blocked.retry || blocked.game || blocked.saved || blocked.insights, false, code);
  }
  assert.equal(describeError({ page: "httpsonlyerror", url: "http://plain.test/" }).retry, false);
});

test("console insights list the tab's failures newest first and how the network is set up", () => {
  const now = 100_000;
  const lines = insightLines({ now, failures: [
    { time: now - 5000, type: "script", host: "cdn.test", error: "netreset" },
    { time: now - 1000, type: "document", host: "site.test", status: 503, protocol: "h2", server: "envoy" },
  ], settings: { doh: 2, proxy: "proxy.corp", online: false } });
  assert.match(lines[0].text, /^1s ago · page on site\.test answered 503 · h2 · server envoy/);
  assert.equal(lines[0].tone, "bad");
  assert.match(lines[1].text, /script on cdn\.test failed: connection reset/);
  assert.match(insightLines({ now, failures: [{ time: now, type: "document", host: "a.test", error: "0x804b000d" }] })[0].text, /failed: connection refused/);
  assert.ok(lines.some(line => /no network connection/.test(line.text)));
  assert.ok(lines.some(line => /encrypted DNS is on/.test(line.text)));
  assert.ok(lines.some(line => /proxy \(proxy\.corp\)/.test(line.text)));
  assert.match(insightLines({})[0].text, /No other request/);
});

test("Orbit: packets leave room to switch tracks, passing one scores, hitting one ends the run", () => {
  const next = random(7);
  const packets = placePackets(4, 0, next);
  assert.equal(packets.length, 7);
  for (const packet of packets) assert.ok(packet.angle >= 0.89 && packet.angle < TAU);
  const game = newGame(42);
  game.packets = [{ angle: 1, lane: 1, passed: false }, { angle: 2, lane: 0, passed: false }];
  for (let i = 0; i < 40 && game.travelled < 1.5; i++) step(game, 0.05);
  assert.equal(game.score, 1);
  assert.equal(game.over, false);
  for (let i = 0; i < 40 && !game.over; i++) step(game, 0.05);
  assert.equal(game.over, true, "the packet on the dot's own track ends it");
  const again = newGame(42);
  again.packets = [{ angle: 1, lane: 0, passed: false }];
  flip(again);
  for (let i = 0; i < 40; i++) step(again, 0.05);
  assert.equal(again.over, false);
  assert.equal(again.score, 1, "switching track dodges it");
});

test("Orbit speeds up and adds packets each lap", () => {
  const game = newGame(3);
  game.packets = [];
  const speed = game.speed;
  for (let i = 0; i < 200 && game.lap === 0; i++) step(game, 0.05);
  assert.equal(game.lap, 1);
  assert.ok(game.speed > speed);
  assert.ok(game.packets.length >= 3);
});

test("Firefox's other pages: which Lima dresses, and Firefox View opens Rewind", () => {
  assert.equal(firefoxPageOf("about:tabcrashed?e=tabcrashed&u=x"), "tabcrashed");
  assert.equal(firefoxPageOf("about:privatebrowsing"), "privatebrowsing");
  assert.equal(firefoxPageOf("about:addons"), "");
  assert.ok(PAGES.privatebrowsing.start && PAGES.newtab.start);
  assert.equal(redirectFor("about:firefoxview"), "about:lima?view=rewind");
  assert.equal(redirectFor("about:firefoxview#recentlyclosed"), "about:lima?view=rewind");
  assert.equal(redirectFor("about:addons"), null);
  assert.equal(redirectFor("https://example.com/"), null);
});

test("a failed page's tab names the site and what went wrong", () => {
  assert.equal(errorTabTitle({ code: "dnsNotFound", url: "https://www.example.com/a" }), "Can't find · example.com");
  assert.equal(errorTabTitle({ code: "connectionFailure", url: "https://example.com/", online: false }), "Offline · example.com");
  assert.equal(errorTabTitle({ code: "netOffline", url: "https://example.com/" }), "Offline · example.com");
  assert.equal(errorTabTitle({ code: "connectionFailure", url: "http://127.0.0.1:9/page" }), "Not answering · 127.0.0.1");
  assert.equal(errorTabTitle({ code: "netTimeout", url: "https://slow.test/" }), "Not answering · slow.test");
  assert.equal(errorTabTitle({ page: "certerror", code: "nssBadCert", url: "https://self-signed.test/" }), "Not private · self-signed.test");
  assert.equal(errorTabTitle({ page: "blocked", code: "deceptiveBlocked", url: "https://bad.test/" }), "Blocked · bad.test");
  assert.equal(errorTabTitle({ code: "somethingNew", url: "https://a.test/" }), "Can't load · a.test");
  assert.equal(errorTabTitle({ code: "malformedURI", url: "" }), "Can't load");
  // Several failed tabs stay apart in the sidebar.
  assert.notEqual(errorTabTitle({ code: "dnsNotFound", url: "https://a.test/" }), errorTabTitle({ code: "dnsNotFound", url: "https://b.test/" }));
});
