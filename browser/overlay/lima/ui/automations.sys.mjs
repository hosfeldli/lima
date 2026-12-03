/* Automations: what a step or trigger is called, how it reads in a list,
 * and the small rules both the editor (about:lima) and the browser that
 * runs them (LimaAutomations.sys.mjs) share. Pure, so `browser/tests` runs
 * it in Node. The runtime stores automations (native Automations.swift).
 *
 * An automation: { id, title, trigger, steps, enabled, cantRun?, recording? }
 *   trigger: { kind: "command" | "shortcut" | "time" | "launch", shortcut?, time?, days? }
 *   step:    { id, type, urls?, folder?, title?, template?, connection?, tool?, arguments? } */

export const STEP_TYPES = [
  { type: "openURLs", title: "Open Web Pages", icon: "web", description: "Opens each address in a new tab" },
  { type: "openFolder", title: "Open a Folder", icon: "folder", description: "Opens a sidebar folder and its first tab" },
  { type: "dailyNote", title: "Create Today's Note", icon: "note", description: "A note from your template, once a day" },
  { type: "cleanup", title: "Clean Up Tabs", icon: "broom", description: "Closes duplicates and groups related tabs" },
  { type: "clearAll", title: "Clear All Tabs", icon: "broom", description: "Closes temporary tabs; Undo brings them back" },
  { type: "mcpTool", title: "Run a Connected Tool", icon: "integrations", description: "A tool from a connected app, with saved inputs" },
  { type: "copy", title: "Copy the Result", icon: "copy", description: "Copies what the step before it returned" },
];
export const STEP = Object.fromEntries(STEP_TYPES.map(step => [step.type, step]));

export const TRIGGERS = [
  { kind: "command", title: "From ⌘K" },
  { kind: "shortcut", title: "With a shortcut" },
  { kind: "time", title: "At a time of day" },
  { kind: "launch", title: "When Lima opens" },
];

export const DAILY_NOTE_TITLE = "{date}";
export const DAILY_NOTE_TEMPLATE = "## {weekday}\n\n- [ ] ";
export const DAILY_NOTE_FOLDER = "Daily Notes";

const DAY_NAMES = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

const hostOf = url => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } };
const list = items => items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** "9:00 AM" for minutes after midnight. */
export function clockTime(minutes) {
  const hour = Math.floor(minutes / 60), minute = minutes % 60;
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** One line for a step: "Open example.com and example.org". */
export function stepSummary(step, { toolName = null } = {}) {
  switch (step?.type) {
    case "openURLs": {
      const hosts = [...new Set((step.urls ?? []).map(hostOf))];
      return hosts.length ? `Open ${hosts.length > 3 ? `${hosts.slice(0, 2).join(", ")} and ${hosts.length - 2} more` : list(hosts)}` : "Open web pages";
    }
    case "openFolder": return step.folder ? `Open the “${step.folder}” folder` : "Open a folder";
    case "dailyNote": return "Create today's note";
    case "cleanup": return "Clean up tabs";
    case "clearAll": return "Clear all tabs";
    case "mcpTool": return toolName || step.tool ? `Run ${toolName || step.tool}` : "Run a connected tool";
    case "copy": return step.template && step.template !== "{result}" ? "Copy text" : "Copy the result";
    default: return "A step Lima doesn't know";
  }
}

/** "From ⌘K", "⌃⌥1", "Weekdays at 9:00 AM", "When Lima opens". */
export function triggerSummary(trigger) {
  switch (trigger?.kind) {
    case "shortcut": return trigger.shortcut ? `With ${trigger.shortcut}` : "With a shortcut";
    case "time": {
      if (!Number.isInteger(trigger.time)) return "At a time of day";
      const days = [...new Set(trigger.days ?? [])].sort();
      const when = !days.length || days.length === 7 ? "Every day"
        : days.join() === "2,3,4,5,6" ? "Weekdays" : days.join() === "1,7" ? "Weekends" : list(days.map(day => DAY_NAMES[day - 1]));
      return `${when} at ${clockTime(trigger.time)}`;
    }
    case "launch": return "When Lima opens";
    default: return "From ⌘K";
  }
}

/** The whole automation in one line, for ⌘K and the list. */
export function automationSummary(automation) {
  if (automation?.cantRun) return "Recorded steps · can't run";
  const steps = (automation?.steps ?? []).map(step => stepSummary(step));
  if (!steps.length) return "No steps yet";
  const text = steps.length === 1 ? steps[0] : `${steps[0]}, then ${steps.length === 2 ? steps[1].replace(/^\w/, c => c.toLowerCase()) : `${steps.length - 1} more`}`;
  return text;
}

/** Fills {date}, {weekday}, {time} and {result}. */
export function fillTemplate(text, { now = new Date(), result = "" } = {}) {
  const date = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" });
  const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return String(text ?? "").replace(/\{(date|weekday|time|iso|result)\}/g, (_, key) =>
    ({ date, weekday, time, iso, result: String(result ?? "") })[key]);
}

// MARK: Shortcuts

const SYMBOLS = [["ctrlKey", "⌃", "control"], ["altKey", "⌥", "alt"], ["shiftKey", "⇧", "shift"], ["metaKey", "⌘", "accel"]];

/** A key press as a shortcut an automation may use: { label: "⌃⌥1", key,
 * modifiers }, or { error } in words. It needs ⌃ or ⌘ and one more
 * modifier, so it can't take a standard shortcut such as ⌘T or ⇧⌘T. */
export function shortcutFrom(event) {
  const key = String(event?.key ?? "");
  if (!key || ["Shift", "Control", "Alt", "Meta", "CapsLock", "Tab", "Escape", "Enter", "Backspace"].includes(key)) return null;
  const code = String(event.code ?? "");
  // ⌥ changes the character ("¡" for 1); the physical key is what counts.
  const base = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : key.length === 1 ? key.toUpperCase() : null;
  if (!base || !/^[A-Z0-9]$/.test(base)) return { error: "Use a letter or a number." };
  const held = SYMBOLS.filter(([property]) => event[property]);
  if (!event.ctrlKey && !event.metaKey) return { error: "Include ⌃ or ⌘." };
  if (held.length < 2 || (held.length === 2 && event.metaKey && event.shiftKey)) return { error: "Add ⌥ or ⌃, so it doesn't replace a standard shortcut." };
  return { label: `${held.map(([, symbol]) => symbol).join("")}${base}`, key: base, modifiers: held.map(([, , name]) => name).join(",") };
}

/** "⌃⌥1" → { key: "1", modifiers: "control,alt" }, or null. */
export function parseShortcut(label) {
  const text = String(label ?? "");
  const match = text.match(/^([⌃⌥⇧⌘]+)([A-Z0-9])$/);
  if (!match) return null;
  const modifiers = SYMBOLS.filter(([, symbol]) => match[1].includes(symbol)).map(([, , name]) => name);
  return modifiers.length >= 2 ? { key: match[2], modifiers: modifiers.join(",") } : null;
}

// MARK: Times

/** The next time a time trigger is due after `after`, or null. */
export function nextDue(trigger, after = new Date()) {
  if (trigger?.kind !== "time" || !Number.isInteger(trigger.time)) return null;
  const days = trigger.days?.length ? new Set(trigger.days) : null;
  for (let offset = 0; offset <= 7; offset++) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset, Math.floor(trigger.time / 60), trigger.time % 60);
    if (day <= after) continue;
    if (!days || days.has(day.getDay() + 1)) return day;
  }
  return null;
}

