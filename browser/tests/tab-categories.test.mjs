import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES, categorize, categoryOf } from "../overlay/lima/ui/tab-categories.sys.mjs";
import { LIMA_PAGES, limaPage, limaPageGroups } from "../overlay/lima/ui/lima-pages.sys.mjs";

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

test("only eligible loose tabs are sorted when at least two are related", () => {
  const tab = (id, url, extra = {}) => ({ id, url, temporary: true, ...extra });
  const sorted = categorize([
    tab("note", "about:lima?note=1"), tab("hub", "https://github.com/a"), tab("shop1", "https://etsy.com/a"), tab("shop2", "https://ebay.com/b"),
    tab("saved", "https://etsy.com/c", { temporary: false }), tab("mine", "https://etsy.com/d", { grouped: true }),
    tab("download", "https://etsy.com/e", { downloading: true }), tab("other", "https://example.com/"),
    tab("d1", "https://unlisted.example/a"), tab("d2", "https://unlisted.example/b"),
    tab("form", "https://ebay.com/new", { unsavedInput: true }),
  ]);
  assert.deepEqual(sorted.map(([name, tabs]) => [name, tabs.map(item => item.id)]),
    [["Shopping", ["shop1", "shop2"]], ["Example Unlisted", ["d1", "d2"]]]);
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

