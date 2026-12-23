import assert from "node:assert/strict";
import test from "node:test";
import { actionPhrase, failureWords, isHumanMessage } from "../overlay/lima/ui/failure-words.sys.mjs";

test("a failure toast's title names the action", () => {
  assert.equal(failureWords("Clear All", new Error("x")).title, "Couldn't clear tabs");
  assert.equal(failureWords("Clean Up", new Error("x")).title, "Couldn't clean up tabs");
  assert.equal(failureWords("Move to Folder…", new Error("x")).title, "Couldn't move to folder");
  assert.equal(failureWords("Save to Notebook", new Error("x")).title, "Couldn't save to Notebook");
  assert.equal(actionPhrase(""), "do that");
});

test("raw errors never reach the toast; Lima's own sentences do", () => {
  // Lima's own words are kept.
  assert.deepEqual(failureWords("Close Folder and Tabs", new Error("That folder is gone.")),
    { title: "Couldn't close folder and tabs", detail: "That folder is gone." });
  // JavaScript and Gecko errors are replaced by what to do.
  const raw = [new TypeError("can't access property \"id\", tab is undefined"), Object.assign(new Error("Component returned failure code: 0x80004005 (NS_ERROR_FAILURE)"), { result: 0x80004005 }),
    new Error("win.gZenFolders.createFolder is not a function"), "NS_ERROR_NOT_AVAILABLE", new Error("injected failure")];
  for (const error of raw) {
    assert.equal(isHumanMessage(error), false, String(error));
    const words = failureWords("Clear All", error, { retry: true });
    assert.equal(words.detail, "Something went wrong. Try again.");
    assert.ok(!words.detail.includes(String(error?.message ?? error)));
  }
  assert.match(failureWords("Scan Text", new Error("oops")).detail, /Report Issue/);
});
