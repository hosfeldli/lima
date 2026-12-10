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

/** System Settings → Privacy & Security → Location Services. */
export const LOCATION_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices";
