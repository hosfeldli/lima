/* Send To…: which places a page, selection or tab can go, and the small
 * readings they need (a time in the selection, JSON, a sum). Pure, so
 * `browser/tests` runs it in Node; LimaSendTo.sys.mjs does the sending. */

import { cleanLink } from "./formatter.sys.mjs";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Every place Send To offers, in menu order. `needs`: what it sends. */
export const TARGETS = [
  { id: "note", title: "New Note", icon: "note", needs: "any" },
  { id: "append", title: "Append to Note…", icon: "note", needs: "any" },
  { id: "reminder", title: "Reminders", icon: "bell", needs: "any" },
  { id: "calendar", title: "Calendar", icon: "calendar", needs: "any" },
  { id: "qr", title: "QR Code", icon: "qr", needs: "any" },
  { id: "calculator", title: "Calculator", icon: "calc", needs: "math" },
  { id: "format", title: "Format JSON and Copy", icon: "braces", needs: "json" },
  { id: "markdown", title: "Copy as Markdown Link", icon: "link", needs: "page" },
];

/** Whether `text` is JSON worth formatting (an object or array). */
export function looksLikeJSON(text) {
  const value = String(text ?? "").trim();
  if (!/^[[{]/.test(value) || value.length > 2_000_000) return false;
  try { const parsed = JSON.parse(value); return parsed !== null && typeof parsed === "object"; } catch { return false; }
}

/** Whether `text` reads as a sum or conversion ("12 * 4.5", "3 km in miles", "20% of 80"). */
export function looksLikeMath(text) {
  const value = String(text ?? "").trim();
  if (!value || value.length > 200 || !/\d/.test(value)) return false;
  return /^[-+*/×÷^%().,\d\s]+$/.test(value) && /\d\s*[-+*/×÷^%]\s*[\d(]/.test(value)
    || /^\d[\d.,]*\s*[a-z°$€£%]+\s+(in|to|as)\s+[a-z°$€£]+$/i.test(value)
    || /^\d[\d.,]*\s*%\s+of\s+\d/.test(value);
}

/** The targets for what was right-clicked: { text, url, title }. */
export function targetsFor({ text = "", url = "" } = {}) {
  const page = /^https?:/.test(url);
  return TARGETS.filter(target => target.needs === "any" ? !!(text.trim() || page)
    : target.needs === "math" ? looksLikeMath(text) : target.needs === "json" ? looksLikeJSON(text) : page && !text.trim());
}

/** "[Title](https://…)", escaping what Markdown would read. */
export function markdownLink(title, url) {
  const label = String(title || url).replace(/[\r\n]+/g, " ").replace(/([\[\]\\])/g, "\\$1").trim();
  // Shared links leave off tracking (utm_, fbclid…), like ⇧⌘C.
  url = /^https?:/i.test(String(url)) ? cleanLink(url)?.url ?? url : url;
  return `[${label}](${String(url).replace(/[()\s]/g, char => ({ "(": "%28", ")": "%29" })[char] ?? encodeURIComponent(char))})`;
}

/** The web links in a note's Markdown, in order, each once (at most `limit`). */
export function noteLinks(markdown, limit = 30) {
  const found = [];
  const text = String(markdown ?? "");
  for (const match of text.matchAll(/\[([^\]]*)\]\(<?(https?:\/\/[^\s)>]+)>?\)|<(https?:\/\/[^\s>]+)>|(?<![(<\w])(https?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"])/g)) {
    const url = match[2] ?? match[3] ?? match[4];
    if (url && !found.some(link => link.url === url)) found.push({ url, title: (match[1] ?? "").trim() });
    if (found.length >= limit) break;
  }
  return found;
}

/** A folder as a nested Markdown list: its pages, then each folder inside
 * as a bold line with its own pages indented under it.
 * `folder`: { title, links: [{ title, url }], folders: [folder] }. */
export function folderMarkdown(folder, depth = 0) {
  const pad = "  ".repeat(depth);
  const lines = (folder?.links ?? []).filter(link => /^https?:/.test(link.url)).map(link => `${pad}- ${markdownLink(link.title, link.url)}`);
  for (const child of folder?.folders ?? []) {
    const inside = folderMarkdown(child, depth + 1);
    lines.push(`${pad}- **${String(child.title || "Untitled folder").replace(/[*_]/g, "\\$&")}**`, ...(inside ? [inside] : []));
  }
  return lines.join("\n");
}

/** A short title for a reminder or event: the selection's first line, or the page's title. */
export function shortTitle({ text = "", title = "", url = "" } = {}) {
  const line = String(text).split(/\n/).map(part => part.trim()).find(Boolean) ?? "";
  const chosen = line || String(title).trim() || url;
  return chosen.length > 80 ? `${chosen.slice(0, 79).trimEnd()}…` : chosen;
}

function clock(match) {
  if (!match) return null;
  let hour = Number(match.hour);
  const minute = Number(match.minute ?? 0);
  const meridiem = match.meridiem?.toLowerCase();
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  if (!meridiem && !match.minute && !match.at) return null;
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

/** A time in plain text, from `now`: "tomorrow at 3pm", "Fri 10:30",
 * "Dec 5 2pm", "2026-12-05 14:00", "in 2 hours", "today 5pm", "noon".
 * { at (ms), allDay } or null. A date without a time is all day. */
export function parseWhen(text, now = new Date()) {
  const value = ` ${String(text ?? "").toLowerCase().replace(/\s+/g, " ")} `;
  const inMatch = value.match(/\sin (\d{1,3}) (minute|min|hour|hr|day)s?\s/);
  if (inMatch) {
    const amount = Number(inMatch[1]);
    const unit = inMatch[2].startsWith("d") ? 86_400_000 : inMatch[2].startsWith("h") ? 3_600_000 : 60_000;
    return { at: +now + amount * unit, allDay: false };
  }
  const timeMatch = value.match(/\s(?<at>at\s)?(?<hour>\d{1,2})(?::(?<minute>\d{2}))?\s?(?<meridiem>am|pm)?(?=[\s,.;!?)])/g);
  let time = null;
  for (const raw of timeMatch ?? []) {
    const groups = raw.match(/\s(?<at>at\s)?(?<hour>\d{1,2})(?::(?<minute>\d{2}))?\s?(?<meridiem>am|pm)?/)?.groups;
    time = clock(groups);
    if (time) break;
  }
  if (!time && /\snoon\s/.test(value)) time = { hour: 12, minute: 0 };
  if (!time && /\smidnight\s/.test(value)) time = { hour: 0, minute: 0 };

  let day = null;
  const iso = value.match(/\s(\d{4})-(\d{2})-(\d{2})(?:[t\s](\d{2}):(\d{2}))?/);
  if (iso) {
    day = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    if (iso[4]) time = { hour: Number(iso[4]), minute: Number(iso[5]) };
  }
  if (!day) {
    const named = value.match(/\s(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?\s/)
      ?? value.match(/\s(\d{1,2})(?:st|nd|rd|th)? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:,? (\d{4}))?\s/);
    if (named) {
      const monthFirst = MONTHS.includes(named[1]);
      const month = MONTHS.indexOf(monthFirst ? named[1] : named[2]);
      const date = Number(monthFirst ? named[2] : named[1]);
      const year = named[3] ? Number(named[3]) : now.getFullYear();
      day = new Date(year, month, date);
      if (!named[3] && +day < +new Date(now.getFullYear(), now.getMonth(), now.getDate())) day = new Date(year + 1, month, date);
    }
  }
  if (!day && /\s(today|tonight)\s/.test(value)) day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!day && /\stomorrow\s/.test(value)) day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (!day) {
    const weekday = value.match(/\s(next )?(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s/);
    if (weekday) {
      const want = WEEKDAYS.indexOf(weekday[2]);
      let ahead = (want - now.getDay() + 7) % 7;
      if (ahead === 0) ahead = 7;
      day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
    }
  }
  if (!day && !time) return null;
  if (!day) {
    day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    // A time already past today means tomorrow.
    if (time && new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.hour, time.minute) <= now) day.setDate(day.getDate() + 1);
  }
  if (!time && /\stonight\s/.test(value)) time = { hour: 20, minute: 0 };
  if (!time) return { at: +day, allDay: true };
  return { at: +new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.hour, time.minute), allDay: false };
}

/** When "Remind Me" choices fall, from `now`: [{ id, title, at }]. */
export function reminderTimes(now = new Date()) {
  const at = (days, hour) => +new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, 0);
  const tonight = now.getHours() < 19 ? at(0, 20) : null;
  return [
    { id: "hour", title: "In an Hour", at: +now + 3_600_000 },
    ...(tonight ? [{ id: "tonight", title: "This Evening", at: tonight }] : []),
    { id: "tomorrow", title: "Tomorrow Morning", at: at(1, 9) },
    { id: "none", title: "No Time", at: null },
  ];
}
