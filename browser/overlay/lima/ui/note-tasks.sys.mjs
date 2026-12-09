/* Tasks with due dates. A to-do in a note gets its date as text at its
 * end, the way other Markdown apps write it:
 *
 *   - [ ] Send the deck 📅 2026-12-12
 *   - [ ] Call Sam 📅 2026-12-12 14:30
 *
 * `due:2026-12-12` is read the same. Today lists what's due, and a task can
 * go to Reminders with its date (NoteTasks.swift reads the same syntax for
 * `notes.tasks` and `notes_tasks`). Pure: `browser/tests` runs it. */

const DUE = /\s*(?:📅|📆|\bdue:)\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?\s*$/u;

/** A task's words without the date, its date ("YYYY-MM-DD") and time. */
export function taskDue(text) {
  const value = String(text ?? "");
  const match = DUE.exec(value);
  if (!match || !validDay(match[1])) return { text: value, due: null, time: null };
  const time = match[2] && /^([01]?\d|2[0-3]):[0-5]\d$/.test(match[2]) ? match[2].padStart(5, "0") : null;
  return { text: value.slice(0, match.index), due: match[1], time };
}

function validDay(iso) {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The task's text with its date set to `due` (and `time`), or removed. */
export function withDue(text, due, time = null) {
  const words = taskDue(text).text.replace(/\s+$/, "");
  return due ? `${words} 📅 ${due}${time ? ` ${time}` : ""}` : words;
}

export const isoDay = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** "overdue", "today", "tomorrow", "soon" (within a week) or "later". */
export function dueState(due, now = new Date()) {
  if (!due) return null;
  const today = isoDay(now);
  if (due < today) return "overdue";
  if (due === today) return "today";
  const tomorrow = isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12));
  if (due === tomorrow) return "tomorrow";
  const week = isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7, 12));
  return due <= week ? "soon" : "later";
}

/** A due date in words: "Today", "Tomorrow", "Overdue · Dec 2", "Fri, Dec 12". */
export function dueLabel(due, time = null, now = new Date(), locale = undefined) {
  const state = dueState(due, now);
  if (!state) return "";
  const [year, month, day] = due.split("-").map(Number);
  const date = new Date(year, month - 1, day, 12);
  const at = time ? ` ${time}` : "";
  if (state === "today") return `Today${at}`;
  if (state === "tomorrow") return `Tomorrow${at}`;
  const short = date.toLocaleDateString(locale, { month: "short", day: "numeric", ...(year !== now.getFullYear() ? { year: "numeric" } : {}) });
  if (state === "overdue") return `Overdue · ${short}`;
  return `${date.toLocaleDateString(locale, { weekday: "short" })}, ${short}${at}`;
}

/** Every to-do in Markdown: [{ line, text, done, due, time }] (code skipped). */
export function tasksIn(markdown) {
  const out = [];
  let fence = false;
  String(markdown ?? "").split(/\r?\n/).forEach((line, index) => {
    if (/^\s*```/.test(line)) { fence = !fence; return; }
    if (fence) return;
    const match = /^\s*(?:[-*+]|\d+\.)\s+\[( |x|X)\]\s+(.*)$/.exec(line);
    if (!match) return;
    const words = match[2].replace(/\s\^[A-Za-z0-9][A-Za-z0-9-]{1,39}\s*$/, "");
    const { text, due, time } = taskDue(words);
    out.push({ line: index, text: text.trim(), done: /x/i.test(match[1]), due, time });
  });
  return out;
}
