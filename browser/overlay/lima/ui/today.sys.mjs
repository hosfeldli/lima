/* Today: the rules the page (ui/today.js) and the browser that opens it
 * (LimaToday.sys.mjs) share. When a day starts, what to call the weather,
 * which units, which meetings are still to come. Pure, so
 * `browser/tests/today.test.mjs` runs it in Node. */

/** A day starts at 4 AM: a late night still belongs to the day before. */
export const DAY_STARTS_AT = 4;

/** "2026-12-03" for the Lima day `now` falls in. */
export function dayKey(now = new Date()) {
  const date = new Date(now);
  if (date.getHours() < DAY_STARTS_AT) date.setDate(date.getDate() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Whether the first window of the day should get Today. */
export function dueToday({ enabled, lastShown, now = new Date() }) {
  return !!enabled && lastShown !== dayKey(now);
}

export function greeting(now = new Date()) {
  const hour = new Date(now).getHours();
  return hour < 4 ? "Good evening" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

/** Fahrenheit where people use it (the US and a few others), else Celsius. */
export function temperatureUnit(locale = "en-US") {
  const region = String(locale).match(/[-_]([A-Z]{2})\b/)?.[1] ?? (String(locale).toLowerCase() === "en" ? "US" : "");
  return ["US", "LR", "MM", "BS", "BZ", "KY", "PW", "FM", "MH"].includes(region) ? "fahrenheit" : "celsius";
}

/** WMO weather codes (Open-Meteo) → words and one of Lima's icons. */
export function weatherFor(code, isDay = true) {
  const value = Number(code);
  if (value === 0) return { label: isDay ? "Clear" : "Clear night", icon: isDay ? "sun" : "moon" };
  if (value === 1 || value === 2) return { label: value === 1 ? "Mostly clear" : "Partly cloudy", icon: isDay ? "cloud-sun" : "cloud" };
  if (value === 3) return { label: "Cloudy", icon: "cloud" };
  if (value === 45 || value === 48) return { label: "Fog", icon: "fog" };
  if (value >= 51 && value <= 57) return { label: "Drizzle", icon: "rain" };
  if ((value >= 61 && value <= 67) || (value >= 80 && value <= 82)) return { label: value >= 80 ? "Showers" : value >= 65 ? "Heavy rain" : "Rain", icon: "rain" };
  if ((value >= 71 && value <= 77) || value === 85 || value === 86) return { label: "Snow", icon: "snow" };
  if (value >= 95) return { label: "Thunderstorms", icon: "storm" };
  return { label: "Weather", icon: "cloud" };
}

/** The forecast request for a place: Open-Meteo, no key, the place
 * rounded to about a kilometre. */
export function forecastURL({ latitude, longitude }, unit = "celsius") {
  const round = value => (Math.round(Number(value) * 100) / 100).toFixed(2);
  const params = new URLSearchParams({
    latitude: round(latitude), longitude: round(longitude),
    current: "temperature_2m,apparent_temperature,weather_code,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto", forecast_days: "1", temperature_unit: unit,
  });
  return `https://api.open-meteo.com/v1/forecast?${params}`;
}

/** A city search: Open-Meteo's geocoding, no key. */
export function geocodeURL(query) {
  const params = new URLSearchParams({ name: String(query ?? "").trim().slice(0, 100), count: "6", language: "en", format: "json" });
  return `https://geocoding-api.open-meteo.com/v1/search?${params}`;
}

/** Open-Meteo's answer → { temperature, feelsLike, high, low, rain, label, icon, unit }, or null. */
export function readForecast(json, unit = "celsius") {
  const current = json?.current;
  if (!current || !Number.isFinite(current.temperature_2m)) return null;
  const daily = json.daily ?? {};
  const { label, icon } = weatherFor(current.weather_code, current.is_day !== 0);
  const first = key => (Array.isArray(daily[key]) && Number.isFinite(daily[key][0]) ? daily[key][0] : null);
  return {
    temperature: Math.round(current.temperature_2m),
    feelsLike: Number.isFinite(current.apparent_temperature) ? Math.round(current.apparent_temperature) : null,
    high: first("temperature_2m_max") === null ? null : Math.round(first("temperature_2m_max")),
    low: first("temperature_2m_min") === null ? null : Math.round(first("temperature_2m_min")),
    rain: first("precipitation_probability_max"),
    label, icon, unit,
  };
}

/** Geocoding results → [{ name, detail, latitude, longitude }]. */
export function readPlaces(json) {
  return (json?.results ?? []).filter(place => Number.isFinite(place.latitude) && Number.isFinite(place.longitude)).slice(0, 6).map(place => ({
    name: String(place.name ?? "").slice(0, 80),
    detail: [place.admin1, place.country].filter(Boolean).join(", ").slice(0, 120),
    latitude: Math.round(place.latitude * 100) / 100,
    longitude: Math.round(place.longitude * 100) / 100,
  }));
}

/** Today's meetings that haven't ended, all-day ones first; and if there
 * are none left, tomorrow's first. */
export function agenda(meetings, now = Date.now()) {
  const start = new Date(now);
  if (start.getHours() < DAY_STARTS_AT) start.setDate(start.getDate() - 1);
  const midnight = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
  const tomorrow = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
  const dayAfter = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 2).getTime();
  const ends = meeting => meeting.endsAt ?? meeting.startsAt + 30 * 60_000;
  const sorted = [...(meetings ?? [])].sort((a, b) => (b.allDay ? 1 : 0) - (a.allDay ? 1 : 0) || a.startsAt - b.startsAt);
  const today = sorted.filter(meeting => meeting.startsAt < tomorrow && ends(meeting) > Math.max(now, midnight));
  const next = today.length ? [] : sorted.filter(meeting => !meeting.allDay && meeting.startsAt >= tomorrow && meeting.startsAt < dayAfter).slice(0, 1);
  return { today, tomorrow: next };
}

/** "9:30 – 10:00 AM", "All day", "Now · until 11:00 AM". */
export function meetingTime(meeting, now = Date.now()) {
  if (meeting.allDay) return "All day";
  const format = ms => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (meeting.startsAt <= now && meeting.endsAt && meeting.endsAt > now) return `Now · until ${format(meeting.endsAt)}`;
  return meeting.endsAt ? `${format(meeting.startsAt)} – ${format(meeting.endsAt)}` : format(meeting.startsAt);
}

/** The day at a glance, under the greeting: "3 meetings, the next at
 * 10:00 AM · 12 unread". Only what Today actually has; "" when it has
 * nothing to say (no calendar or mail connected). */
export function glanceLine(data, now = Date.now()) {
  const parts = [];
  if (data?.google?.enabled || data?.calendarApp?.on) {
    const { today } = agenda(data.meetings ?? [], now);
    if (!today.length) parts.push("A clear calendar");
    else {
      const next = today.find(meeting => !meeting.allDay && meeting.startsAt > now);
      const time = next && new Date(next.startsAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
      parts.push(`${today.length} ${today.length === 1 ? "meeting" : "meetings"}${time ? `, the next at ${time}` : ""}`);
    }
  }
  const unread = data?.google?.mail?.unread;
  if (Number.isFinite(unread)) parts.push(unread ? `${unread} unread` : "Inbox zero");
  return parts.join(" · ");
}
