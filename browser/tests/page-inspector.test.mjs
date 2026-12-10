import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  accessibilityReport, accessibilityText, addressList, buildHAR, bundleReadme, bundleSize, consoleJSON, consoleText, contrastProblem, contrastRatio,
  crc32, detectTechnology, developerText, effectiveBackground, explain, groupBySite, groupConsole, headingProblems, healthLine, httpVersion,
  looksRandom, markRequests, mergeRequests, otherSites, pageDataJSON, parseColor, readZip, redactHeaders, redactText, redactURL, securityLine,
  storageLine, structuredKinds, tableFileName, talksToLine, weightLine, zipStore, ATTACH_LIMIT, REMOVED,
} from "../overlay/lima/ui/page-inspector.sys.mjs";

const DAY = 24 * 60 * 60 * 1000;

// MARK: Overview (N1)

test("the security line says secure, who issued it and when it expires", () => {
  const now = Date.UTC(2026, 11, 10);
  const line = securityLine({ scheme: "https", issuer: "Let's Encrypt", notAfter: now + 41 * DAY + 3600_000, remembered: "same" }, now);
  assert.equal(line.text, "Secure · Let's Encrypt · expires in 41 days");
  assert.equal(line.tone, "ok");
  assert.equal(line.memory, "Same certificate Lima saw last time");
  assert.equal(securityLine({ scheme: "http" }).tone, "bad");
  assert.match(securityLine({ scheme: "https", mixedActive: true, issuer: "X" }, now).text, /^Partly secure/);
  const changed = securityLine({ scheme: "https", issuer: "Evil CA", change: { title: "Something may be inspecting this connection", tone: "bad" } }, now);
  assert.equal(changed.memory, "Something may be inspecting this connection");
  assert.equal(changed.tone, "bad");
  assert.equal(securityLine({ scheme: "https", issuer: "A", notAfter: now - DAY }, now).text, "Secure · A · expired");
});

test("the overview's other lines read plainly", () => {
  assert.equal(talksToLine({ sites: [{ site: "a.com" }, { site: "b.com" }], trackers: 12 }), "Talks to 2 other sites · 12 trackers blocked");
  assert.equal(talksToLine({}), "Talks only to its own site");
  assert.equal(weightLine({ loadMs: 1234, bytes: 2_400_000, requests: 48, energy: "Low energy use" }), "Loaded in 1.2 s · 2.4 MB · 48 requests · Low energy use");
  assert.equal(healthLine({ failed: 2, scriptErrors: 1 }).text, "2 failed requests · 1 script error");
  assert.equal(healthLine({}).text, "No failed requests or script errors");
  assert.equal(storageLine({ cookies: [{ size: 2000 }, { size: 2100 }], local: [{ size: 3200 }], indexedDB: ["a", "b"], httpCache: { bytes: 1_100_000 }, serviceWorkers: [{}] }),
    "2 cookies (4.1 KB) · Local storage 3.2 KB · 2 databases · Cache 1.1 MB · 1 service worker");
});

// MARK: Network (N2)

test("requests merge timings, the live capture and site health's failures", () => {
  const merged = mergeRequests({
    timings: [{ url: "https://example.com/app.js", type: "script", start: 10, duration: 40, transfer: 1000, size: 3000 },
      { url: "https://cdn.example.net/a.png", type: "img", start: 20, duration: 1800 }],
    captured: [{ url: "https://example.com/app.js", status: 200, protocol: "h2", responseHeaders: [{ name: "Server", value: "nginx" }] },
      { url: "https://api.other.org/v1", type: "fetch", status: 503, start: 30 }],
    failures: [{ host: "api.other.org", type: "fetch", status: 503 }, { host: "ws.example.com", type: "websocket", error: "connection_refused" }],
  });
  assert.equal(merged.length, 4);
  const app = merged.find(entry => entry.url.endsWith("app.js"));
  assert.deepEqual([app.status, app.protocol, app.transfer, app.responseHeaders[0].value], [200, "h2", 1000, "nginx"]);
  assert.equal(merged.filter(entry => entry.site === "api.other.org").length, 1, "an explained failure isn't added twice");
  assert.ok(merged.some(entry => entry.site === "ws.example.com" && entry.error === "connection_refused"));
  const retried = mergeRequests({ timings: [{ url: "https://e.com/flaky", start: 1 }, { url: "https://e.com/flaky", start: 5 }],
    captured: [{ url: "https://e.com/flaky", status: 503 }, { url: "https://e.com/flaky", status: 503 }] });
  assert.deepEqual(retried.map(entry => entry.status), [503, 503], "a retried address is two requests");
});

