/* The share sheet's rules: what each way of sharing carries and says.
 *
 *   node --test browser/tests/note-share.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { IMAGE_LIMIT_MS, LATE, LINK_LIMIT, SHARE_LIMIT_MS, fileMarkdown, leftOutLine, linkMarkdown, linkPayload, shareBlocked, shareParts, within } from "../overlay/lima/ui/note-share.sys.mjs";

const NOTE = [
  "# Trip",
  "![Map|50%](lima-attachment:aaaa)",
  "Some text.",
  "![](lima-attachment:bbbb)",
  "![Receipt](lima-attachment:cccc.pdf)",
  "::embed https://example.com/page",
  "::embed http://localhost:3000/",
].join("\n");

test("a note's images, attached PDFs and embeds are found", () => {
  const parts = shareParts(NOTE);
  assert.deepEqual(parts.images.map(image => image.id), ["aaaa", "bbbb"]);
  assert.equal(parts.files, 1);
  assert.deepEqual(parts.embeds, ["https://example.com/page", "http://localhost:3000/"]);
});

test("a link carries the images that fit and marks the rest", () => {
  const markdown = linkMarkdown(NOTE, new Set(["aaaa"]));
  assert.match(markdown, /!\[Map\|50%\]\(lima-shared:aaaa\)/);
  assert.match(markdown, /!\[\]\(omitted\)/);
  assert.match(markdown, /\[Embedded page: https:\/\/example\.com\/page\]\(https:\/\/example\.com\/page\)/);
  assert.match(markdown, /\[Embedded preview left out\]/, "a local preview can't be opened by anyone else");
  assert.doesNotMatch(markdown, /lima-attachment:(aaaa|bbbb)\)/);
  assert.deepEqual(linkPayload({ title: "", markdown: "x" }), { v: 1, t: "Untitled", m: "x" }, "no images: the old shape");
  assert.deepEqual(linkPayload({ title: "T", markdown: "x", images: { aaaa: "data:image/jpeg;base64,AA" } }).i, { aaaa: "data:image/jpeg;base64,AA" });
  assert.ok(LINK_LIMIT >= 30000 && LINK_LIMIT <= 64000);
});

test("files keep every image", () => {
  const markdown = fileMarkdown(NOTE, new Map([["aaaa", "data:image/png;base64,AA"], ["bbbb", "data:image/png;base64,BB"]]));
  assert.match(markdown, /!\[Map\|50%\]\(data:image\/png;base64,AA\)/);
  assert.match(markdown, /!\[\]\(data:image\/png;base64,BB\)/);
  assert.match(markdown, /\[https:\/\/example\.com\/page\]\(https:\/\/example\.com\/page\)/);
});

test("the sheet says plainly what's left out and who can read a link", () => {
  assert.equal(leftOutLine("link", { images: 2, includedImages: 1, files: 1, embeds: 2 }),
    "Left out: 1 image (too large for a link), 1 attached PDF, 2 embedded previews, shown as a link. Anyone with the link can read it.");
  assert.equal(leftOutLine("link", {}), "Nothing is left out. Anyone with the link can read it.");
  assert.equal(leftOutLine("pdf", { images: 3 }), "Nothing is left out. Images are included in the file.");
  assert.match(leftOutLine("system", { embeds: 1 }), /^Left out: 1 embedded preview, shown as a link\. Shares the note as a PDF/);
  assert.match(leftOutLine("copy", {}), /formatting and images/);
});

test("a locked note isn't shared until its lock is removed", () => {
  assert.match(shareBlocked({ secured: true }), /locked/);
  assert.equal(shareBlocked({ secured: false }), "");
  assert.equal(shareBlocked(null), "");
});

test("every way of sharing answers within 5 seconds", async () => {
  assert.ok(SHARE_LIMIT_MS <= 5000 && IMAGE_LIMIT_MS < SHARE_LIMIT_MS);
  assert.equal(await within(Promise.resolve("done"), 50, "late"), "done");
  const started = Date.now();
  await assert.rejects(within(new Promise(() => {}), 60, LATE.pdf), { message: LATE.pdf });
  assert.ok(Date.now() - started < 1000);
  // A failure passes through as it is.
  await assert.rejects(within(Promise.reject(new Error("no disk")), 50, "late"), { message: "no disk" });
  for (const text of Object.values(LATE)) assert.match(text, /in time/);
});
