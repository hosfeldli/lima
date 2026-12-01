/* How a chat sums up a reply's work. Pure (no Gecko APIs), so `browser/tests`
 * runs it in Node. Everything comes from the steps the provider reported. */
import { stepParts } from "./tool-activity.sys.mjs";

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function nameOf(raw) {
  const separator = raw.indexOf(": ");
  const qualified = separator < 0 ? raw : raw.slice(0, separator);
  return (/^mcp__(.+?)__(.+)$/.exec(qualified)?.[2] ?? qualified).replace(/^lima_/, "").toLowerCase();
}

const EDITS = /^(edit|multiedit|write|notebookedit|apply_patch|file_change)$/;

function kindOf(raw, part) {
  const name = nameOf(raw);
  if (EDITS.test(name)) return "edit";
  if (/^(read|notebookread)$/.test(name)) return "read";
  if (part.kind === "command") return "run";
  if (/^(agent_spawn|task_delegate|task)$/.test(name)) return "agent";
  if (part.kind === "url") return "page";
  return "other";
}

/** "Ran 4 commands and edited 2 files". Files and pages count once each. */
export function summarizeSteps(steps, { cwd = "" } = {}) {
  const groups = new Map();
  for (const step of steps ?? []) {
    const raw = step.tool ?? "";
    const part = stepParts(raw, { cwd });
    const kind = kindOf(raw, part);
    if (!groups.has(kind)) groups.set(kind, { times: 0, targets: new Set() });
    const group = groups.get(kind);
    group.times += step.count ?? 1;
    for (const target of String(part.full ?? "").split("\n")) if (target) group.targets.add(target);
  }
  const phrase = {
    run: ({ times }) => `ran ${count(times, "command")}`,
    edit: ({ times, targets }) => `edited ${count(targets.size || times, "file")}`,
    read: ({ times, targets }) => `read ${count(targets.size || times, "file")}`,
    page: ({ times, targets }) => `reviewed ${count(targets.size || times, "webpage")}`,
    agent: ({ times }) => `started ${count(times, "agent")}`,
    other: ({ times }) => `took ${count(times, "other step")}`,
  };
  // In the order each kind of work first happened.
  const parts = [...groups].map(([kind, group]) => phrase[kind](group));
  if (groups.size === 1 && groups.has("other")) return count(groups.get("other").times, "step");
  const text = parts.length < 2 ? parts[0] ?? "" : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return text.replace(/^./, first => first.toUpperCase());
}

/** Project files a reply's edits name, as paths inside the project. Files
 * elsewhere have their own notice (outsideChanges). */
export function editedFiles(steps, { cwd = "" } = {}) {
  const files = new Set();
  for (const step of steps ?? []) {
    const raw = step.tool ?? "";
    if (!EDITS.test(nameOf(raw))) continue;
    const part = stepParts(raw, { cwd });
    if (part.kind !== "file" && part.kind !== "files") continue;
    for (const path of String(part.full).split("\n")) {
      if (path && !/^[/~]/.test(path) && !path.split("/").includes("..")) files.add(path.replace(/^\.\//, ""));
    }
  }
  return [...files];
}

const snippet = text => {
  const line = String(text ?? "").replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/\s+/g, " ").trim();
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
};

/** Places to jump to: [{ id, kind, label }], one for each message.
 * A short conversation needs none. */
export function chatMarkers(messages, { minimum = 6 } = {}) {
  const shown = (messages ?? []).filter(message => message.status !== "queued");
  if (shown.length < minimum) return [];
  return shown.map(message => {
    const cancelled = message.error?.kind === "cancelled";
    const kind = message.role === "user" ? "user" : message.status === "failed" && !cancelled ? "error"
      : message.status === "streaming" ? "active" : message.steps?.length || message.tools?.length ? "work" : "reply";
    const who = { user: "You", error: "Failed", active: "Working", work: "Work", reply: "Reply" }[kind];
    return { id: message.id, kind, label: `${who}: ${snippet(message.text) || (kind === "error" ? snippet(message.error?.message) : "") || "No text"}` };
  });
}

/** "2m 19s" */
export function duration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}