test("failures, slow requests and repeated 503s are marked; requests group by site", () => {
  const entries = mergeRequests({ timings: [
    { url: "https://example.com/", duration: 100, status: 200 },
    { url: "https://example.com/slow", duration: 2500, status: 200 },
    { url: "https://api.example.org/a", status: 503 },
    { url: "https://api.example.org/b", status: 503 },
    { url: "https://img.cdn.net/x", status: 404 },
  ] });
  const marked = markRequests(entries);
  assert.ok(marked.find(entry => entry.url.endsWith("/slow")).slow);
  assert.ok(marked.filter(entry => entry.repeated503).length === 2);
  assert.ok(marked.find(entry => entry.url.endsWith("/x")).failed);
  const groups = groupBySite(entries, "example.com");
  assert.equal(groups[0].site, "example.com");
  assert.equal(groups[1].site, "api.example.org");
  assert.ok(groups[1].repeated503);
  assert.deepEqual(otherSites(entries, "example.com").map(item => item.site), ["api.example.org", "img.cdn.net"]);
  assert.equal(httpVersion("h2"), "HTTP/2");
  assert.equal(httpVersion("h3"), "HTTP/3");
  assert.equal(httpVersion("http/1.1"), "HTTP/1.1");
});

// MARK: HAR and privacy (N3, N4)

test("HAR 1.2 has a page, entries and timings, without cookies or tokens", () => {
  const har = buildHAR({
    version: "6.3.2",
    page: { url: "https://example.com/?session=abc123", title: "Example", startedDateTime: Date.UTC(2026, 11, 10), onContentLoad: 300, onLoad: 800 },
    entries: [{
      url: "https://example.com/api?access_token=secret-value&page=2", method: "GET", status: 200, protocol: "h2", start: 50, duration: 120, size: 512,
      mime: "application/json", timings: { dns: 5, connect: 10, ssl: 6, send: 1, wait: 90, receive: 14 },
      requestHeaders: [{ name: "Cookie", value: "sid=1" }, { name: "Authorization", value: "Bearer x" }, { name: "Accept", value: "*/*" }],
      responseHeaders: [{ name: "Set-Cookie", value: "sid=2" }, { name: "Content-Type", value: "application/json" }],
    }, { url: "", site: "x.com", status: 503 }],
  });
  const { log } = har;
  assert.equal(log.version, "1.2");
  assert.equal(log.creator.name, "Lima");
  assert.equal(log.pages[0].pageTimings.onLoad, 800);
  assert.equal(log.entries.length, 1, "a failure without an address isn't a HAR entry");
  const [entry] = log.entries;
  assert.equal(entry.startedDateTime, "2026-12-10T00:00:00.050Z");
  assert.equal(entry.request.httpVersion, "HTTP/2");
  assert.equal(entry.response.statusText, "OK");
  assert.match(entry.request.url, new RegExp(`access_token=${REMOVED}&page=2`));
  assert.deepEqual(entry.request.queryString, [{ name: "access_token", value: REMOVED }, { name: "page", value: "2" }]);
  assert.deepEqual(entry.request.headers.map(header => header.name), ["Accept"]);
  assert.deepEqual(entry.response.headers.map(header => header.name), ["Content-Type"]);
  assert.deepEqual(entry.request.cookies, []);
  assert.equal(entry.time, 120, "ssl is part of connect in HAR");
  for (const key of ["blocked", "dns", "connect", "send", "wait", "receive", "ssl"]) assert.equal(typeof entry.timings[key], "number");
  assert.ok(!JSON.stringify(har).includes("secret-value"));
  assert.ok(!JSON.stringify(har).includes("Bearer"));
  const full = buildHAR({ entries: [{ url: "https://e.com/?token=t", requestHeaders: [{ name: "Cookie", value: "a=1; b=2" }] }], includeSensitive: true });
  assert.deepEqual(full.log.entries[0].request.cookies, [{ name: "a", value: "1" }, { name: "b", value: "2" }]);
  assert.match(full.log.entries[0].request.url, /token=t/);
});

