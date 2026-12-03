import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES, categorize, categoryOf } from "../overlay/lima/ui/tab-categories.sys.mjs";
import { LIMA_PAGES, limaPage, limaPageGroups } from "../overlay/lima/ui/lima-pages.sys.mjs";
import { FAST_MS, IDLE_MS, LONG_MS, STEADY_MS, blendAmount, readStrip, sampleDelay, stripChanged, surfaceTone } from "../overlay/lima/ui/web-surface.sys.mjs";

test("a page's category comes from its site, and its part of the site", () => {
  for (const [url, category] of [
    ["https://www.amazon.com/dp/1", "Shopping"], ["https://www.amazon.co.uk/dp/1", "Shopping"], ["https://console.aws.amazon.com/", "Development"],
    ["https://music.youtube.com/", "Watch & listen"], ["https://youtu.be/x", "Watch & listen"], ["https://mail.google.com/", "Work"],
    ["https://news.ycombinator.com/", "News"], ["https://cooking.nytimes.com/r", "Food"], ["https://www.nytimes.com/", "News"],
    ["https://en.wikipedia.org/wiki/A", "Reference"], ["https://x.com/a", "Social"], ["https://www.netflix.com/", "Watch & listen"],
    ["http://localhost:3000/", "Development"], ["http://127.0.0.1:8080/", "Development"], ["about:lima?note=1", "Notes"],
    ["about:lima?chat=1", "Chats"], ["about:lima?view=tools", "Lima"], ["https://example.com/", null], ["https://notamazon.com/", null],
    ["https://amazon.example.com/", null], ["about:blank", null], ["file:///etc/hosts", null], ["nonsense", null],
  ]) {
    assert.equal(categoryOf(url), category, url);
    if (category) assert.ok(CATEGORIES.includes(category));
  }
});

test("only loose tabs are sorted when at least two are related; moving one loses nothing, so busy tabs move too", () => {
  const tab = (id, url, extra = {}) => ({ id, url, temporary: true, ...extra });
  const sorted = categorize([
    tab("note", "about:lima?note=1"), tab("hub", "https://github.com/a"), tab("shop1", "https://etsy.com/a"), tab("shop2", "https://ebay.com/b"),
    tab("saved", "https://etsy.com/c", { temporary: false }), tab("mine", "https://etsy.com/d", { grouped: true }),
    tab("download", "https://etsy.com/e", { downloading: true }), tab("other", "https://example.com/"),
    tab("d1", "https://unlisted.example/a"), tab("d2", "https://unlisted.example/b"),
    tab("form", "https://ebay.com/new", { unsavedInput: true }),
  ]);
  assert.deepEqual(sorted.map(([name, tabs]) => [name, tabs.map(item => item.id)]),
    [["Shopping", ["shop1", "shop2", "download", "form"]], ["Unlisted", ["d1", "d2"]]]);
});

test("a group from one site takes the site's own name", () => {
  const tab = (id, url, title = url) => ({ id, url, title, temporary: true });
  const names = list => categorize(list).map(([name, tabs]) => [name, tabs.map(item => item.id)]);
  assert.deepEqual(names([tab("w1", "https://en.wikipedia.org/wiki/A"), tab("w2", "https://en.wikipedia.org/wiki/B")]), [["Wikipedia", ["w1", "w2"]]]);
  assert.deepEqual(names([tab("s1", "https://smittenkitchen.com/a", "Soup | smitten kitchen"), tab("s2", "https://smittenkitchen.com/b", "Bread | smitten kitchen")]),
    [["Smitten Kitchen", ["s1", "s2"]]]);
  // Mixed sites of one kind keep the kind's name.
  assert.deepEqual(names([tab("g", "https://github.com/a"), tab("o", "https://stackoverflow.com/q/1"), tab("w", "https://en.wikipedia.org/wiki/A")]),
    [["Development", ["g", "o"]]]);
  // A generic title ending never names a group.
  assert.deepEqual(names([tab("h1", "https://acme.example/a", "One - Home"), tab("h2", "https://acme.example/b", "Two - Home")]), [["Acme", ["h1", "h2"]]]);
  // The tab you're on, or one playing, can join a group; one you arranged can't.
  assert.deepEqual(names([tab("n1", "https://www.nytimes.com/a"), { ...tab("n2", "https://www.bbc.com/b"), selected: true, playing: true },
    { ...tab("n3", "https://www.cnn.com/c"), arranged: true }]), [["News", ["n1", "n2"]]]);
});

test("every Lima page is listed once and belongs to one place", () => {
  const views = LIMA_PAGES.flatMap(page => [page.id, ...(page.also ?? [])]);
  assert.equal(new Set(views).size, views.length);
  assert.equal(limaPage("notes-help").id, "notes");
  assert.equal(limaPage("context"), null);
  assert.equal(limaPage("assistant"), null);
  assert.equal(limaPage(null), null);
  assert.deepEqual(limaPageGroups().flatMap(([, pages]) => pages), LIMA_PAGES);
});

test("the toolbar samples quickly only while the page moves", () => {
  const moving = { activeSince: 0, activeUntil: 1000 };
  assert.equal(sampleDelay({ now: 500, ...moving }), FAST_MS);
  assert.equal(sampleDelay({ now: 1000, ...moving }), IDLE_MS);
  assert.equal(sampleDelay({ now: 500, ...moving, focused: false }), IDLE_MS);
  assert.equal(sampleDelay({ now: LONG_MS + 1, activeSince: 0, activeUntil: LONG_MS + 500 }), STEADY_MS);
});

test("easing depends on time, not frame rate, and ink doesn't flicker near the middle", () => {
  const twice = 1 - (1 - blendAmount(8)) ** 2;
  assert.ok(Math.abs(twice - blendAmount(16)) < 1e-9);
  assert.equal(blendAmount(0), 0);
  let tone = surfaceTone(130, "");
  const seen = new Set();
  for (const luma of [138, 142, 139, 145, 136]) seen.add(tone = surfaceTone(luma, tone));
  assert.equal(seen.size, 1);
  assert.equal(surfaceTone(200, "dark"), "light");
  assert.equal(surfaceTone(60, "light"), "dark");
});

test("a strip counts as changed only when its colours really differ", () => {
  const strip = value => readStrip(new Uint8ClampedArray(320).fill(value));
  assert.ok(stripChanged(null, strip(10).marks));
  assert.equal(stripChanged(strip(10).marks, strip(11).marks), false);
  assert.ok(stripChanged(strip(10).marks, strip(20).marks));
  assert.ok(Math.abs(strip(200).luma - 200) < 1e-6);
});
