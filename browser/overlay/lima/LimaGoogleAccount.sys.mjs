/* Signing in to Google (Settings → Integrations → Google), so the Mail and
 * Calendar badges, the meeting reminder and Today work without Gmail or
 * Calendar open in a tab. Reading your open tabs (LimaGoogleEssentials)
 * stays the fallback, and the only way when you don't sign in.
 *
 * The default is Google's own command-line tool, `gws`, run entirely by
 * Lima (native GoogleCLI.swift): Sign in with Google installs it if needed,
 * runs `gws auth login` in the background and opens Google's page in a Lima
 * tab; Lima then runs only fixed, read-only Gmail and Calendar commands.
 * Sign Out runs `gws auth logout`. Nothing to copy, no Terminal.
 *
 * Under Advanced, OAuth with your own Google client stays available:
 * OAuth 2.0 for installed apps: PKCE, a loopback redirect to a one-off
 * listener on 127.0.0.1, and Google's page in an ordinary Lima tab, so you
 * sign in where your Google session already is. Read-only scopes
 * (ui/google-account.sys.mjs). Tokens go to Lima's secrets store through the
 * runtime (google.tokens.*); nothing else is stored. Lima has no Google
 * client of its own in its source: you create one in Google Cloud and paste
 * its ID (and the non-confidential desktop "secret") in Settings; developers
 * can set LIMA_GOOGLE_CLIENT_ID and LIMA_GOOGLE_CLIENT_SECRET instead.
 *
 * Requests happen only while a Lima window asks (the sidebar's reading,
 * Today, Settings), at most every two minutes, and never in the background. */
import {
  GOOGLE_ENDPOINTS, authURL, callbackPage, codeExchange, eventsURL, grantedServices, keptTokens, messageURL,
  messagesListURL, pkce, readCallback, readEvents, readInbox, refreshRequest,
} from "resource://lima/ui/google-account.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const GOOGLE_CLIENT_PREFS = { id: "lima.google.clientId", secret: "lima.google.clientSecret" };
/** Packaged tests point Lima at a local fake Google; honoured only under automation. */
const TEST_ENDPOINTS_PREF = "lima.google.test.endpoints";
const FRESH_MS = 2 * 60_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const NETWORK_TIMEOUT_MS = 15_000;

let tokens;          // undefined: not read yet; null: signed out
let reading = null;  // { mail, calendar, at }
let fetching = null;
let pending = null;  // a sign-in in progress: { cancel }
let lastError = null;
let cliState = null;   // gws: { installed, signedIn, account, ... } from the runtime
let cliAt = 0;
let cliTab = null;     // Google's sign-in page, opened for gws

function automated() {
  let running = Cu.isInAutomation;
  try { running ||= Cc["@mozilla.org/remote/marionette;1"].getService(Ci.nsIMarionette).running; } catch {}
  return running;
}

function endpoints() {
  if (!automated()) return GOOGLE_ENDPOINTS;
  try { return { ...GOOGLE_ENDPOINTS, ...JSON.parse(Services.prefs.getStringPref(TEST_ENDPOINTS_PREF, "{}")) }; } catch { return GOOGLE_ENDPOINTS; }
}

/** Your Google client: the environment (development) or Settings. */
export function googleClient() {
  const env = name => { try { return Services.env.get(name).trim(); } catch { return ""; } };
  const id = env("LIMA_GOOGLE_CLIENT_ID") || Services.prefs.getStringPref(GOOGLE_CLIENT_PREFS.id, "").trim();
  const secret = env("LIMA_GOOGLE_CLIENT_SECRET") || Services.prefs.getStringPref(GOOGLE_CLIENT_PREFS.secret, "").trim();
  return id ? { id, secret, fromEnvironment: !!env("LIMA_GOOGLE_CLIENT_ID") } : null;
}

async function loadTokens() {
  if (tokens !== undefined) return tokens;
  try {
    const saved = await lazy.LimaBridge.request("google.tokens.get");
    tokens = saved ? JSON.parse(saved) : null;
  } catch { tokens = null; }
  return tokens;
}

async function saveTokens(next) {
  tokens = next;
  if (next) await lazy.LimaBridge.request("google.tokens.set", { value: JSON.stringify(next) });
  else await lazy.LimaBridge.request("google.tokens.delete").catch(() => {});
}

