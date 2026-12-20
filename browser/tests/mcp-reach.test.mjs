import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/* Connected AI apps read and create (decided 2026-12-04), and since
 * 2026-12-18 arrange folders under their own switch. The browser half of
 * their tools must offer nothing that opens, closes, switches or reloads a
 * tab, applies Cleanup or bookmarks, and the runtime's allow-lists of
 * browser requests must match it. */

const overlay = new URL("../overlay/lima/", import.meta.url);
const tools = readFileSync(new URL("LimaMCPTools.sys.mjs", overlay), "utf8");
const runtime = readFileSync(new URL("../../native/Sources/LimaRuntime/MCPTools.swift", import.meta.url), "utf8");
const handlers = [...tools.matchAll(/^ {2}"([a-zA-Z.]+)": /gm)].map(match => match[1]);
const swiftSet = name => {
  const match = new RegExp(`static let ${name}: Set<String> = \\[([\\s\\S]*?)\\]`).exec(runtime);
  assert.ok(match, `${name} is in MCPTools.swift`);
  return new Set([...match[1].matchAll(/"([^"]+)"/g)].map(found => found[1]));
};
const undo = new Set(["mcp.undo.cleanup", "mcp.undo.arrange", "mcp.notes.trash"]);

test("the browser half of MCP reads, and arranges only what browserArrange lists (plus your own Undo)", () => {
  const reads = swiftSet("browserReads");
  const arrange = swiftSet("browserArrange");
  assert.ok(handlers.length >= 8, "the handlers were found");
  const summary = /static let browserSummaryText = "([^"]+)"/.exec(runtime)?.[1];
  assert.equal(summary, "mcp.tabs.article");
  for (const kind of handlers) assert.ok(reads.has(kind) || arrange.has(kind) || undo.has(kind) || kind === summary, `${kind} isn't a read or an arranging change`);
  assert.deepEqual([...arrange].sort(), ["mcp.folders.create", "mcp.folders.rename", "mcp.notes.folderMove", "mcp.notes.folderRename", "mcp.tabs.move"]);
  for (const verb of ["open", "close", "switch", "navigate", "remove", "apply", "plan", "add", "reopen"]) {
    assert.ok(!handlers.some(kind => kind.endsWith(`.${verb}`)), `no .${verb} handler`);
  }
  assert.doesNotMatch(tools, /addTab|selectedTab\s*=|removeTab|fixupAndLoadURIString|goBack|goForward|\.reload\(\)\s*;?\s*\n\s*else|bookmarks\.insert|applySuggestions/);
});

test("undo kinds can't be reached by any tool", () => {
  const reachable = new Set([...swiftSet("browserReads"), ...swiftSet("browserNoteEdits"), ...swiftSet("browserArrange")]);
  for (const kind of undo) assert.ok(!reachable.has(kind), kind);
  assert.deepEqual([...swiftSet("browserNoteEdits")].sort(), ["notesArchive", "notesOrganize", "notesUnarchive"]);
});

test("removed tool names are refused, not unknown; arranging tools came back", () => {
  const removed = swiftSet("removed");
  for (const name of ["tabs_open", "tabs_close", "tabs_switch", "tabs_navigate",
    "cleanup_apply", "bookmarks_add", "timeline_reopen", "automation_run"]) assert.ok(removed.has(name), name);
  for (const name of ["tabs_move", "folders_create", "folders_rename"]) assert.ok(!removed.has(name), name);
});

test("no tool shares what a page holds: titles and addresses only, and pages_summary's quoted key sentences", () => {
  // The one way a page's text reaches the runtime: Reader View's article,
  // for pages_summary only, which returns sentences chosen on the Mac.
  assert.match(runtime, /kind == MCPTools.browserSummaryText && MCPTools.tool\(tool\)\?.grant == .pageSummary/);
  const reads = swiftSet("browserReads");
  for (const kind of [...handlers, ...reads]) assert.ok(!kind.startsWith("mcp.page"), `${kind} reads a page`);
  assert.doesNotMatch(tools, /drawSnapshot|sendQuery\("mcp:read"|getSelection|innerText|textContent/);
  const catalog = readFileSync(new URL("../../native/Sources/LimaRuntime/MCPToolCatalog.swift", import.meta.url), "utf8");
  assert.doesNotMatch(catalog, /name: "page_/);
  assert.deepEqual([...swiftSet("removedPageTools")].sort(), ["page_find", "page_read", "page_screenshot"]);
});
