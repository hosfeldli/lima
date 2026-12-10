/* Parallel, resumable downloads (roadmap G3).
 *
 * Gecko downloads a file over one connection. For a large file (8 MB or
 * more) from a server that takes byte ranges (Accept-Ranges: bytes, with an
 * ETag or Last-Modified to keep the pieces of one version), Lima fetches it
 * as four ranges at once and joins them, which is faster wherever one
 * connection is held back (a busy server, a long route, Wi-Fi that shares
 * the air). Each range is kept in its own file as it arrives: after sleep, a
 * Wi-Fi change or a dropped connection, a range picks up where it stopped
 * (If-Range, so a file that changed on the server is never stitched
 * together), immediately on wake or when the network comes back, otherwise
 * after a short wait.
 *
 * How: Gecko starts the download as usual. As soon as its response shows the
 * file qualifies (a GET, status 200, ranges, no content encoding, not a
 * private window), Lima stops that copy before it has written much and
 * starts the same download (same address, cookies, container, referrer and
 * target file) in the Downloads list with Lima's saver, so the list, its
 * progress ring, Download Rules and Retry all work as before. Anything
 * unexpected (a server that answers a range with the whole file, a changed
 * file, ranges that keep failing) falls back to an ordinary single download
 * of the same file. Across a restart the download is an ordinary one.
 *
 * Settings: `lima.downloads.parallel.enabled` (on), `.minBytes` (8 MB),
 * `.segments` (4, at most 6: Gecko's connections per server). */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  DownloadCopySaver: "resource://gre/modules/DownloadCore.sys.mjs",
  DownloadError: "resource://gre/modules/DownloadCore.sys.mjs",
  DownloadSaver: "resource://gre/modules/DownloadCore.sys.mjs",
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
  NetUtil: "resource://gre/modules/NetUtil.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const PREF = "lima.downloads.parallel";
export const DEFAULT_MIN_BYTES = 8 * 1024 * 1024;
export const DEFAULT_SEGMENTS = 4;
export const MAX_SEGMENTS = 6;
/** Tries per range before the whole download falls back to one connection. */
export const MAX_TRIES = 8;
const JOIN_CHUNK = 4 * 1024 * 1024;

const log = message => Services.console.logStringMessage(`[lima] parallel downloads: ${message}`);

/** Splits `total` bytes into at most `count` ranges of at least `minSegment`
 * bytes: [{ start, end }] with inclusive ends, in order, covering every byte. */
export function planSegments(total, count = DEFAULT_SEGMENTS, minSegment = 1024 * 1024) {
  if (!(total > 0)) return [];
  const pieces = Math.max(1, Math.min(count, Math.floor(total / minSegment) || 1));
  const size = Math.ceil(total / pieces);
  const segments = [];
  for (let start = 0; start < total; start += size) segments.push({ start, end: Math.min(total, start + size) - 1 });
  return segments;
}

/** The value for If-Range: a strong ETag, or else Last-Modified; null when
 * neither can promise the ranges come from one version of the file. */
export function rangeValidator(etag, lastModified) {
  if (etag && !/^W\//.test(etag.trim())) return etag.trim();
  if (lastModified && !Number.isNaN(Date.parse(lastModified))) return lastModified.trim();
  return null;
}

/** "bytes 100-199/1000" → { start, end, total }, or null. */
export function parseContentRange(value) {
  const match = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(value ?? "");
  if (!match) return null;
  return { start: Number(match[1]), end: Number(match[2]), total: match[3] === "*" ? null : Number(match[3]) };
}

/** Whether Lima should fetch this response's file in ranges, and if not, why. */
export function eligible({ url = "", isPrivate = false, method = "GET", status = 200, acceptRanges = "", contentEncoding = "",
  validator = null, total = -1, minBytes = DEFAULT_MIN_BYTES, enabled = true } = {}) {
  if (!enabled) return { ok: false, reason: "off" };
  if (isPrivate) return { ok: false, reason: "private window" };
  if (!/^https?:\/\//i.test(url)) return { ok: false, reason: "not http" };
  if (method !== "GET") return { ok: false, reason: "not a GET" };
  if (status !== 200) return { ok: false, reason: `status ${status}` };
  if (!/\bbytes\b/i.test(acceptRanges)) return { ok: false, reason: "no ranges" };
  if (contentEncoding && !/^\s*identity\s*$/i.test(contentEncoding)) return { ok: false, reason: "encoded" };
  if (!validator) return { ok: false, reason: "no validator" };
  if (!(total >= minBytes)) return { ok: false, reason: "small" };
  return { ok: true, reason: "" };
}

/** Wait before try `attempt` (1-based) of a range: 1, 2, 4… up to 30 s. */
export function retryDelay(attempt) {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1));
}

