import assert from "node:assert/strict";
import test from "node:test";
import {
  actuallyRead, addStop, changedParagraphs, excerpt, fingerprint, hash, locate, onSite, pageFeatures, parseList, scrollWorthSnapshot,
  searchTabsText, sensitivePage, siteOf, tidyText,
} from "../overlay/lima/ui/recall.sys.mjs";

const ALL = { read: true, images: true, changes: true, tabsText: true, tabPast: true };

test("Remember what you read never runs in private windows, the vault, excluded or throwaway containers, or excluded sites", () => {
  const url = "https://blog.example.com/postgres-vacuum";
  assert.deepEqual(pageFeatures(ALL, { url, changesEverywhere: true }), { ...ALL });
  for (const [where, reason] of [
    [{ isPrivate: true }, "private"], [{ container: 4, vault: 4 }, "vault"], [{ container: 2, excludedContainers: [2] }, "container"],
    [{ container: 3, throwaway: [3] }, "container"], [{ excludedSites: ["example.com"] }, "site"],
  ]) {
    const got = pageFeatures(ALL, { url, ...where });
    assert.equal(got.reason, reason);
    assert.ok(Object.entries(got).every(([key, value]) => key === "reason" || value === false), `${reason}: ${JSON.stringify(got)}`);
  }
  // Other containers are fine.
  assert.equal(pageFeatures(ALL, { url, container: 5, vault: 4, excludedContainers: [2] }).read, true);
  assert.equal(pageFeatures(ALL, { url: "about:blank" }).read, false);
});

test("Banking, health and sign-in pages are never kept, only searched while open", () => {
  for (const url of ["https://www.chase.com/personal", "https://onlinebanking.example.com/", "https://www.nhs.uk/conditions/flu/",
    "https://patient.example.org/results", "https://example.com/login", "https://accounts.google.com/", "https://www.webmd.com/a",
    "https://example.com/checkout", "https://mail.google.com/mail/u/0/"]) {
    assert.ok(sensitivePage(url), url);
    const got = pageFeatures(ALL, { url, changesEverywhere: true });
    assert.deepEqual([got.read, got.images, got.changes, got.tabPast, got.tabsText], [false, false, false, false, true], url);
  }
  for (const url of ["https://blog.example.com/postgres-vacuum", "https://en.wikipedia.org/wiki/Tomato", "https://news.ycombinator.com/item?id=1"]) {
    assert.ok(!sensitivePage(url), url);
  }
});

test("What changed is shown only on the sites you choose, unless you choose every site", () => {
  const url = "https://news.example.com/today";
  assert.equal(pageFeatures(ALL, { url }).changes, false);
  assert.equal(pageFeatures(ALL, { url, changeSites: ["example.com"] }).changes, true);
  assert.equal(pageFeatures(ALL, { url, changeSites: ["other.org"] }).changes, false);
  assert.equal(pageFeatures(ALL, { url, changesEverywhere: true }).changes, true);
});

test("Sites are cleaned and matched with their subdomains", () => {
  assert.equal(siteOf("https://WWW.Example.com/a"), "example.com");
  assert.equal(siteOf("example.com"), "example.com");
  assert.equal(siteOf("not a site"), "");
  assert.equal(siteOf("localhost"), "localhost");
  assert.equal(siteOf("bad_host!"), "");
  assert.deepEqual(parseList("example.com, https://www.news.org/x\nwiki"), ["example.com", "news.org", "wiki"]);
  // A host without a dot isn't sensitive for that alone.
  assert.ok(!sensitivePage("http://localhost:8080/notes"));
  assert.ok(onSite("https://a.b.example.com/", "example.com"));
  assert.ok(!onSite("https://notexample.com/", "example.com"));
});

