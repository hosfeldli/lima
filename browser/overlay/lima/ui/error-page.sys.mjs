/* Lima's "can't load this page" (LimaErrorPage). Pure, so `browser/tests`
 * runs it in Node: which kind of failure an error page shows, what it says
 * in plain words, and the small game that plays while you wait.
 *
 * Firefox's error pages stay underneath (about:neterror, about:certerror,
 * about:blocked, about:httpsonlyerror) with their own buttons, so the
 * security choices are exactly Firefox's: a certificate or Safe Browsing
 * page never gains a way past it that Firefox doesn't offer. */

/** Firefox's error page addresses, by their about: name. */
export const ERROR_PAGES = ["neterror", "certerror", "blocked", "httpsonlyerror"];

/** Errors that mean the network or the site's server wasn't there: worth a
 * retry, a saved copy and the game. Mirrors LimaNetworkRecovery's list. */
export const WAITING_ERRORS = new Set(["dnsNotFound", "netOffline", "connectionFailure", "netTimeout", "netReset",
  "netInterrupt", "proxyConnectFailure", "proxyResolveFailure", "networkProtocolError", "captivePortal"]);

/** { page, code } for an error page's address, or null for any other page. */
export function errorPageOf(documentURI) {
  const match = /^about:(neterror|certerror|blocked|httpsonlyerror)(?:\?(.*))?$/i.exec(String(documentURI ?? ""));
  if (!match) return null;
  const params = new URLSearchParams(match[2] ?? "");
  return { page: match[1].toLowerCase(), code: params.get("e") || "", url: params.get("u") || "" };
}

/** The site's name for a sentence: the host without "www.", or "this site". */
export function siteOf(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host || "this site";
  } catch { return "this site"; }
}

const NETWORK = {
  dnsNotFound: ["Lima can't find {site}", "No server answered to that name. The address may be mistyped, or the site may be gone.",
    ["Check the address for a typo.", "Try again in a moment; a new network can take a few seconds.", "Check Connection compares your network's DNS with Lima's."]],
  connectionFailure: ["{site} isn't answering", "Your Mac reached the site's address, but nothing there accepted the connection. It may be down or restarting.",
    ["Try again in a minute.", "If only this site fails, it's probably the site, not you."]],
  netTimeout: ["{site} is taking too long", "The site didn't answer in time. It may be busy, or your connection may be slow.",
    ["Try again.", "Check that other sites load."]],
  netReset: ["The connection to {site} was cut", "The site started to answer, then the connection dropped.",
    ["Try again.", "A VPN, proxy or firewall can cut connections; Check Connection shows which you use."]],
  netInterrupt: ["The connection to {site} was cut", "The page stopped arriving part way through.", ["Try again."]],
  netOffline: ["You're offline", "Lima is set to work offline, so it didn't try to reach {site}.", ["Try again to go back online."]],
  proxyConnectFailure: ["The proxy isn't answering", "Lima is set to send pages through a proxy, and the proxy refused the connection.",
    ["Check the proxy in Settings → Privacy & Security → Network and proxy.", "Ask whoever runs your network if the proxy is down."]],
  proxyResolveFailure: ["Lima can't find the proxy", "Lima is set to use a proxy whose name can't be found.",
    ["Check the proxy in Settings → Privacy & Security → Network and proxy.", "Check that you're connected to a network."]],
  networkProtocolError: ["{site} sent something Lima couldn't read", "The site's answer broke the rules of the web's protocols, so Lima stopped.",
    ["Try again.", "If it keeps happening, the site has a problem."]],
  captivePortal: ["This network wants you to sign in", "Wi-Fi in hotels, cafés and airports often needs a sign-in before any page loads.",
    ["Open the network's sign-in page, then try again."]],
  redirectLoop: ["{site} keeps sending Lima in circles", "The site redirects to itself without end, which usually means a cookie problem.",
    ["Try again.", "Clearing the site's data (site panel → Forget This Site) often fixes it."]],
  malformedURI: ["That address isn't valid", "Lima can't make an address from what was typed.", ["Check the address and try again."]],
  unknownProtocolFound: ["Lima doesn't know how to open this link", "The address starts with a scheme no app on this Mac handles.", ["Check the address, or open it in the app it's meant for."]],
  fileNotFound: ["That file isn't there", "The file may have been moved, renamed or deleted.", ["Check the path, or find it in Finder."]],
  fileAccessDenied: ["Lima can't read that file", "macOS didn't let Lima open it.", ["Check the file's permissions in Finder → Get Info."]],
  contentEncodingError: ["{site} sent a page Lima couldn't unpack", "The page's compression was broken.", ["Try again.", "Tell the site's owner if it keeps happening."]],
  unsafeContentType: ["Lima didn't open this file", "It's a kind of file that could be harmful if opened as a page.", ["Contact the site's owner."]],
  corruptedContentErrorv2: ["{site} sent a damaged page", "Parts of the answer didn't match what the site promised.", ["Try again."]],
  cspBlocked: ["{site} doesn't allow this page here", "The site's own security rules stop it being shown this way.", ["Open the page in its own tab."]],
  xfoBlocked: ["{site} doesn't allow being shown inside another page", "The site's own security rules stop it being framed.", ["Open the page in its own tab."]],
  blockedByPolicy: ["Your organization blocks this page", "A policy set on this Mac blocks it.", ["Ask whoever manages this Mac."]],
  inadequateSecurityError: ["{site} uses outdated security", "The site's connection settings are too weak for Lima to use.", ["Tell the site's owner."]],
  unknownSocketType: ["{site} answered in a way Lima doesn't expect", "Something between you and the site may be changing the connection.", ["Try again.", "Check any proxy or security software."]],
  sslv3Used: ["{site} uses outdated security", "It still uses SSL 3.0, which isn't safe.", ["Tell the site's owner."]],
};