const RETRYABLE = new Set(["NS_ERROR_NET_RESET", "NS_ERROR_NET_INTERRUPT", "NS_ERROR_NET_TIMEOUT", "NS_ERROR_CONNECTION_REFUSED",
  "NS_ERROR_UNKNOWN_HOST", "NS_ERROR_OFFLINE", "NS_ERROR_NET_PARTIAL_TRANSFER", "NS_ERROR_PROXY_CONNECTION_REFUSED",
  "NS_ERROR_NET_TIMEOUT_EXTERNAL", "NS_ERROR_DOCUMENT_NOT_CACHED", "NS_ERROR_NET_INADEQUATE_SECURITY", "NS_ERROR_ABORT"]);
const errorName = status => Object.keys(Cr).find(key => Cr[key] === status) ?? String(status);

const prefs = {
  enabled: () => Services.prefs.getBoolPref(`${PREF}.enabled`, true),
  minBytes: () => Services.prefs.getIntPref(`${PREF}.minBytes`, DEFAULT_MIN_BYTES),
  segments: () => Math.max(2, Math.min(MAX_SEGMENTS, Services.prefs.getIntPref(`${PREF}.segments`, DEFAULT_SEGMENTS))),
};

/** Downloads in ranges now, for tests and Diagnostics: { url host, segments, retries }. */
const active = new Set();
/** What happened, newest last (site names only), for Diagnostics. */
const history = [];
const note = entry => { history.push({ at: Date.now(), ...entry }); if (history.length > 20) history.shift(); };
const siteOf = url => { try { return new URL(url).host; } catch { return ""; } };

/** Fails a whole parallel download: Lima falls back to one connection. */
class Fallback extends Error {}

/** A DownloadSaver that fetches ranges in parallel and joins them. */
function ParallelSaver(info) {
  this.info = info; // { url, validator, total, segments, loadingPrincipal, referrerInfo, cookieJarSettings, userContextId }
  this.canceled = false;
  this.channels = new Set();
  this.waits = new Set();
  this.retries = 0;
  this.sha256 = null;
  this.fallback = null;
}

