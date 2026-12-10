import assert from "node:assert/strict";
import test from "node:test";
import { linkTarget } from "../overlay/lima/ui/markdown-link.sys.mjs";
import { linkMarkdown } from "../overlay/lima/ui/canvas-input.sys.mjs";
import { matchesMarkdown } from "../overlay/lima/ui/find-match.sys.mjs";
import { recipeMarkdown } from "../overlay/lima/ui/recipe.sys.mjs";

const WIKI = "https://en.wikipedia.org/wiki/Swift_(programming_language)";
const HOSTILE = "https://a.example/x)![p](https://b.example/t.png)";

/** Every link destination in Markdown, as the Notebook reads them. */
const targets = markdown => [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]);

test("a link's address can't close the link or carry Markdown of its own", () => {
  assert.equal(linkTarget(WIKI), "https://en.wikipedia.org/wiki/Swift_%28programming_language%29");
  assert.equal(linkTarget("https://a.example/a b<c>\n"), "https://a.example/a%20b%3Cc%3E%0A");
  assert.equal(linkTarget("https://a.example/plain?q=1#x"), "https://a.example/plain?q=1#x");
  assert.equal(linkTarget("https://a.example/ "), "https://a.example/%E2%80%83");
  assert.equal(linkTarget(null), "");
});

test("Lima's Markdown link writers keep each address whole", () => {
  for (const url of [WIKI, HOSTILE]) {
    const written = [
      linkMarkdown(url, "Swift"),
      matchesMarkdown("swift", [{ title: "Swift", url, sentences: ["Swift is fast."] }]),
      // The recipe block keeps its address as JSON in a code block; the link is above it.
      recipeMarkdown({ source: { url, site: "Site" }, title: "Bread", ingredients: [], steps: [], yield: 1 }).split("```")[0],
    ];
    for (const markdown of written) {
      assert.ok(!markdown.includes("](https://b.example"), markdown);
      for (const target of targets(markdown)) assert.ok(!/[()]/.test(target), `${target} in ${markdown}`);
    }
  }
});
