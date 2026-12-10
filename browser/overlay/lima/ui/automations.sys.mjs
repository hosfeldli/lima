/* Automations: what a step or trigger is called, how it reads in a list,
 * and the small rules both the editor (about:lima) and the browser that
 * runs them (LimaAutomations.sys.mjs) share. Pure, so `browser/tests` runs
 * it in Node. The runtime stores automations (native Automations.swift).
 *
 * An automation: { id, title, trigger, steps, enabled, cantRun?, recording? }
 *   trigger: { kind, shortcut?, time?, days?, every?, at?, sites?, auto? }
 *     command  ⌘K only          shortcut  ⌃⌥1-style key     launch  when Lima opens
 *     time     a time of day, on some days                   wake    when you come back to the Mac
 *     interval every N minutes (5–720), on some days         date    once, at a moment
 *     site     when a page on one of `sites` opens (by itself if `auto`, else from its address-bar icon)
 *   step:    { id, type, urls?, folder?, title?, template?, connection?, tool?, arguments?, seconds?, actions?, note?, function? }
 *     noteScript: `note` is a note's id, `function` a function in its scripts
 *     (onSchedule unless you chose another); it runs with that note's permissions.
 *     pageActions: urls[0] is the page; actions are clicks and typing
 *     ({ kind: "click" | "type", target, value? }) that Teach Lima recorded. */

export const STEP_TYPES = [
  { type: "openURLs", title: "Open Web Pages", icon: "web", description: "Opens each address in a new tab" },
  { type: "openFolder", title: "Open a Folder", icon: "folder", description: "Opens a sidebar folder and its first tab" },
  { type: "archiveFolder", title: "Archive a Folder", icon: "archive", description: "Closes a folder's tabs; they stay in History" },
  { type: "saveTabs", title: "Save Tabs to Notebook", icon: "notebook", description: "A note listing this window's open tabs" },
  { type: "dailyNote", title: "Create Today's Note", icon: "note", description: "A note from your template, once a day" },
  { type: "cleanup", title: "Clean Up Tabs", icon: "broom", description: "Closes duplicates and groups related tabs" },
  { type: "clearAll", title: "Clear All Tabs", icon: "broom", description: "Closes temporary tabs; Undo brings them back" },
  { type: "mcpTool", title: "Run a Connected Tool", icon: "integrations", description: "A tool from a connected app, with saved inputs" },
  { type: "notify", title: "Show a Notice", icon: "bell", description: "A note at the foot of the sidebar; it never takes focus" },
  { type: "wait", title: "Wait", icon: "clock", description: "Pauses before the next step" },
  { type: "copy", title: "Copy the Result", icon: "copy", description: "Copies what the step before it returned" },
  { type: "openToday", title: "Open Today", icon: "sun", description: "Your day: weather, events, mail and notes" },
  { type: "command", title: "Run a Lima Command", icon: "bolt", description: "Any ⌘K command that needs no typing, like New Note" },
  { type: "pageActions", title: "Do on a Page", icon: "web", description: "Clicks and typing you showed Lima with Teach Lima", taughtOnly: true },
  { type: "noteScript", title: "Run a Note Script", icon: "code", description: "A function from a note's script, in Lima's sandbox" },
];
export const STEP = Object.fromEntries(STEP_TYPES.map(step => [step.type, step]));

export const TRIGGERS = [
  { kind: "command", title: "From ⌘K", icon: "search", description: "Type its name in Lima Search" },
  { kind: "shortcut", title: "With a shortcut", icon: "keyboard", description: "Press keys you choose, in Lima" },
  { kind: "time", title: "At a time of day", icon: "clock", description: "On the days you pick, while Lima is open" },
  { kind: "interval", title: "Every few minutes", icon: "clock", description: "From every 5 minutes to every 12 hours" },
  { kind: "date", title: "Once, on a date", icon: "calendar", description: "One time, then it's done" },
  { kind: "site", title: "When a site opens", icon: "web", description: "From a bolt in the address field, or by itself" },
  { kind: "launch", title: "When Lima opens", icon: "lima", description: "Once, a few seconds after Lima opens" },
  { kind: "wake", title: "When you come back to your Mac", icon: "sun", description: "After it slept, or you were away 10 minutes" },
];

