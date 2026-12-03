/* What Lima reads from an open Gmail or Google Calendar tab, and nothing
 * more: the inbox's unread count, the newest unread messages (sender,
 * subject, a line of preview) and the next two days of events with their
 * join links. It runs in the page's own process (LimaPageChild) only when
 * the Google connection is on in Settings → Integrations, and the result
 * stays on this Mac.
 *
 * The page readers take a document; the text helpers are pure, so
 * `browser/tests/google-readers.test.mjs` runs them in Node and
 * `browser/tests/google_essentials.py` runs the readers on saved pages. */

export const GOOGLE_ORIGINS = { mail: "https://mail.google.com", calendar: "https://calendar.google.com" };

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const SHORT_MONTHS = MONTHS.map(month => month.slice(0, 3));
const DAY_MS = 86_400_000;

/** "Inbox (1,204)", "Inbox 3 unread", "12 unread" or "Inbox 7" → the count, or null. */
export function readCount(value) {
  const text = String(value ?? "").replace(/[  ]/g, " ").trim();
  if (!text) return null;
  const digits = text.match(/\((\d[\d,. ]*)\)/)?.[1] ?? text.match(/\b(\d[\d,. ]*?)\s+unread\b/i)?.[1] ??
    text.match(/^inbox\s+(\d[\d,.]*)$/i)?.[1];
  if (!digits) return null;
  const count = Number(digits.replace(/\D/g, ""));
  return Number.isSafeInteger(count) ? count : null;
}