ParallelSaver.prototype = {

  folder() {
    const dir = Services.dirsvc.get("TmpD", Ci.nsIFile);
    dir.append("lima-downloads");
    dir.append(this.info.id);
    return dir.path;
  },

  async execute(setProgress, setProperties) {
    this.canceled = false;
    if (this.fallback) return this.fallback.execute(setProgress, setProperties);
    const { total } = this.info;
    const folder = this.folder();
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    // A placeholder, as Gecko's own saver makes, so no other download takes the name.
    await IOUtils.writeUTF8(this.download.target.path, "", { mode: "appendOrCreate" });
    const segments = this.info.segments.map((range, index) => ({ ...range, index, path: PathUtils.join(folder, `${index}.part`), have: 0 }));
    for (const segment of segments) segment.have = await IOUtils.stat(segment.path).then(stat => stat.size, () => 0);
    // Progress: what each range has on disk plus what is arriving now.
    const report = () => setProgress(segments.reduce((sum, s) => sum + s.have + (s.live ?? 0), 0), total, false);
    report();
    const record = { site: siteOf(this.info.url), segments: segments.length, retries: 0 };
    active.add(record);
    this.addToHistory();
    try {
      await Promise.all(segments.map(segment => this.fetchSegment(segment, report, record)));
      if (this.canceled) throw new lazy.DownloadError({ message: "Saver canceled." });
      await this.join(segments);
      setProperties({ contentType: this.info.contentType });
      report();
      note({ site: record.site, outcome: "parallel", segments: segments.length, retries: record.retries });
    } catch (error) {
      for (const channel of this.channels) channel.cancel(Cr.NS_BINDING_ABORTED);
      if (this.canceled) throw new lazy.DownloadError({ message: "Saver canceled." });
      if (!(error instanceof Fallback)) throw error;
      // The server didn't keep to ranges: download it the ordinary way.
      log(`falling back to one connection: ${error.message}`);
      note({ site: record.site, outcome: "fallback", reason: error.message });
      await IOUtils.remove(folder, { recursive: true, ignoreAbsent: true });
      this.fallback = new lazy.DownloadCopySaver();
      this.fallback.download = this.download;
      return this.fallback.execute(setProgress, setProperties);
    } finally {
      active.delete(record);
    }
    await IOUtils.remove(folder, { recursive: true, ignoreAbsent: true });
    return undefined;
  },

  /** Fetches one range into its file, resuming and retrying until it's whole. */
  async fetchSegment(segment, report, record) {
    const length = segment.end - segment.start + 1;
    for (let attempt = 1; segment.have < length; attempt++) {
      if (this.canceled) return;
      if (attempt > MAX_TRIES) throw new Fallback(`range ${segment.index} failed ${MAX_TRIES} times`);
      const status = await this.fetchOnce(segment, report);
      if (Components.isSuccessCode(status) && segment.have >= length) return;
      if (this.canceled) return;
      const name = errorName(status);
      if (!Components.isSuccessCode(status) && !RETRYABLE.has(name)) throw new Fallback(`range ${segment.index}: ${name}`);
      record.retries++;
      this.retries++;
      // Wait, or less if the Mac wakes or the network comes back (resume()).
      await new Promise(resolve => {
        const wait = { resolve, timer: lazy.setTimeout(() => { this.waits.delete(wait); resolve(); }, retryDelay(attempt)) };
        this.waits.add(wait);
      });
    }
  },

  /** Retries every waiting range now (wake, or the network changed). */
  resume() {
    for (const wait of this.waits) { lazy.clearTimeout(wait.timer); wait.resolve(); }
    this.waits.clear();
  },

  /** One request for what's missing of `segment`; resolves with its status. */
  fetchOnce(segment, report) {
    const { url, validator, loadingPrincipal, referrerInfo, cookieJarSettings, userContextId } = this.info;
    const from = segment.start + segment.have;
    segment.live = 0;
    return new Promise(resolve => {
      const channel = lazy.NetUtil.newChannel({
        uri: url,
        contentPolicyType: Ci.nsIContentPolicy.TYPE_SAVEAS_DOWNLOAD,
        loadingPrincipal: loadingPrincipal ?? Services.scriptSecurityManager.getSystemPrincipal(),
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
      }).QueryInterface(Ci.nsIHttpChannel);
      channel.loadFlags |= Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING;
      if (referrerInfo) channel.referrerInfo = referrerInfo;
      if (cookieJarSettings) channel.loadInfo.cookieJarSettings = cookieJarSettings;
      if (userContextId) channel.loadInfo.originAttributes = { ...channel.loadInfo.originAttributes, userContextId };
      if (channel instanceof Ci.nsIHttpChannelInternal) {
        channel.channelIsForDownload = true;
        channel.forceAllowThirdPartyCookie = true;
      }
      channel.setRequestHeader("Range", `bytes=${from}-${segment.end}`, false);
      channel.setRequestHeader("If-Range", validator, false);
      channel.setRequestHeader("Accept-Encoding", "identity", false);
      const saver = Cc["@mozilla.org/network/background-file-saver;1?mode=streamlistener"].createInstance(Ci.nsIBackgroundFileSaver);
      const listener = saver.QueryInterface(Ci.nsIStreamListener);
      let settled = false;
      let refused = null;
      const finish = status => {
        if (settled) return;
        settled = true;
        this.channels.delete(channel);
        // What reached the file counts, even after a dropped connection.
        IOUtils.stat(segment.path).then(stat => stat.size, () => 0).then(size => {
          segment.have = Math.min(size, segment.end - segment.start + 1);
          segment.live = 0;
          report();
          resolve(refused ?? status);
        });
      };
      saver.observer = { onTargetChange() {}, onSaveComplete: (_saver, status) => finish(status) };
      this.channels.add(channel);
      channel.asyncOpen({
        onStartRequest: request => {
          listener.onStartRequest(request);
          const http = request.QueryInterface(Ci.nsIHttpChannel);
          let range = null;
          try { range = parseContentRange(http.getResponseHeader("Content-Range")); } catch {}
          // 200 means the server sent the whole file (If-Range: it changed).
          if (http.responseStatus !== 206 || !range || range.start !== from || (range.total !== null && range.total !== this.info.total)) {
            refused = Cr.NS_ERROR_ENTITY_CHANGED;
            request.cancel(Cr.NS_ERROR_ENTITY_CHANGED);
            return;
          }
          if (segment.have > 0) saver.enableAppend();
          saver.setTarget(new lazy.FileUtils.File(segment.path), true);
        },
        onDataAvailable: (request, stream, offset, count) => {
          if (this.canceled) { request.cancel(Cr.NS_BINDING_ABORTED); return; }
          listener.onDataAvailable(request, stream, offset, count);
          segment.live = (segment.live ?? 0) + count;
          report();
        },
        onStopRequest: (request, status) => {
          try { listener.onStopRequest(request, status); } finally {
            if (Components.isSuccessCode(status) && !refused) saver.finish(Cr.NS_OK);
            else if (refused || !saver.observer) finish(refused ?? status);
          }
        },
      });
    }).then(status => {
      if (status === Cr.NS_ERROR_ENTITY_CHANGED) throw new Fallback(`range ${segment.index}: the file changed or ranges were refused`);
      return status;
    });
  },

  /** Joins the ranges into the target file, hashing as it goes. */
  async join(segments) {
    const target = this.download.target.path;
    const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
    hash.init(Ci.nsICryptoHash.SHA256);
    await IOUtils.write(target, new Uint8Array(0), { mode: "overwrite" });
    for (const segment of segments) {
      const length = segment.end - segment.start + 1;
      for (let offset = 0; offset < length; offset += JOIN_CHUNK) {
        if (this.canceled) throw new lazy.DownloadError({ message: "Saver canceled." });
        const bytes = await IOUtils.read(segment.path, { offset, maxBytes: Math.min(JOIN_CHUNK, length - offset) });
        hash.update(bytes, bytes.length);
        await IOUtils.write(target, bytes, { mode: "append" });
      }
    }
    this.sha256 = hash.finish(false);
  },

  cancel() {
    this.canceled = true;
    this.fallback?.cancel();
    for (const channel of this.channels) channel.cancel(Cr.NS_BINDING_ABORTED);
    this.resume();
  },

  async removeData(canRemoveFinalTarget = false) {
    if (this.fallback) return this.fallback.removeData(canRemoveFinalTarget);
    await IOUtils.remove(this.folder(), { recursive: true, ignoreAbsent: true });
    const target = this.download.target.path;
    const size = await IOUtils.stat(target).then(stat => stat.size, () => -1);
    if (size === 0 || (canRemoveFinalTarget && size >= 0)) await IOUtils.remove(target, { ignoreAbsent: true });
    return undefined;
  },

  // After a restart it's an ordinary download (Retry fetches it whole).
  toSerializable() { return "copy"; },
  getSha256Hash() { return this.fallback ? this.fallback.getSha256Hash() : this.sha256; },
  getSignatureInfo() { return this.fallback ? this.fallback.getSignatureInfo() : []; },
  getRedirects() { return this.fallback ? this.fallback.getRedirects() : null; },
};