test("redaction takes out known token names and long random-looking values", () => {
  assert.equal(redactURL("https://e.com/cb?code=abc&state=xyz&lang=en"), `https://e.com/cb?code=${REMOVED}&state=${REMOVED}&lang=en`);
  assert.equal(redactURL("https://e.com/p?id=42&ref=newsletter"), "https://e.com/p?id=42&ref=newsletter", "ordinary values stay");
  assert.match(redactURL("https://e.com/x?u=9f8a7c6b5d4e3f2a1b0c9d8e7f6a5b4c"), new RegExp(`u=${REMOVED}`));
  assert.match(redactURL("https://e.com/x?v=aB3dE5fG7hJ9kL1mN3pQ5rS7"), new RegExp(`v=${REMOVED}`));
  assert.match(redactURL("https://user:pw@e.com/"), /^https:\/\/e\.com\/$/);
  assert.match(redactURL("https://e.com/#access_token=abc&x=1"), new RegExp(`#access_token=${REMOVED}&x=1`));
  assert.match(redactURL("https://e.com/magic/aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z/login"), new RegExp(`/magic/${REMOVED}/login`));
  assert.equal(redactURL("https://e.com/2026/12/10/open-source-browser-for-mac"), "https://e.com/2026/12/10/open-source-browser-for-mac");
  assert.ok(looksRandom("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc"));
  assert.ok(!looksRandom("hello-world-this-is-a-slug"));
  assert.ok(!looksRandom("short"));
  assert.deepEqual(redactHeaders([{ name: "Set-Cookie", value: "a" }, { name: "Referer", value: "https://e.com/?token=1" }]),
    [{ name: "Referer", value: `https://e.com/?token=${REMOVED}` }]);
  assert.equal(redactHeaders([{ name: "Cookie", value: "a" }], { include: true }).length, 1);
  assert.equal(redactText("Failed https://e.com/a?sig=zzz with Bearer abc.def and password=hunter22"),
    `Failed https://e.com/a?sig=${REMOVED} with Bearer REMOVED and password=REMOVED`);
});

// MARK: Console (N2)

test("the explanation table names common errors in plain words", () => {
  assert.equal(explain("Content-Security-Policy: The page's settings blocked the loading of a resource at inline (\"script-src\").").id, "csp");
  assert.equal(explain("Blocked loading mixed active content \"http://e.com/a.js\"").id, "mixed");
  assert.equal(explain("Cross-Origin Request Blocked: The Same Origin Policy disallows reading the remote resource at https://api.e.com/").id, "cors");
  assert.equal(explain("Loading module from \"https://e.com/m.js\" was blocked because of a disallowed MIME type (\"text/html\").").id, "module404");
  assert.equal(explain("Uncaught DOMException: QuotaExceededError: The quota has been exceeded.").id, "quota");
  assert.equal(explain("Uncaught ReferenceError: foo is not defined").id, "undefined");
  assert.equal(explain("Something else entirely"), null);
  for (const id of ["csp", "mixed", "cors", "module404", "quota"]) {
    const entry = explain({ csp: "CSP", mixed: "mixed content", cors: "CORS", module404: "Failed to load module script", quota: "QuotaExceededError" }[id]);
    assert.ok(entry.title && entry.plain && entry.fix, `${id} has words`);
  }
});

test("console errors and warnings are grouped, counted and copied for a developer", () => {
  const groups = groupConsole([
    { level: "warn", text: "Cookie “x” has been rejected", source: "https://e.com/", time: 1 },
    { level: "error", text: "Uncaught TypeError: a is null", source: "https://e.com/app.js?token=abc", line: 3, time: 2 },
    { level: "error", text: "Uncaught TypeError: a is null", source: "https://e.com/app.js?token=abc", line: 3, time: 5 },
    { level: "log", text: "hello", time: 3 },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].level, "error");
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].explanation.id, "null");
  const text = developerText(groups[0], { url: "https://e.com/?session=1" });
  assert.match(text, /^\[error\] Uncaught TypeError: a is null/);
  assert.match(text, /at https:\/\/e\.com\/app\.js\?token=REMOVED:3/);
  assert.match(text, /seen 2 times/);
  assert.match(text, /page: https:\/\/e\.com\/\?session=REMOVED/);
  assert.match(consoleText(groups), /\[warn\] Cookie/);
  const json = consoleJSON(groups, { url: "https://e.com/" });
  assert.equal(json.messages.length, 2);
  assert.equal(json.messages[0].count, 2);
  assert.equal(consoleText([]), "No errors or warnings.\n");
});