/** The Gmail account a page belongs to ("/mail/u/1/" → 1). */
export function accountIndex(pathname) {
  return Number(String(pathname ?? "").match(/\/u\/(\d+)\//)?.[1] ?? 0);
}

/** The first video-call address in some text: Google Meet, Zoom, Teams, Webex or Whereby. */
export function meetingLink(text) {
  const found = String(text ?? "").match(
    /(?<![\w./-])https?:\/\/(?:meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}|(?:[\w-]+\.)?zoom\.us\/(?:j|my|w)\/[\w?=&.-]+|teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet)\/[^\s"'<>),]+|[\w-]+\.webex\.com\/[^\s"'<>),]+|whereby\.com\/[\w-]+)/i);
  if (found) return found[0].replace(/[.,;]+$/, "");
  // Calendar often shows a Meet code without its address.
  const code = String(text ?? "").match(/(?:^|[\s(])meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\b/i);
  return code ? `https://meet.google.com/${code[1].toLowerCase()}` : null;
}

/** "10am", "10:30 a.m.", "14:05" → minutes after midnight, or NaN. */
export function clockMinutes(text) {
  const match = String(text ?? "").trim().match(/^(\d{1,2})(?:[:.](\d{2}))?\s*([ap])?\.?\s*(?:m\.?)?$/i);
  if (!match) return NaN;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const half = match[3]?.toLowerCase();
  if (minute > 59) return NaN;
  if (half) {
    if (hour < 1 || hour > 12) return NaN;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  } else if (hour > 23 || match[2] === undefined) return NaN;
  return hour * 60 + minute;
}

/** The calendar day a label names ("December 3, 2026", "Dec 3", "3 December 2026"),
 * as local midnight, or null. A date without a year is the nearest one. */
export function labelDate(label, now = new Date()) {
  const text = String(label ?? "");
  const named = `(${MONTHS.join("|")}|${SHORT_MONTHS.join("|")})\\.?`;
  let month, day, year;
  let match = text.match(new RegExp(`\\b${named}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, "i"));
  if (match) [month, day, year] = [match[1], match[2], match[3]];
  else {
    match = text.match(new RegExp(`\\b(\\d{1,2})\\.?\\s+${named}(?:,?\\s+(\\d{4}))?\\b`, "i"));
    if (match) [day, month, year] = [match[1], match[2], match[3]];
  }
  if (!match) return null;
  const index = SHORT_MONTHS.indexOf(month.toLowerCase().slice(0, 3));
  const base = new Date(now);
  let date = new Date(Number(year ?? base.getFullYear()), index, Number(day));
  if (!year) {
    // "January 2" read on December 30 is next year's.
    const shift = (date - base) / DAY_MS;
    if (shift < -180) date = new Date(base.getFullYear() + 1, index, Number(day));
    else if (shift > 180) date = new Date(base.getFullYear() - 1, index, Number(day));
  }
  return date.getMonth() === index ? date : null;
}

const TIME = String.raw`\d{1,2}(?:[:.]\d{2})?\s*(?:[ap]\.?\s*m\.?)?`;

/** One event chip's words, as Google Calendar reads them to a screen reader:
 * "10am to 10:30am, Standup, Liam, Accepted, Room 4, December 3, 2026".
 * Returns { title, startsAt, endsAt, allDay } or null. */
export function parseEventLabel(label, now = new Date()) {
  const text = String(label ?? "").replace(/[  ]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const date = labelDate(text, now);
  if (!date) return null;
  const parts = text.split(/,\s*/);
  const allDay = /^all[ -]day\b/i.test(text);
  const range = text.match(new RegExp(`(${TIME})\\s*(?:to|–|—|-|until)\\s*(${TIME})`, "i"));
  const single = range ? null : text.match(new RegExp(`(?:^|,\\s*)(?:starts at\\s+)?(${TIME})(?=,|$)`, "i"));
  let start = NaN, end = NaN;
  if (range) {
    const read = value => clockMinutes(/^\d{1,2}$/.test(value.trim()) ? `${value.trim()}:00` : value);
    const [from, to] = [range[1].trim(), range[2].trim()];
    end = read(to);
    // "10 to 10:30am" or "11:30 to 1pm": the start takes the end's half of
    // the day, or the other half when that would start after the end.
    const half = to.match(/([ap])\.?\s*m/i)?.[1]?.toLowerCase();
    if (half && !/[ap]\.?\s*m/i.test(from)) {
      const same = clockMinutes(`${from} ${half}m`);
      start = Number.isFinite(same) && same <= end ? same : clockMinutes(`${from} ${half === "a" ? "p" : "a"}m`);
    } else start = read(from);
  } else if (single) start = clockMinutes(single[1]);
  if (!allDay && !Number.isFinite(start)) return null;
  const at = minutes => new Date(date.getFullYear(), date.getMonth(), date.getDate(), Math.floor(minutes / 60), minutes % 60).getTime();
  const startsAt = allDay ? date.getTime() : at(start);
  let endsAt = allDay ? date.getTime() + DAY_MS : Number.isFinite(end) ? at(end) : null;
  if (endsAt !== null && endsAt <= startsAt) endsAt += DAY_MS;
  // The title is the part after the times; failing that, the first part
  // that isn't a time, a date, a status or a weekday.
  const skip = part => !part || new RegExp(`^(?:${TIME})`, "i").test(part) || /^all[ -]day$/i.test(part) || labelDate(part, now) ||
    /^\d{4}$/.test(part) || /^(?:accepted|declined|tentative|needs rsvp|maybe|busy|free|no title|calendar:.*|organizer:.*|location:.*)$/i.test(part) ||
    /^(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(part);
  const timeIndex = parts.findIndex(part => new RegExp(`^(?:${TIME})`, "i").test(part) || /^all[ -]day$/i.test(part));
  const after = timeIndex >= 0 ? parts.slice(timeIndex + 1) : parts;
  const title = (after.find(part => !skip(part.trim())) ?? "").trim();
  return { title: title.slice(0, 140) || "(No title)", startsAt, endsAt, allDay };
}

/** Where an event opens in Google Calendar, from its chip's id. */
export function eventLink(eid, account = 0) {
  if (!/^[\w-]{8,}={0,2}$/.test(String(eid ?? ""))) return null;
  return `https://calendar.google.com/calendar/u/${account}/r/event?eid=${eid}`;
}

const clean = text => String(text ?? "").replace(/\s+/g, " ").trim();

/** The inbox: { unread, previews, account } or null when the page isn't an
 * inbox yet. `location` stands in for a saved page's address in tests. */
export function readMail(doc, { location = doc.location } = {}) {
  if (location?.origin !== GOOGLE_ORIGINS.mail) return null;
  const account = accountIndex(location.pathname);
  const inInbox = /^(?:#inbox(?:$|[/?])|#?$)/.test(location.hash ?? "");
  const previews = [];
  if (inInbox) {
    for (const row of doc.querySelectorAll("tr.zA.zE")) {
      if (previews.length >= 12) break;
      // Unread rows show the sender bold (.zF), read ones plain (.yP).
      const sender = row.querySelector(".zF, .yP, span[email]");
      const subject = row.querySelector(".bog, .bqe");
      const marker = row.querySelector("[data-legacy-thread-id], [data-thread-id]");
      const legacy = marker?.getAttribute("data-legacy-thread-id");
      const id = legacy || marker?.getAttribute("data-thread-id")?.replace(/^#/, "") || row.id;
      if (!id || !sender || !subject) continue;
      const when = row.querySelector(".xW span[title], td.xW [title]")?.getAttribute("title") ?? "";
      const receivedAt = Date.parse(when.replace(/\s+at\s+/i, " ").replace(/[ ]/g, " "));
      previews.push({
        id,
        subject: clean(subject.textContent).slice(0, 200) || "(No subject)",
        sender: clean(sender.getAttribute("name") || sender.textContent).slice(0, 160),
        snippet: clean(row.querySelector(".y2")?.textContent).replace(/^[-–—]\s*/, "").slice(0, 200),
        receivedAt: Number.isFinite(receivedAt) ? receivedAt : null,
        link: legacy ? `https://mail.google.com/mail/u/${account}/#inbox/${legacy}` : null,
      });
    }
  }
  const result = unread => ({ unread, previews, account });
  // The Inbox link in the left column carries the count in its label.
  for (const link of doc.querySelectorAll('a[href$="#inbox"]')) {
    const labels = [link.getAttribute("aria-label"), link.getAttribute("title"), link.closest("[data-tooltip]")?.getAttribute("data-tooltip"),
      link.textContent];
    for (const text of labels) {
      const count = readCount(text);
      if (count !== null) return result(count);
    }
    const badge = link.closest(".aim, .TO")?.querySelector(".bsU");
    if (badge && readCount(`(${badge.textContent})`) !== null) return result(readCount(`(${badge.textContent})`));
    if (/^inbox$/i.test(clean(link.textContent))) return result(0);
  }
  // Otherwise the window title: "Inbox (3) - you@gmail.com - Gmail".
  if (/^inbox\b/i.test(doc.title ?? "")) return result(readCount(doc.title) ?? 0);
  return null;
}

/** Events from now to the end of tomorrow: { meetings, account } or null
 * when the page shows no events yet. */
export function readCalendar(doc, { now = Date.now(), location = doc.location } = {}) {
  if (location?.origin !== GOOGLE_ORIGINS.calendar) return null;
  const account = accountIndex(location.pathname);
  const today = new Date(now);
  const horizon = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2).getTime();
  const meetings = new Map();
  let sawEvent = false;
  for (const node of doc.querySelectorAll("[data-eventid], [data-event-id]")) {
    const eid = node.getAttribute("data-eventid") ?? node.getAttribute("data-event-id");
    // Screen-reader text first (it holds the whole event), then the label.
    const words = [node.getAttribute("aria-label"), node.querySelector(".XuJrye, [role=presentation] + div")?.textContent, node.textContent]
      .map(clean).find(text => text && labelDate(text, today));
    let parsed = words ? parseEventLabel(words, today) : null;
    const startAttr = node.getAttribute("data-event-start") ?? node.getAttribute("data-start-time") ?? node.querySelector("time[datetime]")?.getAttribute("datetime");
    if (startAttr) {
      const start = /^\d{10,13}$/.test(startAttr) ? Number(startAttr) * (startAttr.length === 10 ? 1000 : 1) : Date.parse(startAttr);
      const endAttr = node.getAttribute("data-event-end") ?? node.getAttribute("data-end-time");
      const end = endAttr ? (/^\d{10,13}$/.test(endAttr) ? Number(endAttr) * (endAttr.length === 10 ? 1000 : 1) : Date.parse(endAttr)) : NaN;
      if (Number.isFinite(start)) parsed = { title: parsed?.title ?? clean(node.getAttribute("data-event-title")) ?? "", ...parsed, startsAt: start,
        endsAt: Number.isFinite(end) ? end : parsed?.endsAt ?? null, allDay: false };
    }
    if (!parsed) continue;
    sawEvent = true;
    const title = clean(node.getAttribute("data-event-title")) || parsed.title;
    const endsAt = parsed.endsAt ?? parsed.startsAt + 30 * 60_000;
    if (endsAt <= now || parsed.startsAt >= horizon) continue;
    const id = eid ?? `${parsed.startsAt}:${title}`;
    if (meetings.has(id)) continue;
    const hrefs = [...node.querySelectorAll("a[href]")].map(link => link.getAttribute("href")).join(" ");
    meetings.set(id, { id, title, startsAt: parsed.startsAt, endsAt: parsed.endsAt, allDay: parsed.allDay,
      joinURL: meetingLink(`${hrefs} ${node.getAttribute("aria-label") ?? ""} ${node.textContent}`), link: eventLink(eid, account) });
  }
  // A calendar with nothing on it today still shows its grid.
  if (!sawEvent && !doc.querySelector('[role="grid"], [role="main"]')) return null;
  return { meetings: [...meetings.values()].sort((a, b) => a.startsAt - b.startsAt).slice(0, 30), account };
}

/** Today's and tomorrow's meetings that haven't ended, from any source, merged by start and title. */
export function mergeMeetings(...lists) {
  const seen = new Map();
  for (const meeting of lists.flat().filter(Boolean)) {
    const key = `${Math.round(meeting.startsAt / 60_000)}:${clean(meeting.title).toLowerCase()}`;
    const known = seen.get(key);
    seen.set(key, known ? { ...meeting, ...known, joinURL: known.joinURL ?? meeting.joinURL, link: known.link ?? meeting.link } : meeting);
  }
  return [...seen.values()].sort((a, b) => a.startsAt - b.startsAt);
}