const CERT = ["This connection isn't private", "Lima couldn't confirm that this is really {site}. Someone may be trying to read or change what you send, or the site is set up wrongly.",
  ["Go back. Nothing you typed was sent.", "If this is your own device or company network, Advanced shows what's wrong."]];
const CERT_CODES = {
  SEC_ERROR_EXPIRED_CERTIFICATE: "The site's certificate has expired.",
  SEC_ERROR_EXPIRED_ISSUER_CERTIFICATE: "The certificate of whoever vouched for the site has expired.",
  SEC_ERROR_UNKNOWN_ISSUER: "The site's certificate comes from an authority Lima doesn't trust.",
  MOZILLA_PKIX_ERROR_SELF_SIGNED_CERT: "The site vouched for itself; no trusted authority did.",
  SSL_ERROR_BAD_CERT_DOMAIN: "The site's certificate is for a different name.",
  SEC_ERROR_REVOKED_CERTIFICATE: "The site's certificate was withdrawn by whoever issued it.",
  MOZILLA_PKIX_ERROR_NOT_YET_VALID_CERTIFICATE: "The site's certificate isn't valid yet. Check your Mac's date and time.",
  SEC_ERROR_OCSP_INVALID_SIGNING_CERT: "The certificate's status check was signed wrongly.",
  MOZILLA_PKIX_ERROR_MITM_DETECTED: "Software on this Mac or your network is reading secure connections.",
};
const BLOCKED = {
  deceptiveBlocked: ["Lima stopped a deceptive site", "{site} has been reported for tricking people into giving away passwords or card numbers."],
  malwareBlocked: ["Lima stopped a harmful site", "{site} has been reported for installing software that can harm your Mac or steal from you."],
  unwantedBlocked: ["Lima stopped a harmful download site", "{site} has been reported for offering software that changes your Mac without asking."],
  harmfulBlocked: ["Lima stopped a harmful site", "{site} has been reported for trying to install dangerous apps."],
};
const BLOCKED_STEPS = ["Go back. Lima didn't load anything from the site.", "Safe Browsing's list says why; See Details has the report."];

/** The state's one short name: the label over the heading and the tab's title. */
const LABELS = {
  dnsNotFound: "Site not found", connectionFailure: "Not answering", netTimeout: "Timed out", netReset: "Connection cut",
  netInterrupt: "Connection cut", netOffline: "Offline", proxyConnectFailure: "Proxy not answering", proxyResolveFailure: "Proxy not found",
  networkProtocolError: "Unreadable answer", captivePortal: "Sign-in needed", redirectLoop: "Redirect loop", malformedURI: "Invalid address",
  unknownProtocolFound: "Unknown link", fileNotFound: "File not found", fileAccessDenied: "File not readable", contentEncodingError: "Damaged page",
  unsafeContentType: "File not opened", corruptedContentErrorv2: "Damaged page", cspBlocked: "Not allowed here", xfoBlocked: "Not allowed here",
  blockedByPolicy: "Blocked by policy", inadequateSecurityError: "Outdated security", unknownSocketType: "Unexpected answer", sslv3Used: "Outdated security",
};

function fill(text, site) { return text.replaceAll("{site}", site); }

/** What the page says: { kind, title, body, steps, retry, game, saved,
 * insights }. `kind` is "network", "page", "cert", "blocked" or "https".
 * `certCode` is the NSS name for a certificate error; `online` false when
 * macOS reports no network at all. */