// MARK: Technology (N2)

test("framework detection reads globals, markers, scripts, the generator and headers", () => {
  const tech = detectTechnology({
    headers: [{ name: "Server", value: "cloudflare" }, { name: "CF-RAY", value: "abc" }, { name: "X-Powered-By", value: "Next.js" }, { name: "alt-svc", value: "h3=\":443\"" }],
    protocol: "h2", globals: ["React", "jQuery"], versions: { React: "18.3.1", jQuery: "3.7.1" },
    markers: ["#__next"], scripts: ["https://www.googletagmanager.com/gtm.js?id=GTM-1"], generator: "WordPress 6.4",
  });
  const names = tech.frameworks.map(item => item.name);
  for (const name of ["React", "Next.js", "jQuery", "WordPress", "Google Tag Manager"]) assert.ok(names.includes(name), name);
  assert.equal(tech.frameworks.find(item => item.name === "React").version, "18.3.1");
  assert.equal(tech.server, "cloudflare");
  assert.deepEqual(tech.cdn, ["Cloudflare"]);
  assert.equal(tech.http, "HTTP/2");
  assert.equal(tech.altSvc, "Offers HTTP/3");
  assert.deepEqual(detectTechnology({}).frameworks, []);
  assert.deepEqual(detectTechnology({ headers: { "x-vercel-id": "1", "x-amz-cf-id": "2" } }).cdn, ["Amazon CloudFront", "Vercel"]);
});

// MARK: Page data (N2, N3)

test("structured data is recognised as an article, product, recipe or event", () => {
  const kinds = structuredKinds({
    jsonld: [{ "@context": "https://schema.org", "@graph": [
      { "@type": "NewsArticle", headline: "Big news", author: { "@type": "Person", name: "Ada" }, datePublished: "2026-12-01" },
      { "@type": "Product", name: "Kettle", brand: { name: "Acme" }, offers: { price: "29.99", priceCurrency: "USD", availability: "https://schema.org/InStock" } },
      { "@type": ["MusicEvent"], name: "Concert", startDate: "2027-01-02", location: { name: "Hall" } },
    ] }],
    recipe: { title: "Pancakes", ingredients: [1, 2, 3], servings: 4 },
  });
  assert.deepEqual(kinds.map(item => item.kind), ["article", "product", "event", "recipe"]);
  assert.deepEqual(kinds[0].details, [["Author", "Ada"], ["Published", "2026-12-01"]]);
  assert.deepEqual(kinds[1].details.find(([label]) => label === "Price"), ["Price", "29.99 USD"]);
  assert.deepEqual(kinds[1].details.find(([label]) => label === "Availability"), ["Availability", "InStock"]);
  assert.equal(structuredKinds({ og: { "og:type": "article", "og:title": "OG story" } })[0].title, "OG story");
  assert.deepEqual(structuredKinds({}), []);
});

test("page data, link lists and table names export without tokens", () => {
  const data = pageDataJSON({ url: "https://e.com/?token=1", title: "T", links: [{ href: "https://e.com/a?sid=2", text: "A" }], images: [{ src: "https://e.com/i.png" }],
    tables: [{ caption: "Prices 2026", rows: [["a", "b"]] }], og: { "og:type": "article", "og:title": "T" } });
  assert.match(data.url, /token=REMOVED/);
  assert.match(data.links[0].href, /sid=REMOVED/);
  assert.equal(data.recognised[0].kind, "article");
  assert.equal(addressList([{ href: "https://a.com/" }, { href: "https://a.com/" }, { href: "https://b.com/" }], "href"), "https://a.com/\nhttps://b.com/\n");
  assert.equal(tableFileName({ caption: "Prices 2026!" }, 1), "table-2-prices-2026.csv");
  assert.equal(tableFileName({}, 0), "table-1.csv");
});

// MARK: Accessibility (N3)

