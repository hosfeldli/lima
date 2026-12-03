/* One-click Connect for AI apps on this Mac (Settings → Integrations → Apps
 * that connect to Lima). Lima finds Claude Desktop, Claude Code, Codex,
 * OpenCode and Cursor, shows exactly what it will add to the app's own MCP
 * settings file, backs the file up next to itself, and writes only its
 * `lima` entry, which runs `lima-host mcp --app <id>`. Disconnect takes that
 * entry out again (after another backup). The edits themselves are in
 * ui/mcp-config.sys.mjs, tested against fixtures. */

import { CLIENTS, client, isConnected, manualSnippet, planConnect, planDisconnect } from "resource://lima-ui/mcp-config.sys.mjs";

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

/** The configuration any other MCP client takes. */
export function configuration(host = hostPath()) {
  return JSON.stringify({ mcpServers: { lima: { command: host, args: ["mcp"] } } }, null, 2);
}

/** The app's settings file: the first that exists, else the first it reads. */
async function settingsFile(item, home) {
  const paths = item.files.map(file => PathUtils.join(home, ...file.split("/")));
  for (const path of paths) if (await IOUtils.exists(path)) return path;
  return paths[0];
}

async function read(path) {
  return (await IOUtils.exists(path)) ? { exists: true, text: await IOUtils.readUTF8(path) } : { exists: false, text: "" };
}

async function installed(item, home) {
  for (const sign of item.signs) if (await IOUtils.exists(expand(sign, home))) return true;
  return false;
}

/** The apps that look installed, and whether this Lima is connected in each. */
export async function detect({ home, host = hostPath() } = {}) {
  home = homeFolder(home);
  const found = [];
  for (const item of CLIENTS) {
    if (!(await installed(item, home))) continue;
    const path = await settingsFile(item, home);
    const { text } = await read(path).catch(() => ({ text: "" }));
    found.push({ id: item.id, name: item.name, path, connected: isConnected(item.id, text, host), restart: item.restart });
  }
  return found;
}

/** Exactly what connecting an app would change in its settings file. */
export async function preview(id, { home, host = hostPath() } = {}) {
  const item = client(id);
  const path = await settingsFile(item, homeFolder(home));
  const { exists, text } = await read(path);
  try {
    const plan = planConnect(id, text, host, PathUtils.filename(path));
    return { id, name: item.name, path, exists, restart: item.restart, replacing: plan.replacing, unchanged: plan.unchanged,
      others: plan.others, added: plan.added, after: plan.after };
  } catch (error) {
    // Lima never rewrites a file it can't read safely: it shows what to add.
    return { id, name: item.name, path, exists, restart: item.restart, manual: true, reason: error.message, added: manualSnippet(id, host) };
  }
}

function stamp() {
  const now = new Date();
  const pad = value => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

async function write(path, text, exists) {
  let backup = null;
  if (exists) {
    backup = `${path}.lima-backup-${stamp()}`;
    await IOUtils.copy(path, backup);
  } else {
    await IOUtils.makeDirectory(PathUtils.parent(path), { ignoreExisting: true, createAncestors: true });
  }
  await IOUtils.writeUTF8(path, text, { tmpPath: path + ".lima-tmp" });
  return backup;
}

/** Adds Lima to the app's settings file, after a backup. `expect` is the
 * text preview showed, so a file that changed since isn't overwritten. */
export async function install(id, { home, host = hostPath(), expect } = {}) {
  const planned = await preview(id, { home, host });
  if (planned.manual) throw new Error(planned.reason);
  if (expect !== undefined && expect !== planned.after) throw new Error(`${planned.name}'s settings changed since. Look again before connecting.`);
  if (planned.unchanged) return { path: planned.path, backup: null, unchanged: true };
  const backup = await write(planned.path, planned.after, planned.exists);
  return { path: planned.path, backup, added: planned.added };
}

/** Takes Lima's entry out of the app's settings file, after a backup. */
export async function remove(id, { home } = {}) {
  const item = client(id);
  const path = await settingsFile(item, homeFolder(home));
  const { exists, text } = await read(path);
  if (!exists) return { path, removed: false };
  const plan = planDisconnect(id, text, PathUtils.filename(path));
  if (!plan.removed) return { path, removed: false };
  const backup = await write(path, plan.after, true);
  return { path, removed: true, backup };
}

export const LimaMCPSetup = { detect, preview, install, remove, configuration, hostPath };
