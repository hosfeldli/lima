/* What Lima reads from Gmail and Google Calendar pages: counts, event
 * words, join links. The page readers run on saved pages in
 * google_essentials.py.
 *
 *   node --test browser/tests/google-readers.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import {
  accountIndex, clockMinutes, eventLink, labelDate, meetingLink, mergeMeetings, parseEventLabel, readCount,
} from "../overlay/lima/ui/google-readers.sys.mjs";

const now = new Date(2026, 11, 3, 8, 15); // Thursday, December 3, 2026, 8:15
const at = (h, m = 0, day = 3) => new Date(2026, 11, day, h, m).getTime();

test("unread counts read from every way Gmail writes them", () => {
  assert.equal(readCount("Inbox (3)"), 3);
  assert.equal(readCount("Inbox (1,204) - you@gmail.com - Gmail"), 1204);
  assert.equal(readCount("Inbox 12 unread"), 12);
  assert.equal(readCount("Inbox 7"), 7);
  assert.equal(readCount("Inbox"), null);
  assert.equal(readCount(""), null);
  assert.equal(accountIndex("/mail/u/2/"), 2);
  assert.equal(accountIndex("/calendar/r"), 0);
});

test("clock times in 12- and 24-hour forms", () => {
  assert.equal(clockMinutes("10am"), 600);
  assert.equal(clockMinutes("10:30 a.m."), 630);
  assert.equal(clockMinutes("12pm"), 720);
  assert.equal(clockMinutes("12:15am"), 15);
  assert.equal(clockMinutes("14:05"), 845);
  assert.ok(Number.isNaN(clockMinutes("25:00")));
  assert.ok(Number.isNaN(clockMinutes("13pm")));
});

test("dates in event labels, with and without a year", () => {
  assert.equal(+labelDate("Standup, December 3, 2026", now), +new Date(2026, 11, 3));
  assert.equal(+labelDate("3 December 2026", now), +new Date(2026, 11, 3));
  assert.equal(+labelDate("Jan 2", now), +new Date(2027, 0, 2), "early January read in December is next year's");
  assert.equal(labelDate("no date here", now), null);
});

test("event chips read as title, start and end", () => {
  assert.deepEqual(parseEventLabel("10am to 10:30am, Standup, Liam Hosfeld, Accepted, Room 4, December 3, 2026", now),
    { title: "Standup", startsAt: at(10), endsAt: at(10, 30), allDay: false });
  assert.deepEqual(parseEventLabel("11:30 to 1pm, Q4 planning, Accepted, December 3, 2026", now),
    { title: "Q4 planning", startsAt: at(11, 30), endsAt: at(13), allDay: false }, "a title with digits and a range over noon");
  assert.deepEqual(parseEventLabel("14:00 – 15:00, Design review, 3 December 2026", now),
    { title: "Design review", startsAt: at(14), endsAt: at(15), allDay: false });
  assert.deepEqual(parseEventLabel("All day, Company holiday, Thursday, December 3, 2026", now),
    { title: "Company holiday", startsAt: at(0), endsAt: at(0, 0, 4), allDay: true });
  assert.deepEqual(parseEventLabel("9pm to 1am, Launch watch, December 3, 2026", now),
    { title: "Launch watch", startsAt: at(21), endsAt: at(1, 0, 4), allDay: false }, "past midnight ends the next day");
  assert.equal(parseEventLabel("10am, No date", now), null);
});

test("join links from Meet, Zoom and Teams; event links from chip ids", () => {
  assert.equal(meetingLink("Join https://meet.google.com/abc-defg-hij now"), "https://meet.google.com/abc-defg-hij");
  assert.equal(meetingLink("Location: https://acme.zoom.us/j/123456789?pwd=xyz."), "https://acme.zoom.us/j/123456789?pwd=xyz");
  assert.equal(meetingLink("https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=1"), "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=1");
  assert.equal(meetingLink("Google Meet"), null);
  assert.equal(meetingLink("https://evil.example/meet.google.com/abc-defg-hij"), null, "only the real host");
  assert.equal(eventLink("NmJ0c2Z1ZGVhIGxpYW1AZXhhbXBsZS5jb20", 1), "https://calendar.google.com/calendar/u/1/r/event?eid=NmJ0c2Z1ZGVhIGxpYW1AZXhhbXBsZS5jb20");
  assert.equal(eventLink("javascript:alert(1)"), null);
});

test("the same meeting from Google and the Calendar app shows once", () => {
  const google = { id: "g", title: "Standup", startsAt: at(10), endsAt: at(10, 30), joinURL: null, link: "https://calendar.google.com/x" };
  const mac = { id: "m", title: "standup", startsAt: at(10), endsAt: at(10, 30), joinURL: "https://meet.google.com/abc-defg-hij" };
  const merged = mergeMeetings([google], [mac, { id: "n", title: "Lunch", startsAt: at(12) }]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].joinURL, "https://meet.google.com/abc-defg-hij");
  assert.equal(merged[0].link, "https://calendar.google.com/x");
});