/* Creating an automation is a walkthrough: when it runs, what it does, then
 * a review with its name before Save. Opening one you saved starts at the
 * review, which links back to each page.
 *
 * Extension point: "logic" is where conditions go ("only on weekdays", "only
 * if this folder has tabs", later more). It's listed with `later: true`, so
 * the walkthrough skips it until it's built; the editor (automations.js)
 * draws a page for each entry that isn't `later`, in this order, and checks
 * it with pageProblem. To build it: drop `later`, add its case to
 * pageProblem, and draw it in automations.js's PAGES. Conditions saved by
 * earlier versions keep running (conditionProblem) and show on the review. */
export const WALKTHROUGH = [
  { id: "trigger", title: "When should it run?", short: "When" },
  { id: "logic", title: "Only when…", short: "Only when", later: true },
  { id: "steps", title: "What should it do?", short: "Then" },
  { id: "review", title: "Name it and save", short: "Review" },
];

/** The walkthrough's pages, in order, without the ones still to come. */
export const walkthroughPages = () => WALKTHROUGH.filter(page => !page.later);

/** Triggers that run on a clock while Lima is open. */
export const SCHEDULED = new Set(["time", "interval", "date"]);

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
    case "archiveFolder": return step.folder ? `Archive the “${step.folder}” folder` : "Archive a folder";
    case "saveTabs": return "Save tabs to the Notebook";
    case "notify": return step.title ? `Show “${String(step.title).slice(0, 40)}”` : "Show a notice";
    case "wait": return `Wait ${duration(step.seconds ?? 0)}`;
    case "openToday": return "Open Today";
    case "dailyNote": return "Create today's note";
    case "cleanup": return "Clean up tabs";
    case "clearAll": return "Clear all tabs";
    case "mcpTool": return toolName || step.tool ? `Run ${toolName || step.tool}` : "Run a connected tool";
    case "copy": return step.template && step.template !== "{result}" ? "Copy text" : "Copy the result";
    case "command": return step.title ? `Run “${step.title}”` : "Run a Lima command";
    case "noteScript": return step.title ? `Run ${step.function || "onSchedule"} in “${step.title}”` : "Run a note script";
    case "pageActions": {
      const actions = step.actions ?? [];
      const first = actions.slice(0, 2).map(actionSummary).join(", ");
      return `On ${hostOf(step.urls?.[0] ?? "") || "a page"}, ${first || "do nothing"}${actions.length > 2 ? ` and ${actions.length - 2} more` : ""}`;
    }
    default: return "A step Lima doesn't know";
  }
}