// MARK: Checks

/** What's missing before an automation can be saved, in words, or null. */
export function problem(automation) {
  if (!String(automation?.title ?? "").trim()) return "Give the automation a name.";
  const trigger = automation.trigger ?? {};
  if (trigger.kind === "shortcut" && !parseShortcut(trigger.shortcut)) return "Press the shortcut you want.";
  if (trigger.kind === "time" && !(Number.isInteger(trigger.time) && trigger.time >= 0 && trigger.time < 1440)) return "Choose a time of day.";
  if (automation.cantRun) return null;
  const steps = automation.steps ?? [];
  if (!steps.length) return "Add at least one step.";
  for (const [index, step] of steps.entries()) {
    const which = `Step ${index + 1}`;
    if (!STEP[step.type]) return `${which} isn't a step Lima knows.`;
    if (step.type === "openURLs") {
      if (!step.urls?.length) return `${which}: add an address to open.`;
      const bad = step.urls.find(url => { try { return !["http:", "https:"].includes(new URL(url).protocol); } catch { return true; } });
      if (bad) return `${which}: “${bad}” isn't a web address.`;
    }
    if (step.type === "openFolder" && !String(step.folder ?? "").trim()) return `${which}: choose a folder.`;
    if (step.type === "mcpTool" && !(step.connection && step.tool)) return `${which}: choose a connected tool.`;
  }
  return null;
}

/** "example.com" → "https://example.com/"; anything that isn't a web
 * address comes back unchanged (and `problem` names it). */
export function webAddress(text) {
  const value = String(text ?? "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(value)) return `https://${value}`;
  return value;
}

/** A file to keep or share: the automation without its run history. */
export function exportAutomation(automation) {
  const { runs: _runs, ...rest } = automation ?? {};
  const out = { format: "lima-automation", version: 1, ...rest };
  if (typeof out.recording === "string") {
    try { out.recording = JSON.parse(out.recording); } catch {}
  }
  return JSON.stringify(out, null, 2);
}

/** The recorded steps of a migrated Teach Lima recording, as labels. */
export function recordedSteps(automation) {
  try {
    const recording = typeof automation?.recording === "string" ? JSON.parse(automation.recording) : automation?.recording;
    return (recording?.steps ?? []).map(step => String(step.label ?? step.type ?? "Step"));
  } catch { return []; }
}
