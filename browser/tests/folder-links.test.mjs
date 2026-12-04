import assert from "node:assert/strict";
import test from "node:test";
import { folderLinks, linkCount } from "../overlay/lima/ui/folder-links.sys.mjs";

test("a folder's links copy as a Markdown list and a formatted list, with folders nested by name", () => {
  const folder = { label: "Trip [Dec]", items: [
    { title: "Flights *cheap*", url: "https://example.com/flights?a=1&b=(2)" },
    { label: "Hotels", items: [{ title: "Hotel <One>", url: "https://hotel.example/1" }, { title: "Note", url: "about:lima?note=1" }] },
    { label: "Empty", items: [{ title: "Lima page", url: "about:lima" }] },
    { title: "", url: "https://maps.example/" },
  ] };
  const { markdown, html, count } = folderLinks(folder);
  assert.equal(count, 3);
  assert.equal(markdown, [
    "**Trip \\[Dec\\]**", "",
    "- [Flights \\*cheap\\*](https://example.com/flights?a=1&b=%282%29)",
    "- Hotels",
    "  - [Hotel \\<One\\>](https://hotel.example/1)",
    "- [https://maps.example/](https://maps.example/)",
  ].join("\n"));
  assert.equal(html, '<p><strong>Trip [Dec]</strong></p><ul><li><a href="https://example.com/flights?a=1&amp;b=(2)">Flights *cheap*</a></li>' +
    '<li>Hotels<ul><li><a href="https://hotel.example/1">Hotel &lt;One&gt;</a></li></ul></li><li><a href="https://maps.example/">https://maps.example/</a></li></ul>');
  assert.equal(linkCount({ label: "x", items: [] }), 0);
});

test("shared folder links leave off tracking parameters", () => {
  const { markdown, html } = folderLinks({ label: "Reading", items: [{ title: "Post", url: "https://blog.example/p?utm_medium=email&page=2" }] });
  assert.match(markdown, /\(https:\/\/blog\.example\/p\?page=2\)/);
  assert.ok(!html.includes("utm_medium"));
});
