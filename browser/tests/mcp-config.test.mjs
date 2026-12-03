import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CLIENTS, isConnected, manualSnippet, planConnect, planDisconnect, tomlBlock,
} from "../overlay/lima/ui/mcp-config.sys.mjs";

const HOST = "/Applications/Lima.app/Contents/MacOS/lima-host";
const fixture = name => readFileSync(new URL(`fixtures/mcp-config/${name}`, import.meta.url), "utf8");

test("every app Lima connects names its own file and a restart step", () => {
  assert.deepEqual(CLIENTS.map(item => item.id), ["claude-desktop", "claude-code", "codex", "opencode", "cursor"]);
  for (const item of CLIENTS) assert.ok(item.files.length && item.signs.length && item.restart, item.id);
});

test("Claude Desktop: Lima joins mcpServers and everything else stays", () => {
  const text = fixture("claude_desktop_config.json");
  const plan = planConnect("claude-desktop", text, HOST);
  const after = JSON.parse(plan.after);
  assert.deepEqual(after.mcpServers.lima, { command: HOST, args: ["mcp", "--app", "claude-desktop"] });
  assert.deepEqual(after.mcpServers.filesystem, JSON.parse(text).mcpServers.filesystem);
  assert.equal(after.globalShortcut, "Alt+Space");
  assert.equal(plan.others, 1);
  assert.equal(plan.replacing, false);
  assert.deepEqual(JSON.parse(plan.added), { mcpServers: { lima: after.mcpServers.lima } });
  assert.ok(isConnected("claude-desktop", plan.after, HOST));
  assert.equal(planConnect("claude-desktop", plan.after, HOST).unchanged, true);
  // A different Lima (moved app) is replaced, not duplicated.
  const moved = planConnect("claude-desktop", plan.after, "/Users/me/Applications/Lima.app/Contents/MacOS/lima-host");
  assert.equal(moved.replacing, true);
  assert.equal(moved.unchanged, false);
  // Disconnect puts the file back as it was, apart from formatting.
  const removed = planDisconnect("claude-desktop", plan.after);
  assert.equal(removed.removed, true);
  assert.deepEqual(JSON.parse(removed.after), JSON.parse(text));
  assert.equal(planDisconnect("claude-desktop", text).removed, false);
});

test("an empty or missing file becomes a new one", () => {
  for (const text of ["", "   \n"]) {
    const plan = planConnect("cursor", text, HOST);
    assert.deepEqual(JSON.parse(plan.after), { mcpServers: { lima: { command: HOST, args: ["mcp", "--app", "cursor"] } } });
  }
});

test("Claude Code: user-scope servers in ~/.claude.json, projects untouched", () => {
  const text = fixture("claude.json");
  const after = JSON.parse(planConnect("claude-code", text, HOST).after);
  assert.deepEqual(after.mcpServers.lima, { type: "stdio", command: HOST, args: ["mcp", "--app", "claude-code"] });
  assert.deepEqual(after.projects, JSON.parse(text).projects);
  assert.equal(after.numStartups, 42);
  assert.ok(after.mcpServers.github);
});

test("Codex: a [mcp_servers.lima] table, comments and other tables kept", () => {
  const text = fixture("codex-config.toml");
  const plan = planConnect("codex", text, HOST);
  assert.equal(plan.others, 1);
  assert.ok(plan.after.startsWith(text.trimEnd()), "the file is only added to");
  assert.ok(plan.after.endsWith(`\n\n[mcp_servers.lima]\ncommand = "${HOST}"\nargs = ["mcp", "--app", "codex"]\n`), plan.after);
  assert.ok(isConnected("codex", plan.after, HOST));
  assert.equal(planDisconnect("codex", plan.after).after, text);
});

test("Codex: an older Lima entry and its sub-tables are replaced in place", () => {
  const plan = planConnect("codex", fixture("codex-config-old-lima.toml"), HOST);
  assert.equal(plan.replacing, true);
  assert.equal(plan.others, 1);
  assert.equal((plan.after.match(/\[mcp_servers\.lima/g) ?? []).length, 1);
  assert.ok(!plan.after.includes("LIMA_DEBUG"));
  assert.ok(plan.after.includes("[mcp_servers.docs]\ncommand = \"docs-mcp\""));
  const removed = planDisconnect("codex", plan.after);
  assert.ok(!removed.after.includes("lima"));
  assert.ok(removed.after.includes("[mcp_servers.docs]"));
});

test("Codex: strings are escaped and an inline lima entry is left alone", () => {
  assert.equal(tomlBlock("codex", '/Users/me/My "Apps"/lima-host').split("\n")[1], 'command = "/Users/me/My \\"Apps\\"/lima-host"');
  assert.throws(() => planConnect("codex", "[mcp_servers]\nlima = { command = \"x\" }\n", HOST), /can't safely change/);
});

test("OpenCode: mcp.servers with a local command array", () => {
  const text = fixture("opencode.json");
  const after = JSON.parse(planConnect("opencode", text, HOST).after);
  assert.deepEqual(after.mcp.servers.lima, { type: "local", command: [HOST, "mcp", "--app", "opencode"] });
  assert.ok(after.mcp.servers.sentry && after.theme === "opencode");
  assert.deepEqual(JSON.parse(planConnect("opencode", "", HOST).after), { mcp: { servers: { lima: { type: "local", command: [HOST, "mcp", "--app", "opencode"] } } } });
});

test("OpenCode: a file in the older shape keeps it", () => {
  const after = JSON.parse(planConnect("opencode", fixture("opencode-legacy.json"), HOST).after);
  assert.deepEqual(after.mcp.lima, { type: "local", command: [HOST, "mcp", "--app", "opencode"], enabled: true });
  assert.ok(after.mcp.everything && !after.mcp.servers);
});

test("files with comments or broken JSON are never rewritten", () => {
  assert.throws(() => planConnect("opencode", fixture("opencode-comments.jsonc"), HOST, "opencode.jsonc"), /has comments/);
  assert.throws(() => planConnect("claude-desktop", "{ nope", HOST), /isn't valid JSON/);
  assert.throws(() => planConnect("cursor", "[]", HOST), /isn't a settings file/);
  assert.equal(isConnected("cursor", "{ nope", HOST), false);
  assert.ok(manualSnippet("opencode", HOST).includes('"servers"'));
  assert.ok(manualSnippet("codex", HOST).startsWith("[mcp_servers.lima]"));
});
