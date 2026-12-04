/* Today's shared rules: when a day starts, the weather in words, units and
 * the agenda.
 *
 *   node --test browser/tests/today.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import {
  agenda, dayKey, dueToday, forecastURL, geocodeURL, glanceLine, greeting, meetingTime, readForecast, readPlaces, temperatureUnit, weatherFor,
} from "../overlay/lima/ui/today.sys.mjs";

test("a Lima day starts at 4 AM, and Today shows once in it", () => {
  assert.equal(dayKey(new Date(2026, 11, 3, 9)), "2026-12-03");
  assert.equal(dayKey(new Date(2026, 11, 4, 1, 30)), "2026-12-03", "a late night belongs to the day before");
  assert.ok(dueToday({ enabled: true, lastShown: "2026-12-02", now: new Date(2026, 11, 3, 8) }));
  assert.ok(!dueToday({ enabled: true, lastShown: "2026-12-03", now: new Date(2026, 11, 3, 18) }));
  assert.ok(!dueToday({ enabled: false, lastShown: "", now: new Date(2026, 11, 3, 8) }), "off means never");
  assert.equal(greeting(new Date(2026, 11, 3, 8)), "Good morning");
  assert.equal(greeting(new Date(2026, 11, 3, 14)), "Good afternoon");
  assert.equal(greeting(new Date(2026, 11, 3, 20)), "Good evening");
});

test("weather in words, in the units people use where they are", () => {
  assert.deepEqual(weatherFor(0, true), { label: "Clear", icon: "sun" });
  assert.deepEqual(weatherFor(0, false), { label: "Clear night", icon: "moon" });
  assert.equal(weatherFor(63).label, "Rain");
  assert.equal(weatherFor(81).label, "Showers");
  assert.equal(weatherFor(73).icon, "snow");
  assert.equal(weatherFor(95).icon, "storm");
  assert.equal(temperatureUnit("en-US"), "fahrenheit");
  assert.equal(temperatureUnit("en-GB"), "celsius");
  assert.equal(temperatureUnit("de-DE"), "celsius");
  const forecast = readForecast({
    current: { temperature_2m: 46.6, apparent_temperature: 41.2, weather_code: 2, is_day: 1 },
    daily: { temperature_2m_max: [52.1], temperature_2m_min: [38.9], precipitation_probability_max: [20] },
  }, "fahrenheit");
  assert.deepEqual(forecast, { temperature: 47, feelsLike: 41, high: 52, low: 39, rain: 20, label: "Partly cloudy", icon: "cloud-sun", unit: "fahrenheit" });
  assert.equal(readForecast({}), null);
});

test("requests carry a rounded place and nothing else", () => {
  const url = new URL(forecastURL({ latitude: 40.712776, longitude: -74.005974 }, "fahrenheit"));
  assert.equal(url.host, "api.open-meteo.com");
  assert.equal(url.searchParams.get("latitude"), "40.71");
  assert.equal(url.searchParams.get("longitude"), "-74.01");
  assert.equal(url.searchParams.get("temperature_unit"), "fahrenheit");
  assert.deepEqual([...url.searchParams.keys()].sort(), ["current", "daily", "forecast_days", "latitude", "longitude", "temperature_unit", "timezone"]);
  assert.equal(new URL(geocodeURL("  Portland ")).searchParams.get("name"), "Portland");
  assert.deepEqual(readPlaces({ results: [{ name: "Portland", admin1: "Oregon", country: "United States", latitude: 45.52345, longitude: -122.67621 }, { name: "Nowhere" }] }),
    [{ name: "Portland", detail: "Oregon, United States", latitude: 45.52, longitude: -122.68 }]);
});

test("the agenda: what's left today, or tomorrow's first", () => {
  const now = new Date(2026, 11, 3, 10, 15).getTime();
  const at = (h, m = 0, d = 3) => new Date(2026, 11, d, h, m).getTime();
  const meetings = [
    { title: "Breakfast", startsAt: at(8), endsAt: at(9) },
    { title: "Standup", startsAt: at(10), endsAt: at(10, 30) },
    { title: "Lunch", startsAt: at(12), endsAt: at(13) },
    { title: "Holiday", startsAt: at(0), endsAt: at(0, 0, 4), allDay: true },
    { title: "Tomorrow", startsAt: at(9, 0, 4), endsAt: at(10, 0, 4) },
  ];
  const { today, tomorrow } = agenda(meetings, now);
  assert.deepEqual(today.map(meeting => meeting.title), ["Holiday", "Standup", "Lunch"]);
  assert.deepEqual(tomorrow, []);
  const late = agenda(meetings, at(18));
  assert.deepEqual(late.today.map(meeting => meeting.title), ["Holiday"]);
  const empty = agenda(meetings.filter(meeting => !meeting.allDay), at(18));
  assert.deepEqual(empty.tomorrow.map(meeting => meeting.title), ["Tomorrow"]);
  assert.equal(meetingTime(meetings[1], at(10, 10)), "Now · until 10:30 AM");
  assert.equal(meetingTime(meetings[2], now), "12:00 PM – 1:00 PM");
  assert.equal(meetingTime(meetings[3], now), "All day");
});

test("the day at a glance says only what Today has", () => {
  const now = new Date(2026, 11, 3, 10, 15).getTime();
  const at = (h, m = 0) => new Date(2026, 11, 3, h, m).getTime();
  const meetings = [{ title: "Standup", startsAt: at(10), endsAt: at(10, 30) }, { title: "Lunch", startsAt: at(12), endsAt: at(13) }];
  assert.equal(glanceLine({ google: { enabled: true, mail: { unread: 12 } }, calendarApp: { on: false }, meetings }, now),
    "2 meetings, the next at 12:00 PM · 12 unread");
  assert.equal(glanceLine({ google: { enabled: false }, calendarApp: { on: true }, meetings: [] }, now), "A clear calendar");
  assert.equal(glanceLine({ google: { enabled: true, mail: { unread: 0 } }, calendarApp: { on: false }, meetings: [] }, now), "A clear calendar · Inbox zero");
  assert.equal(glanceLine({ google: { enabled: false }, calendarApp: { on: false }, meetings }, now), "", "nothing connected, nothing claimed");
});
