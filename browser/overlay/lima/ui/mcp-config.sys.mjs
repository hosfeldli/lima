/* How each AI app on the Mac keeps its MCP servers, and the exact edit that
 * adds or removes Lima. Pure text in, text out, so the writers are tested
 * against fixtures (browser/tests/mcp-config.test.mjs); LimaMCPSetup does the
 * file reading, backups and writing.
 *
 * Formats, checked against each app's documentation (December 2026):
 * - Claude Desktop: ~/Library/Application Support/Claude/claude_desktop_config.json,
 *   { "mcpServers": { name: { command, args } } }
 * - Claude Code (user scope): ~/.claude.json, the same `mcpServers` object,
 *   with `"type": "stdio"`
 * - Cursor: ~/.cursor/mcp.json, the same `mcpServers` object
 * - Codex (CLI, IDE extension and app share it): ~/.codex/config.toml,
 *   a [mcp_servers.<name>] table with `command` and `args`
 * - OpenCode: ~/.config/opencode/opencode.json(c), { "mcp": { "servers":
 *   { name: { "type": "local", "command": [program, ...args] } } } }; files
 *   that still use the older { "mcp": { name: { ..., "enabled": true } } }
 *   shape keep it. */

export const SERVER = "lima";

export const CLIENTS = [
  { id: "claude-desktop", name: "Claude Desktop", format: "json", files: ["Library/Application Support/Claude/claude_desktop_config.json"],
    signs: ["/Applications/Claude.app", "~/Applications/Claude.app", "~/Library/Application Support/Claude"], restart: "Quit and reopen Claude Desktop" },
  { id: "claude-code", name: "Claude Code", format: "json", files: [".claude.json"],
    signs: ["~/.claude.json", "~/.claude", "~/.local/bin/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude"], restart: "Start a new Claude Code session" },
  { id: "codex", name: "Codex", format: "toml", files: [".codex/config.toml"],
    signs: ["/Applications/Codex.app", "~/Applications/Codex.app", "~/.codex", "/opt/homebrew/bin/codex", "/usr/local/bin/codex", "~/.local/bin/codex"],
    restart: "Start a new Codex session" },
  { id: "opencode", name: "OpenCode", format: "json", files: [".config/opencode/opencode.json", ".config/opencode/opencode.jsonc"],
    signs: ["~/.config/opencode", "~/.opencode/bin/opencode", "/opt/homebrew/bin/opencode", "/usr/local/bin/opencode", "/Applications/OpenCode.app"],
    restart: "Restart OpenCode" },
  { id: "cursor", name: "Cursor", format: "json", files: [".cursor/mcp.json"],
    signs: ["/Applications/Cursor.app", "~/Applications/Cursor.app", "~/.cursor"], restart: "Restart Cursor" },
];

export function client(id) {
  const found = CLIENTS.find(item => item.id === id);
  if (!found) throw new Error("Lima doesn't know how to connect that app.");
  return found;
}

/** `lima-host mcp --app <id>`: Settings lists the app by this id, whatever its client calls itself. */
export const serverArgs = id => ["mcp", "--app", id];

/** The JSON value Lima puts under the app's servers. */
export function jsonEntry(id, host, legacy = false) {
  const args = serverArgs(id);
  if (id === "opencode") return legacy ? { type: "local", command: [host, ...args], enabled: true } : { type: "local", command: [host, ...args] };
  if (id === "claude-code") return { type: "stdio", command: host, args };
  return { command: host, args };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);

function parseJSON(text, name) {
  if (!text.trim()) return {};
  let json;
  try { json = JSON.parse(text); } catch {
    throw new Error(/\/\/|\/\*/.test(text)
      ? `${name} has comments, so Lima left it alone. Add the lines below yourself.`
      : `${name} isn't valid JSON, so Lima left it alone. Add the lines below yourself.`);
  }
  if (!isObject(json)) throw new Error(`${name} isn't a settings file Lima understands.`);
  return json;
}

/** Where the app's servers are in its JSON: ["mcpServers"], or OpenCode's
 * ["mcp", "servers"] (["mcp"] in files that use the older shape). */
function serversPath(id, json) {
  if (id !== "opencode") return ["mcpServers"];
  const mcp = json.mcp;
  const legacy = isObject(mcp) && !("servers" in mcp) && Object.values(mcp).some(value => isObject(value) && "type" in value);
  return legacy ? ["mcp"] : ["mcp", "servers"];
}

function snippet(path, entry) {
  let value = { [SERVER]: entry };
  for (const key of [...path].reverse()) value = { [key]: value };
  return JSON.stringify(value, null, 2);
}

