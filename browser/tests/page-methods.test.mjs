import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const overlay = new URL("../overlay/lima/", import.meta.url);
const parent = readFileSync(new URL("actors/LimaParent.sys.mjs", overlay), "utf8");
const list = name => {
  const match = new RegExp(`const ${name} = (?:new Set\\()?\\[([\\s\\S]*?)\\]`).exec(parent);
  assert.ok(match, `${name} is still in LimaParent`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map(found => found[1]);
};

// A blocked call only shows as an error on its page, so catch it here.
test("every runtime method a Lima page calls is allowed", () => {
  const prefixes = [...list("ALLOWED_PREFIXES"), "browsing."];
  // learning.* has its own gate: no private windows, changes only from Settings.
  // cookbook.* only from the Cookbook's page.
  const methods = new Set([...list("ALLOWED_METHODS"), ...list("PERSONAL_METHODS"), ...list("LEARNING_SETTINGS"), ...list("LEARNING_METHODS"), ...list("COOKBOOK_METHODS")]);
  const ui = new URL("ui/", overlay);
  const blocked = [];
  let calls = 0;
  for (const file of readdirSync(ui).filter(name => name.endsWith(".js") && name !== "bundle.js")) {
    for (const [, method] of readFileSync(new URL(file, ui), "utf8").matchAll(/\bcall\(\s*"([a-zA-Z]+(?:\.[a-zA-Z.]+)?)"/g)) {
      calls++;
      if (!methods.has(method) && !prefixes.some(prefix => method.startsWith(prefix))) blocked.push(`${file}: ${method}`);
    }
  }
  assert.ok(calls > 80, "the calls were found");
  assert.deepEqual(blocked, []);
});

test("pages can't text anyone but you", () => {
  assert.ok(!list("ALLOWED_PREFIXES").some(prefix => "messages.send".startsWith(prefix)));
  assert.ok(![...list("ALLOWED_METHODS"), ...list("PERSONAL_METHODS")].includes("messages.send"));
});

// L-7: a page's view comes from the address it loaded with, and no page names
// a file, an app or a whole-screen capture for the runtime.
test("pages can't name files or apps for the runtime", async () => {
  const { PAGE_REFUSED, pageRefusal, isWebAddress } = await import("../overlay/lima/LimaPageRules.sys.mjs");
  for (const method of ["system.openApp", "notes.sync.code", "notes.sync.export", "notes.sync.import", "notes.sync.enable"]) {
    assert.ok(pageRefusal(method, {}), method);
  }
  assert.ok(pageRefusal("capture.take", { mode: "display" }));
  assert.ok(pageRefusal("capture.take", { mode: "window" }));
  assert.equal(pageRefusal("capture.take", { mode: "region" }), null);
  assert.equal(pageRefusal("capture.take", {}), null);
  assert.equal(pageRefusal("notes.create", {}), null);
  assert.equal(isWebAddress("https://example.com/a.png"), true);
  assert.equal(isWebAddress("/Users/you/Pictures/a.png"), false);
  assert.equal(isWebAddress("file:///etc/passwd"), false);
  // Nothing in Lima's pages calls them, so nothing breaks.
  const ui = new URL("ui/", overlay);
  for (const file of readdirSync(ui).filter(name => name.endsWith(".js") && name !== "bundle.js")) {
    for (const [, method] of readFileSync(new URL(file, ui), "utf8").matchAll(/\bcall\(\s*"([a-zA-Z.]+)"/g)) {
      assert.ok(!PAGE_REFUSED.has(method), `${file} calls ${method}`);
    }
  }
  assert.ok(!list("ALLOWED_METHODS").includes("system.openApp"));
  for (const method of ["storage.restoreSafety", "storage.safetySnapshotNow"]) assert.ok(list("PERSONAL_METHODS").includes(method), method);
});

test("which Lima page is asking comes from the address it loaded with", () => {
  // history.replaceState changes the browser's address, so it decides nothing.
  assert.doesNotMatch(parent.replace(/tab\.linkedBrowser\.currentURI/g, ""), /currentURI/);
  assert.doesNotMatch(parent.replace(/#pageSpec/g, ""), /[\w.]pageSpec/, "pageSpec is used as a value");
  assert.match(parent, /actorCreated\(\) \{\s*this\.#loadedSpec = this\.manager\?\.documentURI\?\.spec/);
  const child = readFileSync(new URL("actors/LimaChild.sys.mjs", overlay), "utf8");
  // The child's hello comes before window.lima exists, so before any page script.
  assert.ok(child.indexOf('sendAsyncMessage("hello")') > 0 && child.indexOf('sendAsyncMessage("hello")') < child.indexOf("createObjectIn"));
  const history = parent.slice(parent.indexOf('case "noteHistory"'), parent.indexOf('case "noteMentions"'));
  assert.ok(history.indexOf("isSettingsPage(pageSpec)") < history.indexOf('action === "code"'));
});
