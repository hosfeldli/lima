// The site panel's words: the connection, the lime button's mark and label,
// permission rows and uBlock Origin's line.
import assert from "node:assert/strict";
import test from "node:test";
import { adsWords, buttonState, connectionWords, displayHost, inUseKinds, permissionWords, sortPermissions }
  from "../overlay/lima/ui/site-panel.sys.mjs";

test("the connection is said in plain words", () => {
  assert.equal(connectionWords({ scheme: "https", secure: true, issuer: "Let's Encrypt" }).detail, "Encrypted · verified by Let's Encrypt");
  assert.deepEqual(
    [connectionWords({ scheme: "https", secure: true }).kind, connectionWords({ scheme: "https", secure: true }).tone], ["secure", "ok"]);
  const http = connectionWords({ scheme: "http" });
  assert.equal(http.title, "Not secure");
  assert.equal(http.tone, "caution");
  assert.equal(connectionWords({ scheme: "http", trustworthy: true }).kind, "local");
  assert.equal(connectionWords({ scheme: "https", secure: true, overridden: true }).tone, "bad");
  assert.equal(connectionWords({ scheme: "https", certError: true }).tone, "bad");
  assert.equal(connectionWords({ scheme: "https", secure: true, mixedActive: true }).kind, "partly");
  assert.equal(connectionWords({ scheme: "about", isLima: true }).kind, "lima");
  assert.equal(connectionWords({ scheme: "file" }).kind, "file");
  assert.equal(connectionWords({ scheme: "about" }).kind, "internal");
});

test("a certificate change outranks a secure connection", () => {
  const caution = connectionWords({ scheme: "https", secure: true, certChange: { tone: "caution", title: "This site's certificate changed unexpectedly" } });
  assert.equal(caution.kind, "changed");
  assert.equal(caution.title, "Certificate changed");
  assert.equal(caution.tone, "caution");
  const bad = connectionWords({ scheme: "https", secure: true, certChange: { tone: "bad", title: "Something may be inspecting this connection" } });
  assert.equal(bad.tone, "bad");
  assert.match(bad.title, /Not secure/);
});

test("the button marks the most urgent thing and says everything", () => {
  const secure = connectionWords({ scheme: "https", secure: true });
  assert.deepEqual(buttonState({ host: "example.com", connection: secure }), { mark: null, label: "Site controls for example.com" });
  const http = connectionWords({ scheme: "http" });
  assert.deepEqual(buttonState({ host: "example.com", connection: http }), { mark: "caution", label: "Site controls for example.com · Not secure" });
  const bad = connectionWords({ scheme: "https", certError: true });
  assert.equal(buttonState({ connection: bad }).mark, "bad");
  const using = buttonState({ host: "meet.example", connection: http, inUse: ["camera", "microphone"] });
  assert.equal(using.mark, "in-use");
  assert.equal(using.label, "Site controls for meet.example · Not secure · Camera in use · Microphone in use");
  assert.equal(buttonState({ connection: connectionWords({ scheme: "http", trustworthy: true }) }).mark, null);
});

test("devices in use come from Gecko's sharing state", () => {
  assert.deepEqual(inUseKinds({ webRTC: { camera: 1, microphone: 0, screen: "Screen" }, geo: true }), ["camera", "screen", "geo"]);
  assert.deepEqual(inUseKinds(undefined), []);
  assert.deepEqual(inUseKinds({}), []);
});

test("permission rows say their state", () => {
  assert.deepEqual(permissionWords({ id: "camera", state: "allow" }), { label: "Camera", detail: "Allowed", on: true });
  assert.deepEqual(permissionWords({ id: "geo", state: "block" }), { label: "Location", detail: "Blocked", on: false });
  assert.equal(permissionWords({ id: "microphone", state: "allow", sharing: true }).detail, "In use now");
  assert.equal(permissionWords({ id: "popup", state: "allow", temporary: true }).detail, "Allowed until you close the tab");
  assert.equal(permissionWords({ id: "open-protocol-handler", state: "allow" }).label, "Open protocol handler");
  assert.deepEqual(sortPermissions([{ id: "popup" }, { id: "zzz" }, { id: "camera" }, { id: "geo" }]).map(row => row.id), ["camera", "geo", "popup", "zzz"]);
});

test("uBlock Origin's line", () => {
  assert.equal(adsWords({ applies: false }), null);
  assert.equal(adsWords(null), null);
  assert.deepEqual(adsWords({ applies: true, count: 14, countText: "14" }), { detail: "Blocked 14 on this page", off: false });
  assert.deepEqual(adsWords({ applies: true, count: 0 }), { detail: "Nothing blocked on this page", off: false });
  assert.equal(adsWords({ applies: true, off: true }).off, true);
});

test("hosts drop www.", () => {
  assert.equal(displayHost("www.example.com"), "example.com");
  assert.equal(displayHost("127.0.0.1:8080"), "127.0.0.1:8080");
  assert.equal(displayHost(undefined), "");
});

// The lime glyph's rind (--lima-signal-ink) keeps 3:1 against the address
// field and the toolbar in light and dark (WCAG 1.4.11).
test("the lime button's glyph meets 3:1 in light and dark", async () => {
  const { readFileSync } = await import("node:fs");
  const theme = readFileSync(new URL("../overlay/lima/ui/theme.css", import.meta.url), "utf8");
  const tokens = block => Object.fromEntries([...block.matchAll(/(--lima-[a-z0-9-]+):\s*(#[0-9a-fA-F]{6});/g)].map(([, name, value]) => [name, value]));
  const [lightPart, darkPart] = theme.split('[lima-theme="dark"], [lima-theme="dark"] {');
  const light = tokens(lightPart);
  const dark = { ...light, ...tokens(darkPart.split("}")[0]) };
  const lum = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const sheet = readFileSync(new URL("../overlay/lima/site-panel.css", import.meta.url), "utf8");
  assert.match(sheet, /--lima-site-rind: var\(--lima-signal-ink\)/);
  for (const [name, palette] of [["light", light], ["dark", dark]]) {
    for (const ground of ["--lima-bg", "--lima-sidebar", "--lima-surface", "--lima-elevated"]) {
      assert.ok(ratio(palette["--lima-signal-ink"], palette[ground]) >= 3, `${name} rind on ${ground}: ${ratio(palette["--lima-signal-ink"], palette[ground]).toFixed(2)}`);
    }
  }
});