test("contrast uses computed colours composited over their backgrounds", () => {
  assert.deepEqual(parseColor("rgba(0, 0, 0, 0.5)"), { r: 0, g: 0, b: 0, a: 0.5 });
  assert.deepEqual(parseColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.equal(Math.round(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })), 21);
  assert.deepEqual(effectiveBackground(["rgba(0, 0, 0, 0)", "rgb(0, 0, 0)"]), { r: 0, g: 0, b: 0, a: 1 });
  const grey = contrastProblem({ text: "faint", color: "rgb(170, 170, 170)", backgrounds: ["rgb(255, 255, 255)"], size: 16, weight: 400 });
  assert.equal(grey.needed, 4.5);
  assert.ok(grey.ratio < 4.5);
  assert.equal(contrastProblem({ text: "big", color: "rgb(130, 130, 130)", backgrounds: [], size: 32, weight: 400 }), null, "large text needs only 3:1");
  assert.equal(contrastProblem({ text: "ok", color: "rgb(20, 20, 20)", backgrounds: ["#fff"], size: 14 }), null);
  assert.equal(contrastProblem({ text: "over a photo", color: "#fff", backgrounds: [], image: true }), null);
});

test("the accessibility summary finds missing alt text, headings and unlabeled fields", () => {
  assert.deepEqual(headingProblems([{ level: 2, text: "A" }, { level: 4, text: "B" }]),
    ["There's no top-level heading (H1).", "\"B\" jumps from H2 to H4."]);
  assert.match(headingProblems([])[0], /no headings/);
  assert.match(headingProblems([{ level: 1, text: "a" }, { level: 1, text: "b" }])[0], /2 top-level headings/);
  const report = accessibilityReport({
    images: [{ src: "a.png", alt: null }, { src: "b.png", alt: "" }, { src: "c.png", alt: null, decorative: true }, { src: "d.png", alt: "Dog" }],
    samples: [{ text: "faint", color: "#bbb", backgrounds: ["#fff"], size: 14 }],
    headings: [{ level: 1, text: "Title" }, { level: 3, text: "Skip" }],
    fields: [{ type: "email", name: "email", labelled: false, placeholder: "Email" }, { type: "text", name: "q", labelled: true }],
    lang: "en",
  });
  assert.deepEqual(report.missingAlt, ["a.png"]);
  assert.equal(report.contrast.length, 1);
  assert.equal(report.unlabeled.length, 1);
  assert.ok(report.unlabeled[0].placeholderOnly);
  assert.deepEqual(report.lines.slice(0, 2), ["1 image without alt text", "1 piece of text with low contrast"]);
  const text = accessibilityText(report, { url: "https://e.com/?token=x" });
  assert.match(text, /Images without alt text:\n {2}a\.png/);
  assert.match(text, /email "email" \(placeholder only\)/);
  assert.match(text, /token=REMOVED/);
  assert.equal(accessibilityReport({ lang: "" }).counts.noLanguage, 1);
});

// MARK: Zip (N4)

test("the store-only zip writer makes a zip that reads back and that unzip accepts", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const files = [{ name: "README.txt", data: "hello" }, { name: "network.har", data: JSON.stringify({ log: {} }) }, { name: "pictures/é.png", data: new Uint8Array([137, 80, 78, 71]) }];
  const zip = zipStore(files, new Date(2026, 11, 10, 12, 30));
  const back = readZip(zip);
  assert.deepEqual(back.map(file => file.name), ["README.txt", "network.har", "pictures/é.png"]);
  assert.equal(new TextDecoder().decode(back[0].data), "hello");
  assert.ok(Math.abs(bundleSize(files.map(file => ({ ...file, size: undefined }))) - zip.length) < 8);
  const folder = mkdtempSync(join(tmpdir(), "lima-zip-"));
  try {
    const path = join(folder, "bundle.zip");
    writeFileSync(path, zip);
    const listing = execFileSync("unzip", ["-t", path], { encoding: "utf8" });
    assert.match(listing, /No errors detected/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
  assert.ok(ATTACH_LIMIT * 4 / 3 < 1_500_000);
  const readme = bundleReadme({ site: "e.com", parts: [{ name: "a.txt", data: "x", label: "A" }] });
  assert.match(readme, /a\.txt {2}1 B {2}A/);
  assert.match(readme, /sign-in headers .* were removed/);
});
