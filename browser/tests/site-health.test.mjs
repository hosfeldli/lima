import test from "node:test";
import assert from "node:assert/strict";
import { fixFor, failureLine, pageLines, readFixes, relaxPlan, shouldOffer, snippet, troubleKind, withDomain } from "../overlay/lima/ui/site-health.sys.mjs";
import { withPage } from "../overlay/lima/ui/report-issue.sys.mjs";

test("a gateway answer or a failed connection is trouble; a missing page isn't", () => {
  assert.equal(troubleKind({ status: 503 }), "server");
  assert.equal(troubleKind({ status: 522 }), "server");
  assert.equal(troubleKind({ status: 500 }), "error");
  assert.equal(troubleKind({ status: 404 }), null);
  assert.equal(troubleKind({ error: "netReset" }), "connection");
  assert.equal(troubleKind({ status: 200 }), null);
});

test("a 503 is offered at once; other failures when they happen again within two minutes", () => {
  const now = 1_000_000;
  assert.equal(shouldOffer([{ time: now - 1000, status: 503 }], now), true);
  assert.equal(shouldOffer([{ time: now - 1000, status: 502 }], now), false, "one 502 could be a blip");
  assert.equal(shouldOffer([{ time: now - 60_000, status: 502 }, { time: now - 1000, status: 502 }], now), true);
  assert.equal(shouldOffer([{ time: now - 60_000, error: "netReset" }, { time: now - 1000, status: 504 }], now), true);
  assert.equal(shouldOffer([{ time: now - 200_000, status: 502 }, { time: now - 1000, status: 502 }], now), false, "too far apart");
  assert.equal(shouldOffer([{ time: now - 60_000, status: 503 }], now), false, "an old failure isn't offered later");
  assert.equal(shouldOffer([{ time: now - 1000, status: 404 }, { time: now - 500, status: 404 }], now), false);
  assert.equal(shouldOffer([], now), false);
});

test("fewer protections changes only what's on, and always starts the connections over", () => {
  assert.deepEqual(relaxPlan({ adblock: true, tracking: true, doh: true }).map(item => item.id), ["adblock", "tracking", "dns", "connections"]);
  assert.deepEqual(relaxPlan({ tracking: true }).map(item => item.id), ["tracking", "connections"]);
  assert.deepEqual(relaxPlan().map(item => item.id), ["connections"]);
});

test("a site goes in and out of the DNS exclusion list without touching the others", () => {
  assert.equal(withDomain("", "www.Example.com", true), "example.com");
  assert.equal(withDomain("corp.local, example.com", "example.com", true), "corp.local,example.com");
  assert.equal(withDomain("corp.local,example.com", "example.com", false), "corp.local");
  assert.equal(withDomain("corp.local", "", true), "corp.local");
});

test("a kept change applies to the site and its subdomains", () => {
  const fixes = readFixes(JSON.stringify({ "example.com": { changes: ["adblock"], at: 1 } }));
  assert.equal(fixFor(fixes, "app.example.com").host, "example.com");
  assert.equal(fixFor(fixes, "www.example.com").host, "example.com");
  assert.equal(fixFor(fixes, "example.org"), null);
  assert.deepEqual(readFixes("not json"), {});
  assert.deepEqual(readFixes("[1]"), {});
});

test("the report's page lines say how it answered, what failed and what differs from Chrome", () => {
  const now = 10_000_000;
  const lines = pageLines({
    site: "example.com", now,
    page: { status: 503, protocol: "h3", text: "no healthy upstream" },
    failures: [{ time: now - 5000, type: "document", host: "example.com", status: 503, protocol: "h3", server: "envoy" },
      { time: now - 4000, type: "websocket", host: "ws.example.com", error: "net_reset" }],
    settings: { adblock: { on: true, allowed: false, count: 4 }, doh: 2, cookies: 5, http3: true, h2WebSockets: true, blockedTracking: 3, container: "yes" },
    tried: { time: now - 2000, worked: false, status: 503 },
  });
  assert.deepEqual(lines.slice(0, 3), ["Site: example.com", "Page: answered 503 over HTTP/3", "Page says: “no healthy upstream”"]);
  assert.ok(lines.includes("5s ago: page on example.com → 503 · h3 · server: envoy"));
  assert.ok(lines.includes("4s ago: websocket on ws.example.com → net_reset"));
  assert.ok(lines.includes("uBlock Origin: on (4 blocked here)"));
  assert.ok(lines.includes("DNS over HTTPS: on, with system DNS as fallback"));
  assert.ok(lines.includes("Cookies: Total Cookie Protection"));
  assert.ok(lines.includes("HTTP/3: on; WebSockets over HTTP/2: on"));
  assert.ok(lines.includes("Tried fewer protections 2s ago: still failing (503)"));
  assert.ok(lines.every(line => !line.includes("http")), "no addresses");
});

test("an error page's text is one short line", () => {
  assert.equal(snippet("  Just a   moment…\n\nChecking  "), "Just a moment… Checking");
  assert.equal(snippet("x".repeat(200)).length, 90);
});

test("a failure line without an answer says why it failed", () => {
  assert.equal(failureLine({ time: 0, type: "script", host: "cdn.example.com", error: "unknown_host" }, 120_000), "2 min ago: script on cdn.example.com → unknown_host");
});

test("the page part sits after This Mac, and nothing is added without lines", () => {
  const sections = [{ id: "summary" }, { id: "system" }, { id: "operations" }];
  assert.deepEqual(withPage(sections, { site: "a.com", lines: ["Site: a.com"] }).map(section => section.id), ["summary", "system", "page", "operations"]);
  assert.equal(withPage(sections, { site: "a.com", lines: ["x"] })[2].title, "This page (a.com)");
  assert.deepEqual(withPage(sections, null), sections);
});
