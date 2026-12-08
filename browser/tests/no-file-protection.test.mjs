// macOS 26 refuses Data.WritingOptions.completeFileProtection with "Operation
// not permitted" for an app outside the App Sandbox, so a write that asks
// for it never lands (Notebook attachments failed this way). Lima seals its
// files itself; it must not ask for file protection classes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function swiftFiles(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? swiftFiles(path) : name.endsWith(".swift") ? [path] : [];
  });
}

test("native code never asks for a file protection class", () => {
  const root = new URL("../../native/", import.meta.url).pathname;
  const offenders = [...swiftFiles(join(root, "Sources")), ...swiftFiles(join(root, "Extensions"))]
    .filter(path => /\.(complete|completeUnlessOpen|completeUntilFirstUserAuthentication)FileProtection\b|NSFileProtection|FileProtectionType/.test(
      readFileSync(path, "utf8").split("\n").filter(line => !line.trim().startsWith("//")).join("\n")));
  assert.deepEqual(offenders, []);
});
