import { pageKey } from "./tab-cleanup.sys.mjs";

/** A rule can match a domain, URL pattern, title text, or a combination,
 * and can leave out sites or words (`except`, comma-separated). */
export function normalizeFolderRule(rule) {
  const domain = String(rule.domain ?? "").trim().toLowerCase().replace(/\.$/, "");
  const address = String(rule.address ?? "").trim();
  const title = String(rule.title ?? "").trim().normalize("NFKC").toLowerCase();
  const except = String(rule.except ?? "").split(",").map(item => item.trim().normalize("NFKC").toLowerCase()).filter(Boolean);
  if (domain && (domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain))) {
    throw new Error("Enter a domain such as example.com without a path.");
  }
  if (address.length > 300 || title.length > 120) throw new Error("Shorten the URL pattern or title filter.");
  if (except.length > 20 || except.some(item => item.length > 120)) throw new Error("Shorten the list of exceptions.");
  if (address && !address.replace(/\*/g, "")) throw new Error("Add text to the URL pattern.");
  if (!domain && !address && !title) throw new Error("Enter a domain, URL pattern, or title filter.");
  return { domain, address, title, ...except.length ? { except: except.join(", ") } : {} };
}

/** Use literal text and '*' only. Wildcards cannot execute a regular expression. */
function matchesAddress(url, pattern) {
  const pieces = pattern.split(/\*+/);
  if (pieces.length === 1) return url === pattern;
  const first = pieces.shift();
  const last = pieces.pop();
  if (!url.startsWith(first) || !url.endsWith(last)) return false;
  let index = first.length;
  const end = url.length - last.length;
  for (const part of pieces) {
    const found = url.indexOf(part, index);
    if (found === -1) return false;
    index = found + part.length;
  }
  return index <= end;
}

const sameSite = (host, domain) => host === domain || host.endsWith("." + domain);

/** An exception is a site (it has a dot and no spaces) or words in the title or address. */
function excepted(url, host, title, rule) {
  const items = String(rule.except ?? "").split(",").map(item => item.trim().toLowerCase()).filter(Boolean);
  return items.some(item => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(item) ? sameSite(host, item)
    : title.includes(item) || url.href.toLowerCase().includes(item));
}

export function matchesFolderRule(tab, rule) {
  let url;
  try { url = new URL(tab.url); } catch { return false; }
  if (!/^https?:$/.test(url.protocol)) return false;
  const host = url.hostname.replace(/\.$/, "");
  const title = String(tab.title ?? "").normalize("NFKC").toLowerCase();
  return (!rule.domain || sameSite(host, rule.domain)) &&
    (!rule.address || matchesAddress(url.href, rule.address)) &&
    (!rule.title || title.includes(rule.title)) &&
    !excepted(url, host, title, rule);
}

/** How narrow a rule is: an address pattern names more than a title, which
 * names more than a site; a longer site (docs.example.com) more than a
 * shorter one. Each part a rule has adds to it. */
export function ruleSpecificity(rule) {
  return (rule.address ? 10_000 + rule.address.replace(/\*/g, "").length : 0) +
    (rule.title ? 1_000 + rule.title.length : 0) +
    (rule.domain ? 100 + rule.domain.split(".").length * 10 : 0);
}

/** Which of several matching rules files a tab: the narrowest one. When two
 * are equally narrow nothing is filed, and `conflict` says which. Takes and
 * returns { folder, rule } pairs (any `folder` value). */
export function pickRule(matches) {
  if (matches.length <= 1) return { chosen: matches[0] ?? null, conflict: null };
  const ranked = matches.map(match => [ruleSpecificity(match.rule), match]).sort((a, b) => b[0] - a[0]);
  if (ranked[0][0] === ranked[1][0]) return { chosen: null, conflict: ranked.filter(([score]) => score === ranked[0][0]).map(([, match]) => match) };
  return { chosen: ranked[0][1], conflict: null };
}

/** The tab in a folder that already shows `tab`'s page, or null: then filing
 * `tab` there would only make a copy, so Cleanup closes it as a duplicate
 * instead. The same page is the same address once tracking and share
 * parameters are gone (or the address the page names as its own), whatever
 * container either is in: the folder's copy is the one you keep. A saved tab
 * that has wandered off still counts at the address it was saved with
 * (`initialUrl`). Tabs are { id, url, canonical, initialUrl }. */
export function copyInFolder(tab, held = []) {
  const keys = item => [item.url, item.canonical, item.initialUrl].filter(url => /^https?:/.test(url ?? "")).map(pageKey);
  const mine = new Set(keys(tab));
  if (!mine.size) return null;
  return held.find(other => other.id !== tab.id && keys(other).some(key => mine.has(key))) ?? null;
}