// MARK: TOML (Codex)

const tomlString = value => `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

export function tomlBlock(id, host) {
  return `[mcp_servers.${SERVER}]\ncommand = ${tomlString(host)}\nargs = [${serverArgs(id).map(tomlString).join(", ")}]\n`;
}

const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/;
const tableName = raw => raw.split(".").map(part => part.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1"));

/** Lines of Lima's own [mcp_servers.lima] table (and its sub-tables),
 * the other servers' names, and whether `lima` is set some other way. */
function tomlScan(text) {
  const lines = text.split("\n");
  const ours = [];
  const others = new Set();
  let current = null;
  let inline = false;
  lines.forEach((line, index) => {
    const match = header.exec(line);
    if (match) {
      current = tableName(match[1]);
      if (current[0] === "mcp_servers" && current[1] && current[1] !== SERVER) others.add(current[1]);
    }
    const mine = current && current[0] === "mcp_servers" && current[1] === SERVER;
    if (mine) ours.push(index);
    else if (current?.length === 1 && current[0] === "mcp_servers" && /^\s*"?lima"?\s*[.=]/.test(line)) inline = true;
    else if (!current && /^\s*mcp_servers\s*\.\s*"?lima"?\s*[.=]/.test(line)) inline = true;
  });
  return { lines, ours, others: others.size, inline };
}

function planTOML(item, text, host) {
  const { lines, ours, others, inline } = tomlScan(text);
  if (inline) throw new Error("config.toml sets up a server called lima in a way Lima can't safely change. Add the lines below yourself.");
  const block = tomlBlock(item.id, host);
  const existing = ours.map(index => lines[index]).join("\n").trim();
  const unchanged = existing === block.trim();
  let kept = lines.filter((_, index) => !ours.includes(index)).join("\n").replace(/\n{3,}/g, "\n\n");
  kept = kept.replace(/\s+$/, "");
  const after = (kept ? kept + "\n\n" : "") + block;
  return { replacing: ours.length > 0, unchanged, others, added: block, after: unchanged ? text : after };
}

function removeTOML(text) {
  const { lines, ours } = tomlScan(text);
  if (!ours.length) return { removed: false, after: text };
  const kept = lines.filter((_, index) => !ours.includes(index)).join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");
  return { removed: true, after: kept ? kept + "\n" : "" };
}

// MARK: Plans

/** What connecting `id` changes in its settings `text`: the new text, the
 * lines Lima adds, and whether it replaces an older Lima entry. */
export function planConnect(id, text, host, name = client(id).files[0].split("/").pop()) {
  const item = client(id);
  if (item.format === "toml") return planTOML(item, text ?? "", host);
  const json = parseJSON(text ?? "", name);
  const path = serversPath(id, json);
  const entry = jsonEntry(id, host, path.length === 1 && id === "opencode");
  let parent = json;
  for (const key of path) parent = isObject(parent?.[key]) ? parent[key] : {};
  const replacing = Object.hasOwn(parent, SERVER);
  const unchanged = replacing && same(parent[SERVER], entry);
  const others = Object.keys(parent).filter(key => key !== SERVER).length;
  // Rebuild only the path to the servers; everything else stays as it was.
  const after = structuredClone(json);
  let node = after;
  for (const key of path) {
    if (!isObject(node[key])) node[key] = {};
    node = node[key];
  }
  node[SERVER] = entry;
  return { replacing, unchanged, others, added: snippet(path, entry), after: unchanged ? text : JSON.stringify(after, null, 2) + "\n" };
}

/** Takes Lima's entry out of the app's settings `text`. */
export function planDisconnect(id, text, name = client(id).files[0].split("/").pop()) {
  const item = client(id);
  if (item.format === "toml") return removeTOML(text ?? "");
  const json = parseJSON(text ?? "", name);
  const path = serversPath(id, json);
  const after = structuredClone(json);
  let node = after;
  for (const key of path) {
    if (!isObject(node?.[key])) return { removed: false, after: text };
    node = node[key];
  }
  if (!Object.hasOwn(node, SERVER)) return { removed: false, after: text };
  delete node[SERVER];
  return { removed: true, after: JSON.stringify(after, null, 2) + "\n" };
}

/** Whether the app's settings already run this Lima for it. */
export function isConnected(id, text, host) {
  try { return planConnect(id, text, host).unchanged; } catch { return false; }
}

/** The lines to add by hand, for "Other apps" and files Lima won't edit. */
export function manualSnippet(id, host) {
  return client(id).format === "toml" ? tomlBlock(id, host) : snippet(serversPath(id, {}), jsonEntry(id, host));
}