async function request(url, init = {}) {
  const controller = new AbortController();
  const timer = lazy.setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  try {
    return await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", ...init, signal: controller.signal });
  } finally { lazy.clearTimeout(timer); }
}

async function postForm(url, body) {
  const response = await request(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(answer.error_description || answer.error || `Google answered ${response.status}.`);
    error.code = answer.error;
    throw error;
  }
  return answer;
}

/** A fresh access token, refreshing it when it's about to expire. */
async function accessToken() {
  const saved = await loadTokens();
  if (!saved) return null;
  if (saved.accessToken && saved.expiresAt - Date.now() > 60_000) return saved.accessToken;
  const client = googleClient();
  if (!client || !saved.refreshToken) return null;
  try {
    const answer = await postForm(endpoints().token, refreshRequest({ clientId: client.id, clientSecret: client.secret, refreshToken: saved.refreshToken }));
    await saveTokens(keptTokens(answer, saved));
    return tokens.accessToken;
  } catch (error) {
    // Revoked in your Google account, or the client was deleted: sign out.
    if (error.code === "invalid_grant" || error.code === "invalid_client" || error.code === "unauthorized_client") {
      lastError = "Google ended Lima's sign-in. Sign in again to keep reading Gmail and Calendar.";
      reading = null;
      await saveTokens(null);
    }
    throw error;
  }
}

async function getJSON(url, retried = false) {
  const token = await accessToken();
  if (!token) throw new Error("Not signed in to Google.");
  const response = await request(url, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401 && !retried) {
    tokens = { ...tokens, expiresAt: 0 };
    return getJSON(url, true);
  }
  if (!response.ok) throw new Error(`Google answered ${response.status}.`);
  return response.json();
}

/** Listens once on 127.0.0.1 for Google's redirect. */
function loopback(expectedState) {
  const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  server.init(-1, true, 4);
  let settle;
  const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  server.asyncListen({
    onSocketAccepted(_server, transport) {
      const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
      const output = transport.openOutputStream(Ci.nsITransport.OPEN_BLOCKING, 0, 0);
      let text = "";
      const readMore = () => input.asyncWait({
        onInputStreamReady() {
          try {
            const stream = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(Ci.nsIScriptableInputStream);
            stream.init(input);
            const available = input.available();
            if (available) text += stream.read(Math.min(available, 8192));
          } catch {}
          if (!text.includes("\r\n") && text.length < 8192) { readMore(); return; }
          const answer = readCallback(text.split("\r\n")[0], expectedState);
          const page = answer?.code ? callbackPage(true) : answer ? callbackPage(false) : "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
          try { output.write(page, page.length); } catch {}
          try { output.close(); input.close(); } catch {}
          if (answer) settle.resolve(answer);
        },
      }, 0, 0, Services.tm.mainThread);
      readMore();
    },
    onStopListening() {},
  });
  return { port: server.port, result, close: () => { try { server.close(); } catch {} } };
}

function openSignInTab(win, url) {
  const returnTo = win.gBrowser.selectedTab;
  const tab = win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: false });
  tab.limaReturnTo = returnTo ? new WeakRef(returnTo) : null;
  win.gBrowser.selectedTab = tab;
  return tab;
}

/** Google's page goes, and you're back on the tab you started from, not
 * whichever tab Firefox picks next (often the Gmail Essential, just woken). */
function closeSignInTab(tab) {
  if (!tab || tab.closing || !tab.isConnected) return;
  const gBrowser = tab.ownerDocument.defaultView.gBrowser;
  const back = tab.limaReturnTo?.deref();
  const wasSelected = tab.selected;
  try {
    if (wasSelected && back?.isConnected && !back.closing) gBrowser.selectedTab = back;
  } catch (error) {
    Cu.reportError(error);
  } finally {
    gBrowser.removeTab(tab);
  }
  // Firefox may have picked another tab as it closed (Zen's empty tab can't
  // be selected ahead of time): go back once it has.
  try {
    if (wasSelected && back?.isConnected && !back.closing && !back.selected) gBrowser.selectedTab = back;
  } catch {}
}

async function profile() {
  try { return (await getJSON(`${endpoints().gmail}/profile`))?.emailAddress ?? null; } catch { return null; }
}

