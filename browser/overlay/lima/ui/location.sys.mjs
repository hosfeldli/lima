/* Location's rules, shared by LimaLocation and its tests. Pure, so they're
 * tested in Node (location.test.mjs). */

/** CLAuthorizationStatus. */
export const STATUS = Object.freeze({ notDetermined: 0, restricted: 1, denied: 2, authorizedAlways: 3, authorizedWhenInUse: 4 });

/** GeolocationPositionError codes. */
export const GEO_ERROR = Object.freeze({ permissionDenied: 1, positionUnavailable: 2, timeout: 3 });

/** A page waiting for a position hears back within this long (the brief: 10 s). */
export const ANSWER_MS = 8000;

/** Without a position this long, Lima asks the network fallback (if it's on). */
export const FALLBACK_MS = 3500;
/** The fallback gives up after this long, so pages still hear back within ANSWER_MS. */
export const FALLBACK_LIMIT_MS = 4000;

/** Whether the network fallback may answer for this reason: never when you
 * (or your Mac's administrator) told macOS no for Lima. */
export const fallbackAllowed = reason => reason !== "denied";

/** A geolocate answer ({ location: { lat, lng }, accuracy }) as plain
 * coordinates, or null when it isn't one. */
export function fallbackCoords(json) {
  const lat = Number(json?.location?.lat), lng = Number(json?.location?.lng), accuracy = Number(json?.accuracy);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { latitude: lat, longitude: lng, accuracy: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 5000 };
}

export const authorized = status => status === STATUS.authorizedAlways || status === STATUS.authorizedWhenInUse;
export const refused = status => status === STATUS.denied || status === STATUS.restricted;

/** Why there's no position, from what macOS says (never asking it). */
export function locationReason({ status, servicesEnabled } = {}) {
  if (servicesEnabled === false) return "off";
  if (refused(status)) return "denied";
  if (status === STATUS.notDetermined) return "asking";
  return "unavailable";
}

/** The error a waiting page gets for that reason. */
export function locationError(reason) {
  return reason === "denied" ? GEO_ERROR.permissionDenied : GEO_ERROR.positionUnavailable;
}

/** What Lima's bar on the tab says. */
export function locationMessage(reason) {
  switch (reason) {
    case "denied":
      return "macOS is blocking Lima's location. Allow Lima in Location Services, then try again.";
    case "off":
      return "Location Services is off on this Mac. Turn it on, then try again.";
    case "asking":
      return "Lima is waiting for macOS to allow location. Answer macOS's prompt, then try again.";
    default:
      return "Lima couldn't find this Mac's location. Check Location Services, then try again.";
  }
}

/** What Today says when it can't use your location. A city always works. */
export function todayLocationMessage(reason) {
  switch (reason) {
    case "off": return "Location Services is off for this whole Mac. Turn it on in System Settings, or choose a city.";
    case "denied": return "macOS is blocking Lima's location. Allow Lima in Location Services, or choose a city.";
    case "asking": return "macOS is waiting for your answer about Lima's location. Try again once you've answered, or choose a city.";
    default: return "macOS couldn't find this Mac right now. Try again, or choose a city.";
  }
}

/** System Settings → Privacy & Security → Location Services. */
export const LOCATION_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices";

/** Settings → About → Diagnostics: what stands between a site and a
 * position, in one line, from what Lima knows without asking macOS anything.
 * `mac` is { status, servicesEnabled } or null; `fallback` says whether the
 * network fallback is on and has a service (`ready`); `last` is the
 * fallback's last try ({ used, reason }) and `answer` the watchdog's last
 * answer ({ reason }). Returns { state, detail }. */
export function locationDiagnosis({ mac = null, fallback = { on: true, ready: true }, last = null, answer = null } = {}) {
  if (!mac) return { state: "unknown", detail: "Couldn't read macOS's Location Services for Lima." };
  const reason = locationReason(mac);
  const network = !fallback.on ? "the network fallback is off"
    : !fallback.ready ? "the network fallback has no location service"
    : last?.used ? "the network fallback answered last time"
    : last ? `the network fallback failed last time (${last.reason})` : "the network fallback is ready";
  if (reason === "denied") return { state: "bad", detail: "macOS blocks Lima. Allow Lima in System Settings → Privacy & Security → Location Services." };
  if (reason === "off") return { state: fallback.on && fallback.ready && last?.used !== false ? "warn" : "bad",
    detail: `Location Services is off on this Mac; ${network}.` };
  if (reason === "asking") return { state: "warn", detail: `macOS hasn't asked about Lima yet (it asks when a site you allow wants your location); ${network}.` };
  const failed = answer?.reason === "unavailable" && last && !last.used;
  return { state: failed ? "warn" : "ok", detail: `macOS allows Lima; ${network}.` };
}
