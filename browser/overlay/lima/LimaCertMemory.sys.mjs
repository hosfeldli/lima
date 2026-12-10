/* Certificate memory. For each secure site you open in a regular window,
 * Lima remembers the certificate's issuer, public-key fingerprint and dates,
 * on this Mac only, under a salted hash of the site's name (so the file
 * isn't a list of sites you visit). It's never kept for private windows.
 * When a site's certificate changes unexpectedly (ui/cert-memory.sys.mjs
 * decides), the site panel says so with Details and It's Expected;
 * routine renewals stay quiet. Clearing history clears it, and Forget This
 * Site forgets the site's entry. Settings → Privacy & Security turns it off
 * (lima.certMemory.enabled). */

import { accept, judge, remember } from "resource://lima/ui/cert-memory.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  DeferredTask: "resource://gre/modules/DeferredTask.sys.mjs",
});

export const ENABLED_PREF = "lima.certMemory.enabled";
const FILE = "lima-cert-memory.json";

let store = null; // { salt, sites: { hash: record } }
let saver = null;
let loading = null;
// host → { change, current } for changes still to be shown or accepted (memory only).
const pending = new Map();

const enabled = () => Services.prefs.getBoolPref(ENABLED_PREF, true);
const path = () => PathUtils.join(PathUtils.profileDir, FILE);

function hex(bytes) { return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join(""); }

function digest(text) {
  const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hasher.init(Ci.nsICryptoHash.SHA256);
  const data = new TextEncoder().encode(text);
  hasher.update(data, data.length);
  return hex(Uint8Array.from(hasher.finish(false), char => char.charCodeAt(0)));
}

async function load() {
  if (store) return store;
  loading ??= (async () => {
    try { store = await IOUtils.readJSON(path()); } catch {}
    if (!store?.salt || typeof store.sites !== "object") store = { salt: hex(crypto.getRandomValues(new Uint8Array(16))), sites: {} };
    saver = new lazy.DeferredTask(() => IOUtils.writeJSON(path(), store, { tmpPath: `${path()}.tmp` }), 2000);
    return store;
  })();
  return loading;
}

const keyFor = host => digest(`${store.salt}:${String(host).toLowerCase()}`);

/** The certificate a secure channel or page shows: { issuer, spki, notBefore, notAfter, publicRoot, der } or null. */
export function certificateOf(secInfo) {
  try {
    const info = secInfo?.QueryInterface(Ci.nsITransportSecurityInfo);
    const cert = info?.serverCert;
    if (!cert) return null;
    const chain = info.succeededCertChain ?? [];
    return {
      issuer: cert.issuerOrganization || cert.issuerCommonName || cert.issuerName || "",
      spki: cert.sha256SubjectPublicKeyInfoDigest,
      notBefore: Math.round(cert.validity.notBefore / 1000),
      notAfter: Math.round(cert.validity.notAfter / 1000),
      publicRoot: !!info.isBuiltCertChainRootBuiltInRoot,
      chain: (chain.length ? chain : [cert]).map(item => item.getBase64DERString()),
    };
  } catch { return null; }
}

const observer = {
  observe(subject) {
    if (!enabled()) return;
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    try {
      const info = channel.loadInfo;
      if (info.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
      if (info.originAttributes?.privateBrowsingId) return;
      if (!channel.URI.schemeIs("https")) return;
      const current = certificateOf(channel.securityInfo);
      if (current) LimaCertMemory.see(channel.URI.host, current).catch(error => Cu.reportError(error));
    } catch {}
  },
};

export const LimaCertMemory = {
  started: false,

  start() {
    if (this.started) return;
    this.started = true;
    Services.obs.addObserver(observer, "http-on-examine-response");
    // Clearing history (and Clear All's history choice) clears this too.
    Services.obs.addObserver(() => this.clear().catch(() => {}), "browser:purge-session-history");
  },

  /** Records `current` for `host`; returns the change (quiet or not). */
  async see(host, current, now = Date.now()) {
    await load();
    const key = keyFor(host);
    const change = judge(store.sites[key], current, now);
    if (!change.quiet) pending.set(host, { change, current });
    else if (change.kind !== "same") pending.delete(host);
    // An unexpected certificate isn't learned until you say it's expected.
    if (change.quiet) {
      store.sites[key] = remember(store.sites[key], current, now);
      saver.arm();
    }
    return change;
  },

  /** The unexpected change on `host` this session, or null. */
  pendingFor(host) { return pending.get(host) ?? null; },

  /** "It's expected": the new certificate becomes the one Lima knows. */
  async accept(host) {
    const entry = pending.get(host);
    if (!entry) return false;
    await load();
    store.sites[keyFor(host)] = accept(entry.current);
    pending.delete(host);
    saver.arm();
    return true;
  },

  /** What's remembered for `host` (tests and the connection check). */
  async recordFor(host) {
    await load();
    return store.sites[keyFor(host)] ?? null;
  },

  async forget(host) {
    await load();
    delete store.sites[keyFor(host)];
    pending.delete(host);
    saver.arm();
  },

  async clear() {
    await load();
    store.sites = {};
    pending.clear();
    saver.arm();
    await saver.finalize();
    saver = new lazy.DeferredTask(() => IOUtils.writeJSON(path(), store, { tmpPath: `${path()}.tmp` }), 2000);
  },

  /** Writes now (tests, shutdown). */
  async flush() {
    await load();
    if (saver.isArmed) { saver.disarm(); await IOUtils.writeJSON(path(), store, { tmpPath: `${path()}.tmp` }); }
  },

  /** Firefox's certificate viewer for a chain. */
  detailsURL(current) {
    return `about:certificate?${(current?.chain ?? []).map(der => `cert=${encodeURIComponent(der)}`).join("&")}`;
  },
};