async function cliStatus(force = false) {
  if (!force && cliState && Date.now() - cliAt < 30_000) return cliState;
  try { cliState = await lazy.LimaBridge.request("google.cli.status"); } catch { cliState = { installed: false }; }
  cliAt = Date.now();
  return cliState;
}

/** gws finished signing in (or didn't): tidy Google's tab away. */
let cliWatching = false;
function watchCLI() {
  if (cliWatching) return;
  cliWatching = true;
  lazy.LimaBridge.onEvent(message => {
    if (message.event !== "google.cli.signedIn") return;
    cliState = message.data;
    cliAt = Date.now();
    reading = null;
    lastError = message.data?.error ?? null;
    if (message.data?.signedIn) Services.prefs.setBoolPref("lima.google.enabled", true);
    const tab = cliTab;
    cliTab = null;
    lazy.setTimeout(() => {
      closeSignInTab(tab);
    }, 1500);
  });
}

export const LimaGoogleAccount = {
  /** Sign in with Google through gws: "status", "install", "signIn",
   * "cancel" or "signOut". Progress and the result arrive as runtime
   * events (google.cli.progress, google.cli.signedIn) on Lima's pages. */
  async cli(win, action) {
    watchCLI();
    switch (action) {
      case "status": return cliStatus(true);
      case "install": cliState = await lazy.LimaBridge.request("google.cli.install"); cliAt = Date.now(); return cliState;
      case "signIn": {
        if (!(await cliStatus(true))?.installed) await this.cli(win, "install");
        lastError = null;
        const { url } = await lazy.LimaBridge.request("google.cli.signIn");
        // Google's own page, in a Lima tab, where your Google session already is.
        if (!/^https:\/\/accounts\.google\.com\//.test(url)) throw new Error("Google's tool gave an unexpected address.");
        closeSignInTab(cliTab);
        cliTab = openSignInTab(win, url);
        return { ...(await cliStatus(true)), signingIn: true };
      }
      case "cancel": {
        await lazy.LimaBridge.request("google.cli.cancel").catch(() => {});
        closeSignInTab(cliTab);
        cliTab = null;
        return cliStatus(true);
      }
      case "signOut": {
        cliState = await lazy.LimaBridge.request("google.cli.signOut");
        cliAt = Date.now();
        reading = null;
        return cliState;
      }
    }
    throw new Error("Unknown Google action.");
  },

  /** What Settings shows. */
  async status() {
    const saved = await loadTokens();
    const client = googleClient();
    const cli = await cliStatus();
    return {
      cli,
      configured: !!client, clientFromEnvironment: !!client?.fromEnvironment,
      clientId: Services.prefs.getStringPref(GOOGLE_CLIENT_PREFS.id, ""), hasSecret: !!Services.prefs.getStringPref(GOOGLE_CLIENT_PREFS.secret, ""),
      signedIn: !!saved || !!cli?.signedIn, account: saved?.account ?? (cli?.signedIn ? cli.account : null) ?? null,
      via: saved ? "oauth" : cli?.signedIn ? "gws" : null, services: saved ? grantedServices(saved.scope) : null,
      signingIn: !!pending, error: lastError,
      readAt: reading?.at ?? null,
    };
  },

  /** Saves "Use your own Google client". An empty ID removes it (and signs out). */
  async setClient({ id = "", secret = "" } = {}) {
    id = String(id).trim().slice(0, 300);
    secret = String(secret).trim().slice(0, 300);
    if (id && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id) && !automated()) {
      throw new Error("That doesn't look like a Google client ID. It ends in .apps.googleusercontent.com.");
    }
    if (!id) { await this.signOut().catch(() => {}); Services.prefs.clearUserPref(GOOGLE_CLIENT_PREFS.id); Services.prefs.clearUserPref(GOOGLE_CLIENT_PREFS.secret); return this.status(); }
    Services.prefs.setStringPref(GOOGLE_CLIENT_PREFS.id, id);
    if (secret) Services.prefs.setStringPref(GOOGLE_CLIENT_PREFS.secret, secret);
    return this.status();
  },

  /** Opens Google's sign-in in a tab and waits for the redirect. */
  async signIn(win) {
    const client = googleClient();
    if (!client) throw new Error("Add your Google client first (Use your own Google client).");
    if (pending) return pending.result;
    const { verifier, challenge } = await pkce();
    const state = crypto.randomUUID();
    const listener = loopback(state);
    const redirectURI = `http://127.0.0.1:${listener.port}`;
    let timer;
    const timeout = new Promise((_, reject) => { timer = lazy.setTimeout(() => reject(new Error("Sign-in timed out. Try again.")), SIGN_IN_TIMEOUT_MS); });
    lastError = null;
    const tab = openSignInTab(win, authURL({ endpoint: endpoints().auth, clientId: client.id, redirectURI, challenge, state }));
    const result = (async () => {
      try {
        const answer = await Promise.race([listener.result, timeout]);
        if (!answer.code) throw new Error(answer.error === "access_denied" ? "You didn't allow Lima to read Gmail and Calendar." : "Google sign-in didn't finish. Try again.");
        const granted = await postForm(endpoints().token, codeExchange({ clientId: client.id, clientSecret: client.secret, code: answer.code, verifier, redirectURI }));
        await saveTokens(keptTokens(granted));
        await saveTokens({ ...tokens, account: await profile() });
        reading = null;
        Services.prefs.setBoolPref("lima.google.enabled", true);
        // Leave the confirmation up for a moment, then tidy the tab away.
        lazy.setTimeout(() => closeSignInTab(tab), 1500);
        return this.status();
      } catch (error) {
        lastError = error.message;
        throw error;
      } finally {
        lazy.clearTimeout(timer);
        listener.close();
        pending = null;
      }
    })();
    pending = { result };
    return result;
  },

  /** Revokes Lima's access at Google and forgets the tokens. */
  async signOut() {
    if (!(await loadTokens()) && (await cliStatus())?.signedIn) return this.cli(null, "signOut");
    const saved = await loadTokens();
    reading = null;
    lastError = null;
    if (!saved) return this.status();
    const token = saved.refreshToken ?? saved.accessToken;
    try {
      if (token) await request(`${endpoints().revoke}?token=${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    } catch {}
    await saveTokens(null);
    return this.status();
  },

  /** Signed in: the latest Gmail and Calendar readings, at most every two
   * minutes. Returns null when not signed in or Google can't be reached,
   * so callers fall back to reading tabs. */
  async reading({ force = false } = {}) {
    if (!(await loadTokens())) {
      // Signed in through gws: the same readings from Lima's fixed commands.
      if (!(await cliStatus())?.signedIn) return null;
      if (!force && reading && Date.now() - reading.at < FRESH_MS) return reading;
      fetching ??= (async () => {
        const account = cliState.account ?? null;
        try {
          const answer = await lazy.LimaBridge.request("google.cli.read");
          reading = { mail: answer.label ? readInbox(answer.label, answer.messages ?? [], account) : null,
            calendar: answer.events ? readEvents(answer.events, account) : null, at: Date.now() };
          return reading;
        } catch (error) {
          // Signed out at Google: say so in Settings, and read tabs again.
          if (error.code === "not_authorized") { cliState = { ...cliState, signedIn: false }; lastError = error.message; }
          return null;
        }
      })().finally(() => { fetching = null; });
      return fetching;
    }
    if (!force && reading && Date.now() - reading.at < FRESH_MS) return reading;
    fetching ??= (async () => {
      const base = endpoints();
      const services = grantedServices(tokens.scope);
      const account = tokens.account;
      const [mail, calendar] = await Promise.all([
        services.mail ? (async () => {
          const [label, list] = await Promise.all([getJSON(`${base.gmail}/labels/INBOX`), getJSON(messagesListURL(base.gmail))]);
          const messages = await Promise.all((list?.messages ?? []).map(({ id }) => getJSON(messageURL(base.gmail, id)).catch(() => null)));
          return readInbox(label, messages.filter(Boolean), account);
        })().catch(() => null) : null,
        services.calendar ? getJSON(eventsURL(base.calendar)).then(answer => readEvents(answer, account)).catch(() => null) : null,
      ]);
      if (!mail && !calendar && !tokens) return null;
      reading = { mail, calendar, at: Date.now() };
      return reading;
    })().finally(() => { fetching = null; });
    return fetching;
  },

  /** The cached reading, without asking Google. */
  cached() { return reading; },
};
