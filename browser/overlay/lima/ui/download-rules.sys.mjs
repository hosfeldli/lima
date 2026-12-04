/* Download rules: when a download finishes, a rule you made moves it into
 * a folder you picked, by kind of file or by the site it came from. Pure,
 * so `browser/tests` runs it in Node; LimaDownloadRules.sys.mjs moves files.
 *
 * A rule: { id, kind: "type" | "site", match: "images" | "github.com", folder: "/Users/…/Pictures" } */

export const FILE_TYPES = [
  { id: "images", title: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "svg", "bmp", "tif", "tiff", "avif"] },
  { id: "pdfs", title: "PDFs", extensions: ["pdf"] },
  { id: "documents", title: "Documents", extensions: ["doc", "docx", "pages", "txt", "rtf", "md", "odt", "key", "keynote", "ppt", "pptx", "xls", "xlsx", "numbers", "csv", "epub"] },
  { id: "archives", title: "Archives", extensions: ["zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar"] },
  { id: "installers", title: "Disk Images and Installers", extensions: ["dmg", "pkg", "iso", "app"] },
  { id: "audio", title: "Audio", extensions: ["mp3", "m4a", "wav", "aac", "flac", "ogg", "aiff"] },
  { id: "video", title: "Video", extensions: ["mp4", "mov", "m4v", "mkv", "webm", "avi"] },
];
export const FILE_TYPE = Object.fromEntries(FILE_TYPES.map(type => [type.id, type]));

const extensionOf = name => (String(name ?? "").toLowerCase().match(/\.([a-z0-9]{1,10})$/)?.[1] ?? "");
const hostOf = url => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
const folderName = path => String(path ?? "").replace(/\/+$/, "").split("/").pop() || path;

/** The site a rule names: "https://www.GitHub.com/x" → "github.com"; "" when it isn't one. */
export function ruleSite(text) {
  const value = String(text ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value) ? value : "";
}

/** Rules as saved, cleaned: known kinds, a site or type, an absolute folder. */
export function cleanRules(rules) {
  return (Array.isArray(rules) ? rules : []).filter(rule => rule && typeof rule === "object" && typeof rule.folder === "string" && rule.folder.startsWith("/")
    && (rule.kind === "type" ? !!FILE_TYPE[rule.match] : rule.kind === "site" && !!ruleSite(rule.match)))
    .map(rule => ({ id: String(rule.id ?? `${rule.kind}:${rule.match}`), kind: rule.kind, match: rule.kind === "site" ? ruleSite(rule.match) : rule.match, folder: rule.folder }))
    .slice(0, 50);
}

/** The first rule for a finished download ({ name, url, referrer }); a site
 * rule matches the file's address or the page it came from, subdomains too. */
export function matchRule(rules, { name = "", url = "", referrer = "" } = {}) {
  const extension = extensionOf(name);
  const hosts = [hostOf(url), hostOf(referrer)].filter(Boolean);
  return cleanRules(rules).find(rule => rule.kind === "type"
    ? FILE_TYPE[rule.match].extensions.includes(extension)
    : hosts.some(host => host === rule.match || host.endsWith(`.${rule.match}`))) ?? null;
}

/** "Images → Pictures", "github.com → Code". */
export function ruleSummary(rule) {
  const what = rule.kind === "type" ? FILE_TYPE[rule.match]?.title ?? rule.match : `From ${rule.match}`;
  return `${what} → ${folderName(rule.folder)}`;
}

/** A name in the folder that isn't taken: "report.pdf", "report 2.pdf", … */
export function freeName(name, taken) {
  const has = typeof taken === "function" ? taken : candidate => taken.has(candidate);
  if (!has(name)) return name;
  const match = String(name).match(/^(.*?)(\.[^.]+)?$/);
  for (let n = 2; n < 1000; n++) {
    const candidate = `${match[1]} ${n}${match[2] ?? ""}`;
    if (!has(candidate)) return candidate;
  }
  return `${match[1]} ${Date.now()}${match[2] ?? ""}`;
}
