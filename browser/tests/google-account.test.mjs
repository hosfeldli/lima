import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  GOOGLE_SCOPES, authURL, callbackPage, codeExchange, eventsURL, grantedServices, keptTokens, messageURL, messagesListURL,
  pkce, readCallback, readEvents, readInbox, refreshRequest, senderName,
} from "../overlay/lima/ui/google-account.sys.mjs";

test("PKCE uses an S256 challenge of a long random verifier", async () => {
  const { verifier, challenge } = await pkce();
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
});

test("the sign-in address asks for read-only scopes with PKCE and a loopback redirect", () => {
  const url = new URL(authURL({ clientId: "abc.apps.googleusercontent.com", redirectURI: "http://127.0.0.1:5123", challenge: "xyz", state: "s1" }));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:5123");
  assert.equal(url.searchParams.get("state"), "s1");
  assert.deepEqual(url.searchParams.get("scope").split(" "), GOOGLE_SCOPES);
  assert.ok(GOOGLE_SCOPES.every(scope => /(metadata|readonly)$/.test(scope)), "only read-only scopes");
});

test("the loopback callback needs the right state", () => {
  assert.deepEqual(readCallback("GET /?state=s1&code=4%2Fabc&scope=x HTTP/1.1", "s1"), { code: "4/abc" });
  assert.deepEqual(readCallback("GET /?state=other&code=4%2Fabc HTTP/1.1", "s1"), { error: "state" });
  assert.deepEqual(readCallback("GET /?error=access_denied&state=s1 HTTP/1.1", "s1"), { error: "access_denied" });
  assert.equal(readCallback("GET /favicon.ico HTTP/1.1", "s1"), null);
  assert.equal(readCallback("POST / HTTP/1.1", "s1"), null);
  assert.match(callbackPage(true), /^HTTP\/1\.1 200 OK\r\n.*signed in/s);
});

test("token requests send the verifier, and the secret only when there is one", () => {
  const exchange = new URLSearchParams(codeExchange({ clientId: "id", clientSecret: "", code: "c", verifier: "v", redirectURI: "http://127.0.0.1:1" }));
  assert.equal(exchange.get("grant_type"), "authorization_code");
  assert.equal(exchange.get("code_verifier"), "v");
  assert.equal(exchange.has("client_secret"), false);
  const refresh = new URLSearchParams(refreshRequest({ clientId: "id", clientSecret: "shh", refreshToken: "r" }));
  assert.equal(refresh.get("grant_type"), "refresh_token");
  assert.equal(refresh.get("client_secret"), "shh");
  const kept = keptTokens({ access_token: "a2", expires_in: 3599 }, { refreshToken: "r", account: "me@example.com", scope: GOOGLE_SCOPES.join(" ") }, 1000);
  assert.deepEqual(kept, { accessToken: "a2", expiresAt: 1000 + 3599_000, refreshToken: "r", scope: GOOGLE_SCOPES.join(" "), account: "me@example.com" });
  assert.throws(() => keptTokens({ error: "invalid_grant" }));
  assert.deepEqual(grantedServices(GOOGLE_SCOPES[1]), { mail: false, calendar: true });
});

test("Gmail answers become the tab reader's inbox shape", () => {
  assert.equal(messagesListURL("https://g/users/me"), "https://g/users/me/messages?labelIds=INBOX&labelIds=UNREAD&maxResults=8");
  assert.ok(!messagesListURL().includes("q="), "gmail.metadata doesn't allow q");
  assert.match(messageURL("https://g/users/me", "m1"), /messages\/m1\?format=metadata&metadataHeaders=From&metadataHeaders=Subject/);
  assert.equal(senderName('"Ada Lovelace" <ada@example.com>'), "Ada Lovelace");
  assert.equal(senderName("bob@example.com"), "bob@example.com");
  const inbox = readInbox({ id: "INBOX", messagesUnread: 41 }, [
    { id: "m1", threadId: "t1", internalDate: "1764800000000", snippet: "See you", payload: { headers: [{ name: "From", value: "Ada <ada@example.com>" }, { name: "Subject", value: "Lunch" }] } },
    { id: "m2", payload: { headers: [] } },
  ], "me@example.com");
  assert.equal(inbox.unread, 41);
  assert.deepEqual(inbox.previews[0], { id: "m1", subject: "Lunch", sender: "Ada", snippet: "See you", receivedAt: 1764800000000,
    link: "https://mail.google.com/mail/?authuser=me%40example.com#inbox/t1" });
  assert.equal(inbox.previews[1].subject, "(No subject)");
});

test("Calendar answers become meetings, with Join links and all-day events", () => {
  const now = Date.parse("2026-12-03T09:00:00Z");
  const url = new URL(eventsURL("https://c/calendars/primary", now));
  assert.equal(url.searchParams.get("singleEvents"), "true");
  assert.equal(url.searchParams.get("orderBy"), "startTime");
  assert.equal(url.searchParams.get("timeMin"), "2026-12-03T09:00:00.000Z");
  assert.ok(Date.parse(url.searchParams.get("timeMax")) > now);
  const { meetings } = readEvents({ items: [
    { id: "e2", summary: "Design review", start: { dateTime: "2026-12-03T11:00:00Z" }, end: { dateTime: "2026-12-03T11:30:00Z" },
      hangoutLink: "https://meet.google.com/abc-defg-hij", htmlLink: "https://www.google.com/calendar/event?eid=e2" },
    { id: "e1", summary: "Standup", start: { dateTime: "2026-12-03T10:00:00Z" }, end: { dateTime: "2026-12-03T10:15:00Z" },
      conferenceData: { entryPoints: [{ entryPointType: "video", uri: "https://zoom.us/j/1" }] } },
    { id: "old", summary: "Earlier", start: { dateTime: "2026-12-03T07:00:00Z" }, end: { dateTime: "2026-12-03T08:00:00Z" } },
    { id: "gone", status: "cancelled", summary: "Cancelled", start: { dateTime: "2026-12-03T12:00:00Z" } },
    { id: "day", summary: "Holiday", start: { date: "2026-12-04" }, end: { date: "2026-12-05" } },
  ] }, "me@example.com", now);
  assert.deepEqual(meetings.map(meeting => meeting.id), ["e1", "e2", "day"]);
  assert.equal(meetings[0].joinURL, "https://zoom.us/j/1");
  assert.equal(meetings[1].joinURL, "https://meet.google.com/abc-defg-hij");
  assert.equal(meetings[2].allDay, true);
});