export function describeError({ page = "neterror", code = "", url = "", certCode = "", online = true } = {}) {
  const site = siteOf(url);
  if (page === "certerror" || code === "nssBadCert") {
    const reason = CERT_CODES[certCode] ?? "";
    return { kind: "cert", label: "Not private", title: CERT[0], body: fill(CERT[1], site), reason, steps: CERT[2], retry: false, game: false, saved: false, insights: true };
  }
  if (page === "blocked") {
    const [title, body] = BLOCKED[code] ?? BLOCKED.deceptiveBlocked;
    return { kind: "blocked", label: "Blocked by Safe Browsing", title, body: fill(body, site), reason: "", steps: BLOCKED_STEPS, retry: false, game: false, saved: false, insights: false };
  }
  if (page === "httpsonlyerror") {
    return { kind: "https", label: "No secure version", title: `${site} has no secure version`, reason: "",
      body: "HTTPS-Only Mode is on, and this site doesn't offer an encrypted connection. Lima didn't load the unencrypted page.",
      steps: ["Go back, or continue to the unencrypted site if you trust this network."], retry: false, game: false, saved: false, insights: true };
  }
  if (code === "nssFailure2") {
    return { kind: "cert", label: "Secure connection failed", title: `Lima couldn't make a secure connection to ${site}`, reason: "",
      body: "The site and Lima couldn't agree on how to encrypt the connection, so nothing was sent.",
      steps: ["Try again.", "Check any proxy or security software on this Mac.", "Tell the site's owner if it keeps happening."], retry: true, game: false, saved: true, insights: true };
  }
  const offline = !online && WAITING_ERRORS.has(code);
  const [title, body, steps] = offline
    ? ["You're offline", "Your Mac isn't connected to a network. Lima will load {site} again when you're back.", ["Check Wi-Fi or your cable.", "Lima retries on its own when the network returns."]]
    : NETWORK[code] ?? ["Lima can't load {site}", "Something went wrong between Lima and the site.", ["Try again.", "Details below say what Firefox reported."]];
  const waiting = WAITING_ERRORS.has(code) || code === "redirectLoop" || !NETWORK[code];
  return { kind: WAITING_ERRORS.has(code) ? "network" : "page", label: offline ? "Offline" : LABELS[code] ?? "Can't load page", title: fill(title, site), body: fill(body, site), reason: "",
    steps, retry: true, game: WAITING_ERRORS.has(code), saved: waiting, insights: true };
}

/** A failed page's tab title, so a sidebar of them still says which site
 * each was and what went wrong ("Offline · example.com"), in place of
 * Firefox's "Problem loading page". */
const TAB_WORDS = { dnsNotFound: "Can't find", connectionFailure: "Not answering", netTimeout: "Not answering", netReset: "Connection cut",
  netInterrupt: "Connection cut", netOffline: "Offline", captivePortal: "Sign in to Wi-Fi", redirectLoop: "Redirect loop", fileNotFound: "File not found" };
export function errorTabTitle({ page = "neterror", code = "", url = "", certCode = "", online = true } = {}) {
  const info = describeError({ page, code, url, certCode, online });
  const words = info.kind === "cert" ? "Not private" : info.kind === "blocked" ? "Blocked" : info.kind === "https" ? "Not secure"
    : !online && WAITING_ERRORS.has(code) ? "Offline" : TAB_WORDS[code] ?? "Can't load";
  const site = siteOf(url);
  return site === "this site" ? words : `${words} · ${site}`;
}

// Gecko's failure codes as LimaSiteHealth records them when it has no name for one.
const FAILURE_NAMES = { "0x804b000d": "connection refused", "0x804b001e": "unknown host", "0x804b000e": "timed out", "0x804b0014": "connection reset",
  "0x804b0047": "connection interrupted", "0x804b0048": "proxy refused", "0x804b002a": "unknown proxy host", "0x805a2ff4": "certificate not trusted",
  connection_refused: "connection refused", unknown_host: "unknown host", net_timeout: "timed out", net_reset: "connection reset", netreset: "connection reset" };
export const failureName = error => FAILURE_NAMES[String(error ?? "").toLowerCase()] ?? error;

/** The console panel's rows from what LimaSiteHealth kept for the tab
 * (failures) and how the network is set up: [{ tone, text }]. */
