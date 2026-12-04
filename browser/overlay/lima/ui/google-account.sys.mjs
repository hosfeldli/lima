/* Google sign-in, the pure parts (LimaGoogleAccount does the network):
 * OAuth 2.0 for installed apps with PKCE and a loopback redirect, and
 * turning Gmail and Calendar API answers into the same shapes the tab
 * readers produce (ui/google-readers.sys.mjs), so the badges, the meeting
 * reminder and Today don't care where a reading came from.
 *
 * Request shapes follow Google's docs, checked December 2026:
 * developers.google.com/identity/protocols/oauth2/native-app,
 * gmail/api/reference/rest/v1 (users.labels.get, users.messages.list and
 * .get with format=metadata; no `q` with gmail.metadata) and
 * calendar/api/v3/reference/events/list. */

export const GOOGLE_ENDPOINTS = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  gmail: "https://gmail.googleapis.com/gmail/v1/users/me",
  calendar: "https://www.googleapis.com/calendar/v3/calendars/primary",
};

/** Read-only, and the narrowest that answer "how many unread, from whom,
 * and what's next": headers but never message bodies, events but never
 * calendar settings. */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.metadata",
  "https://www.googleapis.com/auth/calendar.events.readonly",
];

/** base64url without padding. */
export function base64url(bytes) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A PKCE verifier (43–128 unreserved characters) and its S256 challenge. */
export async function pkce(random = n => crypto.getRandomValues(new Uint8Array(n)), digest = data => crypto.subtle.digest("SHA-256", data)) {
  const verifier = base64url(random(48));
  const challenge = base64url(new Uint8Array(await digest(new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

export function authURL({ endpoint = GOOGLE_ENDPOINTS.auth, clientId, redirectURI, challenge, state, loginHint }) {
  const url = new URL(endpoint);
  const params = { client_id: clientId, redirect_uri: redirectURI, response_type: "code", scope: GOOGLE_SCOPES.join(" "),
    code_challenge: challenge, code_challenge_method: "S256", state };
  if (loginHint) params.login_hint = loginHint;
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

/** The loopback request Google redirects to: "GET /?code=…&state=… HTTP/1.1".
 * Returns { code } or { error }, or null for anything else (a favicon). */
export function readCallback(requestLine, expectedState) {
  const match = /^GET (\S+) HTTP\/1\.[01]$/.exec(String(requestLine).trim());
  if (!match) return null;
  let url;
  try { url = new URL(match[1], "http://127.0.0.1"); } catch { return null; }
  if (url.pathname !== "/") return null;
  const params = url.searchParams;
  if (!params.has("code") && !params.has("error")) return null;
  if (params.get("state") !== expectedState) return { error: "state" };
  if (params.has("error")) return { error: params.get("error") };
  return { code: params.get("code") };
}

/** Form bodies for the token endpoint. Desktop clients are public:
 * Google issues a client "secret" that isn't confidential; it's sent when
 * you gave one. */
export function codeExchange({ clientId, clientSecret, code, verifier, redirectURI }) {
  const body = { client_id: clientId, code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirectURI };
  if (clientSecret) body.client_secret = clientSecret;
  return new URLSearchParams(body).toString();
}

export function refreshRequest({ clientId, clientSecret, refreshToken }) {
  const body = { client_id: clientId, grant_type: "refresh_token", refresh_token: refreshToken };
  if (clientSecret) body.client_secret = clientSecret;
  return new URLSearchParams(body).toString();
}

/** What Lima keeps after a token response (refresh keeps the old refresh
 * token unless Google sends a new one). */
export function keptTokens(response, previous = {}, now = Date.now()) {
  if (!response?.access_token) throw new Error("Google didn't return an access token.");
  return {
    accessToken: response.access_token,
    expiresAt: now + Math.max(60, Number(response.expires_in) || 3600) * 1000,
    refreshToken: response.refresh_token ?? previous.refreshToken ?? null,
    scope: response.scope ?? previous.scope ?? GOOGLE_SCOPES.join(" "),
    account: previous.account ?? null,
  };
}

/** Whether the granted scopes cover what Lima reads. */
export function grantedServices(scope = "") {
  const granted = new Set(String(scope).split(/\s+/));
  return { mail: granted.has(GOOGLE_SCOPES[0]), calendar: granted.has(GOOGLE_SCOPES[1]) };
}

// MARK: API requests and answers

/** Unread messages in the inbox, newest first (labelIds, never `q`). */
export function messagesListURL(gmail = GOOGLE_ENDPOINTS.gmail, max = 8) {
  return `${gmail}/messages?labelIds=INBOX&labelIds=UNREAD&maxResults=${max}`;
}

export function messageURL(gmail, id) {
  return `${gmail}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`;
}

/** "Ada Lovelace <ada@example.com>" → "Ada Lovelace"; a bare address stays. */
export function senderName(from = "") {
  const text = String(from).trim();
  const named = /^"?([^"<]+?)"?\s*<[^>]+>$/.exec(text);
  return (named ? named[1] : text.replace(/^<|>$/g, "")).trim().slice(0, 160);
}

/** A messages.get (format=metadata) answer → a preview like the tab reader's. */
export function readMessage(message, account) {
  const headers = Object.fromEntries((message?.payload?.headers ?? []).map(header => [String(header.name).toLowerCase(), String(header.value ?? "")]));
  const receivedAt = Number(message?.internalDate) || Date.parse(headers.date) || null;
  const thread = message?.threadId ?? message?.id;
  return {
    id: String(message?.id ?? ""),
    subject: headers.subject?.trim().slice(0, 200) || "(No subject)",
    sender: senderName(headers.from) || "(Unknown sender)",
    snippet: String(message?.snippet ?? "").slice(0, 200),
    receivedAt: Number.isFinite(receivedAt) ? receivedAt : null,
    link: thread ? `https://mail.google.com/mail/${account ? `?authuser=${encodeURIComponent(account)}` : "u/0/"}#inbox/${thread}` : null,
  };
}

/** labels.get(INBOX) and the unread messages → { unread, previews, account }. */
export function readInbox(label, messages, account) {
  const unread = Number.isInteger(label?.messagesUnread) ? label.messagesUnread : messages.length;
  return { unread, previews: messages.map(message => readMessage(message, account)).slice(0, 12), account, source: "account" };
}

/** Events from now to the end of tomorrow, like the Calendar tab reader. */
export function eventsURL(calendar = GOOGLE_ENDPOINTS.calendar, now = Date.now()) {
  const today = new Date(now);
  const horizon = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2);
  const params = new URLSearchParams({ timeMin: new Date(now).toISOString(), timeMax: horizon.toISOString(),
    singleEvents: "true", orderBy: "startTime", maxResults: "30" });
  return `${calendar}/events?${params}`;
}

function eventTime(value, end = false) {
  if (value?.dateTime) return { at: Date.parse(value.dateTime), allDay: false };
  if (value?.date) {
    const [year, month, day] = value.date.split("-").map(Number);
    return { at: new Date(year, month - 1, day).getTime(), allDay: true };
  }
  return { at: NaN, allDay: !end };
}

/** events.list → { meetings, account } with the reader's meeting fields. */
export function readEvents(answer, account, now = Date.now()) {
  const meetings = [];
  for (const item of answer?.items ?? []) {
    if (item.status === "cancelled") continue;
    const start = eventTime(item.start);
    const end = eventTime(item.end, true);
    if (!Number.isFinite(start.at)) continue;
    const endsAt = Number.isFinite(end.at) ? end.at : null;
    if ((endsAt ?? start.at + 30 * 60_000) <= now) continue;
    const video = item.hangoutLink ?? item.conferenceData?.entryPoints?.find(point => point.entryPointType === "video")?.uri ?? null;
    meetings.push({ id: String(item.id ?? `${start.at}`), title: String(item.summary ?? "").trim().slice(0, 140) || "(No title)",
      startsAt: start.at, endsAt, allDay: start.allDay, joinURL: typeof video === "string" && video.startsWith("https://") ? video : null,
      link: typeof item.htmlLink === "string" && item.htmlLink.startsWith("https://") ? item.htmlLink : null });
  }
  return { meetings: meetings.sort((a, b) => a.startsAt - b.startsAt).slice(0, 30), account, source: "account" };
}

/** The page the loopback redirect shows in the sign-in tab. */
export function callbackPage(ok) {
  const title = ok ? "You're signed in to Google" : "Google sign-in didn't finish";
  const detail = ok ? "You can close this tab and go back to Lima." : "Go back to Lima's Settings and try again.";
  const body = `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:15px -apple-system,system-ui;display:grid;place-items:center;height:90vh;margin:0;color:#222428;background:#fff}@media(prefers-color-scheme:dark){body{background:#1c1e22;color:#e8e9eb}}</style><main><h1 style="font-size:20px">${title}</h1><p>${detail}</p></main>`;
  return `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: ${new TextEncoder().encode(body).length}\r\n\r\n${body}`;
}