/** "30 seconds", "2 minutes", "1 hour 30 minutes". */
export function duration(seconds) {
  const value = Math.max(0, Math.round(Number(seconds) || 0));
  if (value < 60) return `${value} ${value === 1 ? "second" : "seconds"}`;
  const minutes = Math.round(value / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return `${hours} ${hours === 1 ? "hour" : "hours"}${rest ? ` ${rest} ${rest === 1 ? "minute" : "minutes"}` : ""}`;
}

function daysText(days) {
  const sorted = [...new Set(days ?? [])].sort();
  return !sorted.length || sorted.length === 7 ? "" : sorted.join() === "2,3,4,5,6" ? "weekdays"
    : sorted.join() === "1,7" ? "weekends" : list(sorted.map(day => DAY_NAMES[day - 1]));
}

/** "Thu, Dec 3 at 9:00 AM". */
export function dateText(ms) {
  const date = new Date(ms);
  return `${date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} at ${clockTime(date.getHours() * 60 + date.getMinutes())}`;
}

/** "From ⌘K", "⌃⌥1", "Weekdays at 9:00 AM", "Every 30 minutes", "When Lima opens". */
export function triggerSummary(trigger) {
  switch (trigger?.kind) {
    case "shortcut": return trigger.shortcut ? `With ${trigger.shortcut}` : "With a shortcut";
    case "time": {
      if (!Number.isInteger(trigger.time)) return "At a time of day";
      const days = daysText(trigger.days);
      return `${days ? days[0].toUpperCase() + days.slice(1) : "Every day"} at ${clockTime(trigger.time)}`;
    }
    case "interval": {
      if (!Number.isInteger(trigger.every)) return "Every few minutes";
      const days = daysText(trigger.days);
      return `Every ${duration(trigger.every * 60).replace(/^1 (hour|minute)$/, "$1")}${days ? ` on ${days}` : ""}`;
    }
    case "date": return Number.isFinite(trigger.at) ? `Once, ${dateText(trigger.at)}` : "Once, on a date";
    case "site": {
      const sites = trigger.sites ?? [];
      const where = sites.length ? (sites.length > 2 ? `${sites.slice(0, 2).join(", ")} and ${sites.length - 2} more` : sites.join(" or ")) : "a site";
      return trigger.auto ? `When you open ${where}` : `On ${where}`;
    }
    case "launch": return "When Lima opens";
    case "wake": return "When you come back to your Mac";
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

/** The next time a scheduled trigger is due after `after`, or null. An
 * interval counts from midnight (every 30 minutes: 9:00, 9:30, …), so its
 * next run is the same however long Lima has been open. */
export function nextDue(trigger, after = new Date()) {
  const days = trigger?.days?.length ? new Set(trigger.days) : null;
  if (trigger?.kind === "date") return Number.isFinite(trigger.at) && trigger.at > +after ? new Date(trigger.at) : null;
  if (trigger?.kind === "interval") {
    if (!Number.isInteger(trigger.every) || trigger.every < 1) return null;
    for (let offset = 0; offset <= 7; offset++) {
      const midnight = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset);
      if (days && !days.has(midnight.getDay() + 1)) continue;
      const since = Math.max(0, (after - midnight) / 60_000);
      const slot = offset === 0 ? Math.floor(since / trigger.every) + 1 : 0;
      const next = new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate(), 0, slot * trigger.every);
      if (next.getDate() === midnight.getDate() && next > after) return next;
    }
    return null;
  }
  if (trigger?.kind !== "time" || !Number.isInteger(trigger.time)) return null;
  for (let offset = 0; offset <= 7; offset++) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset, Math.floor(trigger.time / 60), trigger.time % 60);
    if (day <= after) continue;
    if (!days || days.has(day.getDay() + 1)) return day;
  }
  return null;
}

/** Scheduled automations by their next run: [{ automation, at }]. */
export function upcoming(automations, now = new Date()) {
  return (automations ?? []).filter(item => item.enabled !== false && !item.cantRun && SCHEDULED.has(item.trigger?.kind))
    .map(automation => ({ automation, at: nextDue(automation.trigger, now) }))
    .filter(item => item.at).sort((a, b) => a.at - b.at);
}

// MARK: Sites