export function insightLines({ failures = [], settings = {}, now = Date.now() } = {}) {
  const lines = [];
  const recent = failures.slice(-12).reverse();
  for (const entry of recent) {
    const seconds = Math.max(0, Math.round((now - entry.time) / 1000));
    const when = seconds < 60 ? `${seconds}s ago` : `${Math.round(seconds / 60)} min ago`;
    const what = entry.type === "document" ? "page" : entry.type || "request";
    const answer = entry.status ? `answered ${entry.status}` : `failed: ${failureName(entry.error) || "no answer"}`;
    const extra = [entry.protocol, entry.server && `server ${entry.server}`, entry.via && `via ${entry.via}`].filter(Boolean).join(" · ");
    lines.push({ tone: entry.status >= 500 || !entry.status ? "bad" : "caution", text: `${when} · ${what} on ${entry.host || "this site"} ${answer}${extra ? ` · ${extra}` : ""}` });
  }
  if (!recent.length) lines.push({ tone: "muted", text: "No other request from this tab failed." });
  if (settings.online === false) lines.push({ tone: "bad", text: "macOS reports no network connection." });
  const doh = { 2: "Lima's encrypted DNS is on, with your network's DNS as a fallback.", 3: "Lima's encrypted DNS is on, with no fallback." }[settings.doh];
  if (doh) lines.push({ tone: "muted", text: settings.dohExcluded ? "This site uses your network's DNS (a site fix)." : doh });
  if (settings.proxy) lines.push({ tone: "caution", text: `Pages go through a proxy (${settings.proxy}).` });
  if (settings.fix) lines.push({ tone: "caution", text: `This site has fewer protections: ${settings.fix}.` });
  if (settings.private) lines.push({ tone: "muted", text: "Private window: nothing here is kept after the window closes." });
  return lines;
}

// MARK: Orbit, the waiting game
//
// A dot runs round a ring on one of two tracks. Lost packets sit on the
// ring; Space, a click or a tap moves the dot to the other track. Every
// packet passed is a point; every lap the dot speeds up and more packets
// appear. Pure state, stepped by the page.

export const TAU = Math.PI * 2;
const START_SPEED = 1.35; // radians a second
const SAFE_AHEAD = 0.9; // no packet this close ahead of the dot when a lap starts
const SPACING = 0.42;

/** A small seeded random source, so a game replays the same in tests. */
export function random(seed = 1) {
  let value = seed >>> 0 || 1;
  return () => {
    value ^= value << 13; value >>>= 0;
    value ^= value >>> 17;
    value ^= value << 5; value >>>= 0;
    return value / 4294967296;
  };
}

/** Packets for a lap: angles ahead of `from`, spaced so a flip fits between. */
export function placePackets(lap, from, next) {
  const count = Math.min(3 + lap, 11);
  const packets = [];
  let tries = 0;
  while (packets.length < count && tries++ < 400) {
    const offset = SAFE_AHEAD + next() * (TAU - SAFE_AHEAD - 0.2);
    const angle = (from + offset) % TAU;
    if (packets.some(packet => Math.abs(((packet.angle - angle + TAU + Math.PI) % TAU) - Math.PI) < SPACING)) continue;
    packets.push({ angle, lane: next() < 0.5 ? 0 : 1, passed: false });
  }
  return packets;
}

export function newGame(seed = Date.now()) {
  const next = random(seed);
  return { angle: 0, travelled: 0, lane: 0, speed: START_SPEED, lap: 0, score: 0, over: false, next, packets: placePackets(0, 0, next) };
}

/** Moves the dot to the other track. */
export function flip(game) {
  if (!game.over) game.lane = game.lane ? 0 : 1;
  return game;
}

/** Advances `game` by `seconds`. Passing a packet on your own track ends it. */
export function step(game, seconds) {
  if (game.over) return game;
  const move = Math.min(seconds, 0.05) * game.speed;
  const before = game.travelled;
  game.travelled += move;
  game.angle = game.travelled % TAU;
  for (const packet of game.packets) {
    if (packet.passed) continue;
    // Where the packet is along the dot's whole run this lap.
    const lapStart = Math.floor(before / TAU) * TAU;
    let at = lapStart + packet.angle;
    if (at < before) at += TAU;
    if (at > game.travelled) continue;
    packet.passed = true;
    if (packet.lane === game.lane) { game.over = true; return game; }
    game.score += 1;
  }
  if (Math.floor(game.travelled / TAU) > game.lap) {
    game.lap += 1;
    game.speed *= 1.08;
    game.packets = [...game.packets.filter(packet => !packet.passed), ...placePackets(game.lap, game.angle, game.next)]
      .filter((packet, index, all) => all.findIndex(other => Math.abs(other.angle - packet.angle) < 0.01) === index);
    for (const packet of game.packets) packet.passed = false;
  }
  return game;
}
