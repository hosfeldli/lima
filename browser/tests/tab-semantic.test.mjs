import assert from "node:assert/strict";
import test from "node:test";
import { categorize } from "../overlay/lima/ui/tab-categories.sys.mjs";
import { clusterName, gatherLoose, similarityFrom, similarityText, titleWords, wordOverlap } from "../overlay/lima/ui/tab-semantic.sys.mjs";

const tab = (id, url, title) => ({ id, url, title, temporary: true, lastAccessed: 0 });

test("a tab's words leave out its site's name and filler", () => {
  assert.deepEqual([...titleWords(tab("a", "https://www.theverge.com/x", "The new browser war | The Verge")).values()], ["browser", "war"]);
  assert.equal(similarityText(tab("a", "https://www.nytimes.com/2026/12/01/technology/browsers.html", "The Browser Is Back - The New York Times")),
    "Browser Back. New York Times. technology browser");
  assert.ok(wordOverlap(tab("a", "https://a.com/", "Lisbon travel guide"), tab("b", "https://b.com/", "Cheap flights to Lisbon")) > 0.3);
  assert.equal(wordOverlap(tab("a", "https://a.com/", "Soup"), tab("b", "https://b.com/", "Bread")), 0);
});

test("similarity reads the model's scores in row order and adds shared words", () => {
  const tabs = [tab("a", "https://a.com/", "One"), tab("b", "https://b.com/", "Two"), tab("c", "https://c.com/", "Three")];
  const similar = similarityFrom(tabs, { ids: ["a", "b", "c"], scores: [0.1, 0.2, 0.3] });
  assert.equal(similar("a", "b"), 0.1);
  assert.equal(similar("c", "a"), 0.2);
  assert.equal(similar("b", "c"), 0.3);
  assert.equal(similar("a", "a"), 1);
  // Without the model, only shared words count.
  assert.equal(similarityFrom(tabs)("a", "b"), 0);
});

test("loose tabs join the group they're like, gather with each other, or stay loose", () => {
  const groups = [{ label: "Shopping", list: [tab("s1", "https://amazon.com/1", "AirPods Pro"), tab("s2", "https://bestbuy.com/2", "AirPods Pro - Best Buy")] }];
  const loose = [tab("m", "https://apple.com/macbook", "MacBook Pro - Apple"), tab("r", "https://reddit.com/r/1", "Best browser? : r/MacOS"),
    tab("b", "https://blog.dev/why", "Why I switched browsers"), tab("x", "https://odd.example/", "Something else entirely")];
  const pairs = { "m|s1": 0.5, "m|s2": 0.45, "r|b": 0.4 };
  const similar = (a, b) => a === b ? 1 : pairs[`${a}|${b}`] ?? pairs[`${b}|${a}`] ?? 0;
  const made = gatherLoose(groups, loose, similar);
  assert.deepEqual(groups[0].list.map(item => item.id), ["s1", "s2", "m"]);
  assert.deepEqual(made.map(group => [group.label, group.list.map(item => item.id)]), [["Browsers", ["r", "b"]]]);
});

test("a gathered group is named from its titles, else its sites", () => {
  assert.equal(clusterName([tab("a", "https://a.com/", "Lisbon travel guide"), tab("b", "https://b.com/", "Cheap flights to Lisbon")]), "Lisbon");
  assert.equal(clusterName([tab("a", "https://www.reddit.com/1", "Hmm"), tab("b", "https://blog.someone.dev/", "Okay")]), "Reddit & Someone Blog");
  assert.equal(clusterName([tab("a", "https://a.com/", "Cheap flights from San Francisco to Lisbon"), tab("b", "https://b.com/", "San Francisco weather forecast")]), "San Francisco");
  assert.equal(clusterName([tab("a", "https://www.imdb.com/x", "Dune: Part Two (2024) - IMDb"), tab("b", "https://letterboxd.com/y", "Dune: Part Two review")]), "Dune");
});

test("categorize keeps its groups and adds the meaning pass only when asked", () => {
  const tabs = [tab("a", "https://github.com/x", "x"), tab("b", "https://gitlab.com/y", "y"),
    tab("c", "https://lisbon.example/", "Lisbon travel guide"), tab("d", "https://flights.example/", "Cheap flights to Lisbon")];
  assert.deepEqual(categorize(tabs).map(([label, list]) => [label, list.map(item => item.id)]), [["Development", ["a", "b"]]]);
  const withMeaning = categorize(tabs, new Set(), { similar: similarityFrom(tabs) });
  assert.deepEqual(withMeaning.map(([label, list]) => [label, list.map(item => item.id)]), [["Development", ["a", "b"]], ["Lisbon", ["c", "d"]]]);
});

test("pages that haven't loaded aren't alike for being called New Tab", () => {
  const text = similarityText({ url: "https://lonely.example/", title: "New Tab" });
  assert.ok(!/new tab/i.test(text), text);
  assert.ok(text.length > 0);
});