/** "https://www.Example.com/team/" → "example.com/team", or "" when it isn't a site. */
export function siteKey(text) {
  const value = String(text ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[^\s?#]*)?$/.test(value) && value.length <= 200 ? value : "";
}

/** Whether `url` is on one of a site trigger's sites: the host or any
 * subdomain, and the path when the site names one. */
export function siteMatches(trigger, url) {
  if (trigger?.kind !== "site") return false;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (!["http:", "https:"].includes(parsed.protocol)) return false;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const path = parsed.pathname.toLowerCase();
  return (trigger.sites ?? []).some(site => {
    const key = siteKey(site);
    if (!key) return false;
    const [siteHost, ...rest] = key.split("/");
    const sitePath = rest.length ? `/${rest.join("/")}` : "";
    if (host !== siteHost && !host.endsWith(`.${siteHost}`)) return false;
    return !sitePath || path === sitePath || path.startsWith(`${sitePath}/`);
  });
}

// MARK: Checks

/** What's missing before an automation can be saved, in words, or null. */
export function problem(automation) {
  if (!String(automation?.title ?? "").trim()) return "Give the automation a name.";
  return triggerProblem(automation.trigger) ?? stepsProblem(automation);
}

/** What one page of the walkthrough still needs, or null. */
export function pageProblem(page, automation) {
  if (page === "trigger") return triggerProblem(automation?.trigger);
  if (page === "steps") return stepsProblem(automation);
  return problem(automation);
}

/** One sentence for the review: "Weekdays at 9:00 AM, Lima will open Today, then create today's note." */
export function automationSentence(automation) {
  const steps = (automation?.steps ?? []).map(step => stepSummary(step).replace(/^\w/, c => c.toLowerCase()));
  const when = triggerSummary(automation?.trigger);
  if (!steps.length) return `${when}, Lima does nothing yet.`;
  const list = steps.length === 1 ? steps[0] : `${steps.slice(0, -1).join(", ")}, then ${steps.at(-1)}`;
  return `${when}, Lima will ${list}.`;
}

function triggerProblem(trigger) {
  trigger ??= {};
  if (trigger.kind === "shortcut" && !parseShortcut(trigger.shortcut)) return "Press the shortcut you want.";
  if (trigger.kind === "time" && !(Number.isInteger(trigger.time) && trigger.time >= 0 && trigger.time < 1440)) return "Choose a time of day.";
  if (trigger.kind === "interval" && !(Number.isInteger(trigger.every) && trigger.every >= 5 && trigger.every <= 720)) {
    return "Choose how often, from every 5 minutes to every 12 hours.";
  }
  if (trigger.kind === "date" && !(Number.isFinite(trigger.at) && trigger.at > 0)) return "Choose a date and time.";
  if (trigger.kind === "site") {
    const sites = (trigger.sites ?? []).filter(site => String(site).trim());
    if (!sites.length) return "Add a site, like example.com.";
    const bad = sites.find(site => !siteKey(site));
    if (bad) return `“${bad}” isn't a site.`;
  }
  if (!TRIGGERS.some(item => item.kind === (trigger.kind ?? "command"))) return "Choose when it runs.";
  return null;
}

function stepsProblem(automation) {
  if (automation?.cantRun) return null;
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
    if (["openFolder", "archiveFolder"].includes(step.type) && !String(step.folder ?? "").trim()) return `${which}: choose a folder.`;
    if (step.type === "notify" && !String(step.title ?? "").trim()) return `${which}: write what the notice says.`;
    if (step.type === "wait" && !(Number.isInteger(step.seconds) && step.seconds >= 1 && step.seconds <= 600)) return `${which}: wait from 1 second to 10 minutes.`;
    if (step.type === "mcpTool" && !(step.connection && step.tool)) return `${which}: choose a connected tool.`;
    if (step.type === "command" && !String(step.command ?? "").trim()) return `${which}: choose a command.`;
    if (step.type === "noteScript") {
      if (!String(step.note ?? "").trim()) return `${which}: choose a note with a script.`;
      if (step.function && !/^[A-Za-z_$][\w$]{0,39}$/.test(step.function)) return `${which}: “${step.function}” isn't a function name.`;
    }
    if (step.type === "pageActions") {
      try { if (!["http:", "https:"].includes(new URL(step.urls?.[0]).protocol)) throw new Error(); } catch { return `${which}: the page's address is missing.`; }
      if (!step.actions?.length) return `${which}: there's nothing left to do on the page.`;
    }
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

// MARK: Conditions, consequences, retries

/** Triggers you start yourself: they run whatever the conditions say. */
export const BY_HAND = new Set(["command", "toolbar", "preview", "retry"]);

/** "Only on weekdays", "Only if “Work” has tabs": the conditions in words. */
export function conditionSummary(conditions) {
  const parts = [];
  const days = daysText(conditions?.days);
  if (days) parts.push(`on ${days}`);
  if (String(conditions?.folderHasTabs ?? "").trim()) parts.push(`if “${conditions.folderHasTabs.trim()}” has tabs`);
  return parts.length ? `Only ${parts.join(" and ")}` : "";
}

/** Why a due automation skips this run, or null when it runs.
 * `folderTabs(name)` counts the open tabs in a sidebar folder (null when there's no such folder). */
export function conditionProblem(automation, { now = new Date(), folderTabs = () => null } = {}) {
  const conditions = automation?.conditions;
  if (!conditions) return null;
  if (conditions.days?.length && !conditions.days.includes(now.getDay() + 1)) return `${conditionSummary({ days: conditions.days })}`;
  const folder = String(conditions.folderHasTabs ?? "").trim();
  if (folder && !(folderTabs(folder) > 0)) return `Only if “${folder}” has tabs`;
  return null;
}

const tabs = count => `${count} ${count === 1 ? "tab" : "tabs"}`;

/** What a step will do right now, in one sentence, from what the browser
 * sees (`facts`: folderTabs(name), temporaryTabs, commandTitle(id),
 * toolName). Marks steps that close or change things with `changes`. */
export function consequence(step, facts = {}) {
  const folderCount = name => facts.folderTabs?.(String(name ?? "").trim()) ?? null;
  if (["openFolder", "archiveFolder"].includes(step?.type) && !String(step.folder ?? "").trim()) {
    return { text: "Choose a folder for this step.", changes: false, problem: true };
  }
  switch (step?.type) {
    case "openURLs": {
      const count = (step.urls ?? []).length;
      return { text: `Opens ${tabs(count)}: ${stepSummary(step).replace(/^Open /, "")}.`, changes: false };
    }
    case "openFolder": {
      const count = folderCount(step.folder);
      return { text: count === null ? `There's no folder named “${step.folder}” now, so this step would stop.` : `Shows “${step.folder}” and its first tab (${tabs(count)}).`,
        changes: false, problem: count === null };
    }
    case "archiveFolder": {
      const count = folderCount(step.folder);
      return { text: count === null ? `There's no folder named “${step.folder}” now, so this step would stop.`
        : `Closes the ${tabs(count)} in “${step.folder}”. They stay in History; Undo brings them back.`, changes: true, problem: count === null };
    }
    case "clearAll": {
      const count = facts.temporaryTabs ?? 0;
      return { text: count ? `Closes ${tabs(count)} that ${count === 1 ? "isn't" : "aren't"} pinned or in a folder (the one you're on, split views and calls stay). Undo brings them back.`
        : "No temporary tabs to close right now.", changes: count > 0 };
    }
    case "cleanup": {
      const count = facts.temporaryTabs ?? 0;
      return { text: `Tidies ${tabs(count)}: closes duplicates and groups related ones. Undo puts them back.`, changes: count > 0 };
    }
    case "saveTabs": return { text: "Adds a note listing this window's open pages.", changes: false };
    case "dailyNote": return { text: "Opens today's note, making it from your template if it isn't there yet.", changes: false };
    case "notify": return { text: `Shows “${String(step.title ?? "").slice(0, 60)}” at the foot of the sidebar.`, changes: false };
    case "wait": return { text: `Waits ${duration(step.seconds ?? 0)}.`, changes: false };
    case "copy": return { text: "Replaces what's on your clipboard.", changes: true };
    case "openToday": return { text: "Opens Today.", changes: false };
    case "mcpTool": return { text: `Runs ${facts.toolName || step.tool || "a tool"} in a connected app, with the access you gave it. What it changes is up to that app.`, changes: true };
    case "command": {
      const title = facts.commandTitle?.(step.command);
      return title ? { text: `Runs “${title}”, as ⌘K would.`, changes: true } : { text: "That command isn't available, so this step would stop.", changes: false, problem: true };
    }
    case "noteScript": return { text: `Runs ${step.function || "onSchedule"} from the scripts in “${step.title || "a note"}”, in Lima's sandbox, with only the permissions you gave that note.`,
      changes: true };
    case "pageActions": {
      const count = (step.actions ?? []).length;
      return { text: `Opens ${hostOf(step.urls?.[0] ?? "")} (or uses its tab) and does ${count === 1 ? "one thing" : `${count} things`} there: ${(step.actions ?? []).map(actionSummary).join(", ")}.`,
        changes: (step.actions ?? []).some(action => action.kind === "click") };
    }
    default: return { text: "Lima doesn't know this step.", changes: false, problem: true };
  }
}

// MARK: Teach Lima
//
// You show Lima what to do once and it writes the steps: it watches the
// ⌘K commands you run, the pages you open, the folders you open, and your
// clicks and typing on web pages (never in a password field), until you
// press Done. Then the automation opens in the editor, where you can change
// any step and choose when it runs. LimaAutomations records; these turn
// what it saw into steps.

/** What a recorded click or typing says: “Export”, “the Search field”. */
export function targetName(target = {}) {
  const words = String(target.text || target.label || "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (words) return `“${words}”`;
  if (target.tag === "input" || target.tag === "textarea") return "a field";
  return target.tag ? `a ${target.tag === "a" ? "link" : target.tag}` : "something";
}

/** "click “Export”", "type “weekly” in “Search”". */
export function actionSummary(action = {}) {
  if (action.kind === "type") return `type “${String(action.value ?? "").slice(0, 30)}” in ${targetName(action.target)}`;
  if (action.kind === "key") return `press ${action.value === "Enter" ? "Return" : action.value}`;
  return `click ${targetName(action.target)}`;
}

/** The steps for what Teach Lima saw, in order. `events`:
 *   { kind: "open", url }          a page you went to (address field, new tab, a link elsewhere)
 *   { kind: "command", id, title } a ⌘K command you ran
 *   { kind: "folder", folder }     a sidebar folder you opened
 *   { kind: "page", url, action }  a click or typing on a page
 * Pages opened in a row share one step; clicks and typing on one page are
 * one "Do on a Page" step, which opens the page itself, so opening it just
 * before is left out. Typing in one field keeps only the last value, and a
 * Return after typing is kept. */
export function teachSteps(events = [], { makeId = () => crypto.randomUUID() } = {}) {
  const steps = [];
  const last = () => steps.at(-1);
  const pageOf = url => { try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return url; } };
  for (const event of events) {
    if (event.kind === "open" && /^https?:/.test(event.url ?? "")) {
      if (last()?.type === "openURLs") { if (!last().urls.includes(event.url)) last().urls.push(event.url); }
      else steps.push({ id: makeId(), type: "openURLs", urls: [event.url] });
    } else if (event.kind === "command" && event.id) {
      steps.push({ id: makeId(), type: "command", command: event.id, title: event.title || undefined });
    } else if (event.kind === "folder" && event.folder) {
      if (!(last()?.type === "openFolder" && last().folder === event.folder)) steps.push({ id: makeId(), type: "openFolder", folder: event.folder });
    } else if (event.kind === "page" && event.action && /^https?:/.test(event.url ?? "")) {
      let step = last();
      if (!(step?.type === "pageActions" && pageOf(step.urls[0]) === pageOf(event.url))) {
        // The page step opens the page itself.
        if (step?.type === "openURLs") {
          step.urls = step.urls.filter(url => pageOf(url) !== pageOf(event.url));
          if (!step.urls.length) steps.pop();
        }
        step = { id: makeId(), type: "pageActions", urls: [event.url], actions: [] };
        steps.push(step);
      }
      const action = { kind: event.action.kind, target: event.action.target ?? {}, ...(event.action.value != null ? { value: String(event.action.value) } : {}) };
      const previous = step.actions.at(-1);
      if (action.kind === "type" && previous?.kind === "type" && sameTarget(previous.target, action.target)) step.actions[step.actions.length - 1] = action;
      // The same value again (a field's change after its Return) adds nothing.
      else if (action.kind === "type" && step.actions.some(done => done.kind === "type" && sameTarget(done.target, action.target) && done.value === action.value)) continue;
      else step.actions.push(action);
    }
  }
  return steps.filter(step => step.type !== "openURLs" || step.urls.length).slice(0, 20);
}

function sameTarget(a = {}, b = {}) {
  return (a.selector || "") === (b.selector || "") && (a.label || "") === (b.label || "") && (a.id || "") === (b.id || "");
}

/** A name for what you taught, from its first steps. */
export function teachTitle(steps = []) {
  const first = steps[0];
  if (!first) return "";
  if (first.type === "pageActions") return `On ${hostOf(first.urls[0])}`.slice(0, 80);
  return stepSummary(first).slice(0, 80);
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
