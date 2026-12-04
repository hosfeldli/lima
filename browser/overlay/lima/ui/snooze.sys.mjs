/* Tab snoozing, as data: when each choice wakes, how it reads, and which
 * snoozed tabs are due. Pure (local time from `Date`), so node tests it. A
 * snoozed tab is { id, url, title, until, at, state?, userContextId? }. */

const HOUR = 3_600_000;
/** Mornings start at 9, evenings at 6. */
export const MORNING = 9, EVENING = 18;
/** At most this many snoozed tabs are kept. */
export const MAX_SNOOZED = 200;

const at = (base, days, hour) => {
  const date = new Date(base);
  date.setDate(date.getDate() + days);
  date.setHours(hour, 0, 0, 0);
  return date.getTime();
};

/** The snooze menu's choices for `now`: Later Today (three hours, on the
 * quarter hour), This Evening (before 5 pm), Tomorrow, This Weekend (Monday
 * to Thursday) and Next Week, each with the time it wakes. */
export function snoozeChoices(now = Date.now()) {
  const date = new Date(now);
  const hour = date.getHours();
  const later = Math.ceil((now + 3 * HOUR) / (15 * 60_000)) * 15 * 60_000;
  const day = date.getDay();
  const choices = [];
  if (new Date(later).getDate() === date.getDate()) choices.push({ id: "later", label: "Later Today", until: later });
  if (hour < EVENING - 1) choices.push({ id: "evening", label: "This Evening", until: at(now, 0, EVENING) });
  choices.push({ id: "tomorrow", label: "Tomorrow", until: at(now, 1, MORNING) });
  if (day >= 1 && day <= 4) choices.push({ id: "weekend", label: "This Weekend", until: at(now, 6 - day, MORNING) });
  choices.push({ id: "week", label: "Next Week", until: at(now, ((8 - day) % 7) || 7, MORNING) });
  return choices;
}

/** "6:00 PM", "Tomorrow, 9:00 AM", "Saturday, 9:00 AM" or "Dec 14, 9:00 AM". */
export function wakeLabel(until, now = Date.now()) {
  const time = new Date(until).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const day = new Date(until);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((day - start) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return `Tomorrow, ${time}`;
  if (days < 7) return `${new Date(until).toLocaleDateString(undefined, { weekday: "long" })}, ${time}`;
  return `${new Date(until).toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

/** Splits snoozed tabs into those due by `now` (oldest wake first) and the rest. */
export function dueSnoozes(list, now = Date.now()) {
  const due = [], waiting = [];
  for (const item of list) (Number(item?.until) <= now ? due : waiting).push(item);
  due.sort((a, b) => a.until - b.until);
  return { due, waiting };
}

/** How long until the next one wakes, in ms, or null when none waits. Long
 * waits are checked again within an hour, so a Mac that slept catches up. */
export function nextCheck(list, now = Date.now()) {
  const times = list.map(item => Number(item?.until)).filter(Number.isFinite);
  if (!times.length) return null;
  return Math.max(1000, Math.min(HOUR, Math.min(...times) - now));
}

/** A snoozed tab as it's saved: only web pages, with sane sizes. */
export function snoozeRecord({ id, url, title, until, at: when = Date.now(), state = null, userContextId = 0 }) {
  if (!/^https?:\/\//.test(String(url ?? "")) || !Number.isFinite(until)) return null;
  return { id: String(id), url: String(url).slice(0, 4096), title: String(title || url).slice(0, 300), until, at: when,
    userContextId: Number(userContextId) || 0, ...state ? { state } : {} };
}
