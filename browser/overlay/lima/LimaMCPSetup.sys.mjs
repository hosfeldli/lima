/* One-click setup for AI apps that connect to Lima over MCP (Settings →
 * Integrations → Let apps connect to Lima). Lima adds a `lima` entry that
 * runs `lima-host mcp` to the app's own MCP settings file, and nothing else:
 * it shows exactly what will change first, backs the file up, and can put
 * it back. Claude Code is set up with a command the user copies. */

const SERVER = "lima";

/** The apps Lima knows how to set up, relative to the home folder. */
const CLIENTS = [
  { id: "claude-desktop", name: "Claude Desktop", kind: "file", file: "Library/Application Support/Claude/claude_desktop_config.json",
    signs: ["/Applications/Claude.app", "~/Applications/Claude.app", "~/Library/Application Support/Claude"] },
  { id: "claude-code", name: "Claude Code", kind: "command",
    signs: ["~/.claude.json", "~/.claude", "~/.local/bin/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude"] },
  { id: "cursor", name: "Cursor", kind: "file", file: ".cursor/mcp.json",
    signs: ["/Applications/Cursor.app", "~/Applications/Cursor.app", "~/.cursor"] },
];

/** What Lima did to each file this session, so it can be undone. */
const changes = new Map();

function homeFolder(home) {
  return home ?? Services.dirsvc.get("Home", Ci.nsIFile).path;
}

function expand(path, home) {
  return path.startsWith("~/") ? PathUtils.join(home, ...path.slice(2).split("/")) : path;
}

/** The bundled lima-host next to Lima's engine. */
export function hostPath() {
  const exe = Services.dirsvc.get("XREExeF", Ci.nsIFile);
  const host = exe.parent.clone();
  host.append("lima-host");
  return host.exists() ? host.path : "/Applications/Lima.app/Contents/MacOS/lima-host";
}

function entry(host) {
  return { command: host, args: ["mcp"] };
}

/** The configuration any MCP client takes. */
export function configuration(host = hostPath()) {
  return JSON.stringify({ mcpServers: { [SERVER]: entry(host) } }, null, 2);
}

/** `claude mcp add` for Claude Code, quoted for a shell. */
export function claudeCodeCommand(host = hostPath()) {
  const quoted = /^[\w@%+=:,./-]+$/.test(host) ? host : `'${host.replaceAll("'", "'\\''")}'`;
  return `claude mcp add --scope user ${SERVER} -- ${quoted} mcp`;
}

function client(id) {
  const found = CLIENTS.find(item => item.id === id);
  if (!found) throw new Error("Lima doesn't know how to set up that app.");
  return found;
}

async function readConfig(path) {
  if (!(await IOUtils.exists(path))) return { exists: false, text: "", json: {} };
  const text = await IOUtils.readUTF8(path);
  if (!text.trim()) return { exists: true, text, json: {} };
  let json;
  try { json = JSON.parse(text); } catch {
    throw new Error(`${PathUtils.filename(path)} isn't valid JSON, so Lima left it alone. Use Copy Configuration and add Lima yourself.`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error(`${PathUtils.filename(path)} isn't an MCP settings file Lima understands.`);
  return { exists: true, text, json };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The apps that look installed, and whether Lima is already set up in each. */
export async function detect({ home, host = hostPath() } = {}) {
  home = homeFolder(home);
  const found = [];
  for (const item of CLIENTS) {
    let installed = false;
    for (const sign of item.signs) {
      if (await IOUtils.exists(expand(sign, home))) { installed = true; break; }
    }
    if (!installed) continue;
    const info = { id: item.id, name: item.name, kind: item.kind };
    if (item.kind === "command") {
      info.command = claudeCodeCommand(host);
    } else {
      info.path = PathUtils.join(home, ...item.file.split("/"));
      try {
        const current = (await readConfig(info.path)).json.mcpServers?.[SERVER];
        info.added = same(current, entry(host));
      } catch { info.added = false; }
      info.canUndo = changes.has(item.id);
    }
    found.push(info);
  }
  return found;
}

/** Exactly what adding Lima to an app's settings file would change. */
export async function preview(id, { home, host = hostPath() } = {}) {
  const item = client(id);
  if (item.kind !== "file") throw new Error(`Set up ${item.name} with the command Lima shows.`);
  const path = PathUtils.join(homeFolder(home), ...item.file.split("/"));
  const { exists, json } = await readConfig(path);
  const servers = json.mcpServers && typeof json.mcpServers === "object" ? json.mcpServers : {};
  const replacing = Object.hasOwn(servers, SERVER);
  const after = { ...json, mcpServers: { ...servers, [SERVER]: entry(host) } };
  return { id, name: item.name, path, exists, replacing, unchanged: replacing && same(servers[SERVER], entry(host)),
    others: Object.keys(servers).filter(name => name !== SERVER).length,
    added: JSON.stringify({ mcpServers: { [SERVER]: entry(host) } }, null, 2), after: JSON.stringify(after, null, 2) + "\n" };
}

function stamp() {
  const now = new Date();
  const pad = value => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** Adds Lima to the app's settings file, after a backup. `expect` is the
 * text preview showed, so a file that changed since isn't overwritten. */
export async function install(id, { home, host = hostPath(), expect } = {}) {
  const planned = await preview(id, { home, host });
  if (expect !== undefined && expect !== planned.after) throw new Error(`${planned.name}'s settings changed since. Look again before adding Lima.`);
  if (planned.unchanged) return { path: planned.path, backup: null, unchanged: true };
  let backup = null;
  if (planned.exists) {
    backup = `${planned.path}.lima-backup-${stamp()}`;
    await IOUtils.copy(planned.path, backup);
  } else {
    await IOUtils.makeDirectory(PathUtils.parent(planned.path), { ignoreExisting: true, createAncestors: true });
  }
  await IOUtils.writeUTF8(planned.path, planned.after, { tmpPath: planned.path + ".lima-tmp" });
  changes.set(id, { path: planned.path, backup, written: planned.after });
  return { path: planned.path, backup };
}

/** Puts the file back as it was, if nobody changed it since. */
export async function undo(id) {
  const change = changes.get(id);
  if (!change) throw new Error("There's nothing to undo.");
  const now = (await IOUtils.exists(change.path)) ? await IOUtils.readUTF8(change.path) : null;
  if (now !== change.written) {
    changes.delete(id);
    throw new Error(`The file changed since Lima edited it, so Lima left it alone.${change.backup ? ` The backup is at ${change.backup}.` : ""}`);
  }
  if (change.backup) await IOUtils.copy(change.backup, change.path);
  else await IOUtils.remove(change.path);
  changes.delete(id);
  return { restored: true, path: change.path };
}

export const LimaMCPSetup = { detect, preview, install, undo, configuration, claudeCodeCommand, hostPath };
