/** A rule can match a domain, URL pattern, title text, or a combination. */
export function normalizeFolderRule(rule) {
  const domain = String(rule.domain ?? "").trim().toLowerCase().replace(/\.$/, "");
  const address = String(rule.address ?? "").trim();
  const title = String(rule.title ?? "").trim().normalize("NFKC").toLowerCase();
  if (domain && (domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain))) {
    throw new Error("Enter a domain such as example.com without a path.");
  }
  if (address.length > 300 || title.length > 120) throw new Error("Shorten the URL pattern or title filter.");
  if (address && !address.replace(/\*/g, "")) throw new Error("Add text to the URL pattern.");
  if (!domain && !address && !title) throw new Error("Enter a domain, URL pattern, or title filter.");
  return { domain, address, title };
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

export function matchesFolderRule(tab, rule) {
  let url;
  try { url = new URL(tab.url); } catch { return false; }
  if (!/^https?:$/.test(url.protocol)) return false;
  const host = url.hostname.replace(/\.$/, "");
  return (!rule.domain || host === rule.domain || host.endsWith("." + rule.domain)) &&
    (!rule.address || matchesAddress(url.href, rule.address)) &&
    (!rule.title || String(tab.title ?? "").normalize("NFKC").toLowerCase().includes(rule.title));
}
