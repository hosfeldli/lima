import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/* Connected AI apps only read and create (decided 2026-12-04). The browser
 * half of their tools must offer nothing that opens, closes, moves, switches
 * or reloads a tab, changes a folder, applies Cleanup or bookmarks, and the
 * runtime's allow-list of browser requests must match it. */

const overlay = new URL("../overlay/lima/", import.meta.url);
const tools = readFileSync(new URL("LimaMCPTools.sys.mjs", overlay), "utf8");
const runtime = readFileSync(new URL("../../native/Sources/LimaRuntime/MCPTools.swift", import.meta.url), "utf8");
const handlers = [...tools.matchAll(/^ {2}"([a-zA-Z.]+)": /gm)].map(match => match[1]);
const swiftSet = name => {
  const match = new RegExp(`static let ${name}: Set<String> = \\[([\\s\\S]*?)\\]`).exec(runtime);
  assert.ok(match, `${name} is in MCPTools.swift`);
  return new Set([...match[1].matchAll(/"([^"]+)"/g)].map(found => found[1]));
};

test("the browser half of MCP only reads (plus your own Undo)", () => {
  const undo = new Set(["mcp.undo.cleanup", "mcp.notes.trash"]);
  const reads = swiftSet("browserReads");
  assert.ok(handlers.length >= 8, "the handlers were found");
  for (const kind of handlers) assert.ok(reads.has(kind) || undo.has(kind), `${kind} isn't a read`);
  for (const verb of ["open", "close", "switch", "move", "navigate", "create", "rename", "remove", "apply", "plan", "add", "reopen"]) {
    assert.ok(!handlers.some(kind => kind.endsWith(`.${verb}`)), `no .${verb} handler`);
  }
  assert.doesNotMatch(tools, /addTab|selectedTab\s*=|removeTab|createFolder|fixupAndLoadURIString|goBack|goForward|\.reload\(\)\s*;?\s*\n\s*else|bookmarks\.insert|applySuggestions/);
});

test("undo kinds can't be reached by any tool", () => {
  const reads = swiftSet("browserReads");
  const edits = swiftSet("browserNoteEdits");
  for (const kind of ["mcp.undo.cleanup", "mcp.notes.trash"]) assert.ok(!reads.has(kind) && !edits.has(kind), kind);
  assert.deepEqual([...edits].sort(), ["notesArchive", "notesOrganize", "notesUnarchive"]);
});

test("removed tool names are refused, not unknown", () => {
  const removed = swiftSet("removed");
  for (const name of ["tabs_open", "tabs_close", "tabs_switch", "tabs_move", "tabs_navigate", "folders_create", "folders_rename",
    "cleanup_apply", "bookmarks_add", "timeline_reopen", "automation_run"]) assert.ok(removed.has(name), name);
});

test("no tool shares what a page holds: titles and addresses only", () => {
  const reads = swiftSet("browserReads");
  for (const kind of [...handlers, ...reads]) assert.ok(!kind.startsWith("mcp.page"), `${kind} reads a page`);
  assert.doesNotMatch(tools, /drawSnapshot|sendQuery\("mcp:read"|getSelection|innerText|textContent/);
  const catalog = readFileSync(new URL("../../native/Sources/LimaRuntime/MCPToolCatalog.swift", import.meta.url), "utf8");
  assert.doesNotMatch(catalog, /name: "page_/);
  assert.deepEqual([...swiftSet("removedPageTools")].sort(), ["page_find", "page_read", "page_screenshot"]);
});