test("A page counts as read after 20 seconds on screen, or 10 with a scroll", () => {
  assert.ok(!actuallyRead({ visibleMs: 5_000 }));
  assert.ok(!actuallyRead({ visibleMs: 12_000 }));
  assert.ok(actuallyRead({ visibleMs: 12_000, scrolledViewports: 1.2 }));
  assert.ok(actuallyRead({ visibleMs: 20_000 }));
  assert.ok(actuallyRead({ visibleMs: 2_000, seconds: 2 }));
  assert.equal(tidyText("a  b\r\n\n\n\nc \n d"), "a b\n\nc\nd");
});

test("Paragraph fingerprints find what changed, and say nothing about a different page", () => {
  const before = ["Short byline", "The council met on Tuesday to discuss the new cycle lanes on the high street.",
    "Residents raised concerns about parking and deliveries during the works.", "A decision is expected next month after a consultation."];
  const print = fingerprint(before);
  assert.equal(print.length, 3);
  assert.equal(print[0].h, hash("The council met on Tuesday to discuss the new cycle lanes on the high street."));
  assert.ok(print.every(item => item.t.length <= 80));
  const after = [...before];
  after[3] = "The council approved the lanes on Thursday, and works start in June after a short consultation.";
  assert.deepEqual(changedParagraphs(print, after), [3]);
  // Whitespace alone isn't a change.
  assert.deepEqual(changedParagraphs(print, before.map(text => `  ${text.replace(/ /g, "  ")} `)), []);
  // First visit, or a different article: nothing to underline.
  assert.equal(changedParagraphs([], after), null);
  assert.equal(changedParagraphs(print, ["An entirely different article about gardening in the spring months.",
    "Plant tomatoes once the frost has passed and water them every evening.", "Mulch keeps the soil moist through the summer heat."]), null);
});

test("Search inside open tabs finds the line with every word", () => {
  const tabs = [
    { key: "a", title: "Docs", text: "Intro\nInstall the package with npm.\nConfigure the vacuum threshold for each table here.\nFooter" },
    { key: "b", title: "Recipes", text: "Tomato pasta\nSimmer the sauce for twenty minutes." },
    { key: "c", title: "Empty", text: "" },
  ];
  const found = searchTabsText(tabs, "vacuum threshold");
  assert.deepEqual(found.map(item => [item.key, item.line]), [["a", "Configure the vacuum threshold for each table here."]]);
  assert.deepEqual(searchTabsText(tabs, "sauce").map(item => item.key), ["b"]);
  assert.deepEqual(searchTabsText(tabs, "a"), []);
  assert.deepEqual(searchTabsText(tabs, "vacuum gardening"), []);
  const long = `${"word ".repeat(80)}needle here ${"tail ".repeat(60)}`;
  assert.ok(excerpt(long.trim(), ["needle"]).includes("needle") && excerpt(long.trim(), ["needle"]).length <= 162);
});

test("A passage is found in the page's text whatever its spacing or case", () => {
  const text = "Intro.\n\nConfigure   the VACUUM\nthreshold here. Then more.";
  const [start, end] = locate(text, "configure the vacuum threshold");
  assert.equal(text.slice(start, end).replace(/\s+/g, " "), "Configure the VACUUM threshold");
  assert.equal(locate(text, "not there at all"), null);
});

test("The tab's past keeps a snapshot per screen and a half of scrolling, at most 24", () => {
  assert.ok(!scrollWorthSnapshot(0, 600, 800));
  assert.ok(scrollWorthSnapshot(0, 1300, 800));
  let stops = [];
  for (let i = 0; i < 30; i++) stops = addStop(stops, { id: i, entry: 1, url: "https://a.example/", y: i * 2000 });
  assert.equal(stops.length, 24);
  assert.equal(stops[0].id, 6);
  // The same place again replaces the last stop, keeping its id.
  stops = addStop(stops, { id: 99, entry: 1, url: "https://a.example/", y: 29 * 2000 + 10, form: { id: { q: "x" } } });
  assert.equal(stops.length, 24);
  assert.equal(stops.at(-1).id, 29);
  assert.deepEqual(stops.at(-1).form, { id: { q: "x" } });
});
