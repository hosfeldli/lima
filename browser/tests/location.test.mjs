// Location's rules: why there's no position, the error a waiting page gets,
// and what Lima's bar says.
import test from "node:test";
import assert from "node:assert/strict";
import { ANSWER_MS, GEO_ERROR, LOCATION_SETTINGS_URL, locationError, locationMessage, locationReason, STATUS } from "../overlay/lima/ui/location.sys.mjs";

test("a waiting page hears back within 10 seconds", () => {
  assert.ok(ANSWER_MS > 3000 && ANSWER_MS <= 9000, String(ANSWER_MS));
});

test("the reason follows what macOS says", () => {
  assert.equal(locationReason({ status: STATUS.denied, servicesEnabled: true }), "denied");
  assert.equal(locationReason({ status: STATUS.restricted, servicesEnabled: true }), "denied");
  assert.equal(locationReason({ status: STATUS.notDetermined, servicesEnabled: true }), "asking");
  assert.equal(locationReason({ status: STATUS.authorizedWhenInUse, servicesEnabled: true }), "unavailable");
  assert.equal(locationReason({ status: STATUS.authorizedAlways }), "unavailable");
  // Location Services off for the whole Mac wins over Lima's own setting.
  assert.equal(locationReason({ status: STATUS.authorizedWhenInUse, servicesEnabled: false }), "off");
  assert.equal(locationReason({}), "unavailable");
});

test("a denial is PERMISSION_DENIED; everything else POSITION_UNAVAILABLE", () => {
  assert.equal(locationError("denied"), GEO_ERROR.permissionDenied);
  for (const reason of ["off", "asking", "unavailable"]) assert.equal(locationError(reason), GEO_ERROR.positionUnavailable);
});

test("the bar says what to do, in plain words", () => {
  assert.match(locationMessage("denied"), /macOS is blocking Lima's location/);
  assert.match(locationMessage("off"), /Location Services is off/);
  assert.match(locationMessage("asking"), /prompt/);
  assert.match(locationMessage("unavailable"), /couldn't find/);
  for (const reason of ["denied", "off", "asking", "unavailable"]) assert.match(locationMessage(reason), /try again\.$/);
  assert.match(LOCATION_SETTINGS_URL, /^x-apple\.systempreferences:.*Privacy_LocationServices$/);
});