const savers = new Set();
let list = null;
const considered = new WeakSet();

/** The response behind a download Gecko started, if it's there yet. */
function responseOf(download) {
  const request = download.saver?.request;
  if (!(request instanceof Ci.nsIHttpChannel)) return null;
  const header = name => { try { return request.getResponseHeader(name); } catch { return ""; } };
  let status = 0;
  try { status = request.responseStatus; } catch { return null; }
  return { request, url: request.URI.spec, method: request.requestMethod, status, acceptRanges: header("Accept-Ranges"),
    contentEncoding: header("Content-Encoding"), validator: rangeValidator(header("ETag"), header("Last-Modified")),
    total: request.contentLength, contentType: request.contentType };
}

export const LimaParallelDownloads = {
  /** Listens for downloads Gecko starts; called once at startup. */
  async start() {
    if (list) return;
    list = await lazy.Downloads.getList(lazy.Downloads.PUBLIC);
    const view = { onDownloadAdded: download => this.consider(download), onDownloadChanged: download => this.consider(download) };
    await list.addView(view);
    // Sleep, Wi-Fi changes and VPNs break connections: retry at once when back.
    for (const topic of ["wake_notification", "network:link-status-changed", "network:offline-status-changed"]) {
      Services.obs.addObserver((_subject, _topic, data) => {
        if (data === "down" || data === "offline") return;
        for (const saver of savers) saver.resume();
      }, topic);
    }
  },

  /** Takes over `download` (one Gecko started) when its file qualifies. */
  consider(download) {
    if (considered.has(download) || download.stopped || download.saver instanceof ParallelSaver) return;
    if (!("request" in (download.saver ?? {}))) return; // only downloads Gecko started from a page (its legacy saver)
    const response = responseOf(download);
    if (!response) return; // no response yet: the next change will tell
    considered.add(download);
    const verdict = eligible({ ...response, isPrivate: download.source.isPrivate, enabled: prefs.enabled(), minBytes: prefs.minBytes() });
    if (!verdict.ok) return;
    this.takeOver(download, response).catch(error => log(`couldn't take over: ${error}`));
  },

  async takeOver(original, response) {
    const { source, target } = original;
    const info = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      url: response.url, validator: response.validator, total: response.total, contentType: response.contentType,
      segments: planSegments(response.total, prefs.segments()), loadingPrincipal: source.loadingPrincipal,
      referrerInfo: source.referrerInfo, cookieJarSettings: source.cookieJarSettings, userContextId: source.userContextId,
    };
    // Stop Gecko's copy and clear what it wrote, then start Lima's.
    await original.finalize(true);
    await list.remove(original);
    const download = await lazy.Downloads.createDownload({
      source: { url: response.url, isPrivate: false, referrerInfo: source.referrerInfo, cookieJarSettings: source.cookieJarSettings,
        userContextId: source.userContextId, loadingPrincipal: source.loadingPrincipal },
      target: { path: target.path },
      contentType: response.contentType,
    });
    // Gecko's DownloadSaver, loaded only when a download qualifies.
    if (Object.getPrototypeOf(ParallelSaver.prototype) !== lazy.DownloadSaver.prototype) {
      Object.setPrototypeOf(ParallelSaver.prototype, lazy.DownloadSaver.prototype);
    }
    const saver = new ParallelSaver(info);
    saver.download = download;
    download.saver = saver;
    savers.add(saver);
    await list.add(download);
    download.start().catch(() => {}).finally(() => { if (download.stopped) savers.delete(saver); });
    log(`${siteOf(response.url)}: ${info.segments.length} ranges`);
    return download;
  },

  /** What's running and what happened, by site, for Diagnostics and tests. */
  status() {
    return { active: [...active].map(entry => ({ ...entry })), recent: history.map(entry => ({ ...entry })) };
  },

  /** Retries waiting ranges now, as on wake. */
  resumeAll() { for (const saver of savers) saver.resume(); },
};
