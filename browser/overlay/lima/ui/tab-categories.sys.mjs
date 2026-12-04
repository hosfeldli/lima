import { folderName, isLoose, knownName } from "./tab-cleanup.sys.mjs";
import { gatherLoose } from "./tab-semantic.sys.mjs";

/* What kind of page a tab is, from its address alone: nothing is looked up or
 * sent anywhere. Pure (no Gecko APIs), so `browser/tests` runs it in Node.
 * The broom sorts temporary tabs into one group per category; a page that
 * fits none stays loose rather than in a catch-all. */

const SITES = [
  ["Shopping", "amazon ebay etsy walmart target bestbuy costco wayfair ikea homedepot lowes aliexpress temu shein zappos nordstrom macys newegg rei uniqlo sephora instacart westelm crateandbarrel uncommongoods"],
  ["Development", "github gitlab bitbucket stackoverflow stackexchange npmjs pypi crates vercel netlify sentry docker codepen jsfiddle rust-lang swift python nodejs localhost"],
  ["Watch & listen", "youtube youtu netflix hulu disneyplus primevideo vimeo twitch spotify soundcloud max hbomax peacocktv paramountplus tidal bandcamp"],
  ["Social", "reddit facebook instagram threads twitter x linkedin tiktok pinterest bsky tumblr mastodon discord snapchat"],
  ["News", "nytimes washingtonpost theguardian cnn bbc reuters apnews bloomberg wsj npr theverge arstechnica techcrunch wired axios politico ft economist"],
  ["Travel", "airbnb booking expedia kayak tripadvisor hotels vrbo delta united southwest aa marriott hilton uber lyft amtrak"],
  ["Food", "allrecipes seriouseats bonappetit epicurious foodnetwork simplyrecipes opentable resy doordash ubereats grubhub yelp"],
  ["Finance", "chase bankofamerica wellsfargo capitalone americanexpress paypal venmo fidelity schwab vanguard robinhood coinbase stripe intuit"],
  ["Reference", "wikipedia wiktionary britannica arxiv jstor pubmed merriam-webster khanacademy coursera archive"],
  ["Work", "notion slack asana trello atlassian jira linear figma miro airtable dropbox box zoom canva wix monday clickup"],
  ["AI", "chatgpt openai claude anthropic perplexity huggingface midjourney"],
];
const BY_NAME = new Map(SITES.flatMap(([category, names]) => names.split(" ").map(name => [name, category])));

// Parts of a site that are a different kind of page from the site itself.
const HOSTS = [
  [/^(mail|calendar|docs|drive|sheets|slides|meet|keep)\.google\./, "Work"],
  [/^(outlook|teams|onedrive)\.(live|office|microsoft)\./, "Work"],
  [/^(news)\.(google|ycombinator|yahoo)\./, "News"],
  [/^music\.(youtube|apple|amazon)\./, "Watch & listen"],
  [/^aws\.amazon\.|\.aws\.amazon\.|^console\.cloud\.google\./, "Development"],
  [/^developer\.|^docs\.(python|rs|swift|github)\b/, "Development"],
  [/^cooking\.nytimes\./, "Food"],
  [/^(shopping)\.google\./, "Shopping"],
  [/^gemini\.google\./, "AI"],
  [/\.(edu)$/, "Reference"],
];
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov"]);

/** The order groups appear in. */
export const CATEGORIES = [...SITES.map(([category]) => category), "Notes", "Chats", "Lima"];

/** A site's own name: "www.amazon.co.uk" → "amazon". */
function siteName(host) {
  const parts = host.split(".");
  if (parts.length === 1) return parts[0];
  const cut = parts.length > 2 && parts.at(-1).length === 2 && SECOND_LEVEL.has(parts.at(-2)) ? 3 : 2;
  return parts.at(-cut);
}

/** A tab's category, or null. */
export function categoryOf(url) {
  if (/^about:lima\?note=/.test(url ?? "")) return "Notes";
  if (/^about:lima\?chat=/.test(url ?? "")) return "Chats";
  if (/^about:(lima\?|downloads)/.test(url ?? "")) return "Lima";
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(parsed.protocol)) return null;
  const host = parsed.hostname.toLowerCase();
  if (host === "127.0.0.1" || host === "[::1]") return "Development";
  for (const [pattern, category] of HOSTS) if (pattern.test(host)) return category;
  return BY_NAME.get(siteName(host)) ?? null;
}

/** The part of a host that names the site: "docs.python.org" → "python.org". */
export function domainOf(host) {
  const parts = String(host ?? "").toLowerCase().replace(/^www\./, "").split(".");
  if (/^[\d.]+$/.test(host) || parts.length < 2) return parts.join(".");
  const cut = parts.length > 2 && parts.at(-1).length === 2 && SECOND_LEVEL.has(parts.at(-2)) ? 3 : 2;
  return parts.slice(-cut).join(".");
}
const hostOf = url => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

const SEPARATOR = /\s+[|·•–—-]\s+/;
const GENERIC = /^(home|dashboard|settings|search|results|log ?in|sign ?in|untitled|new tab|inbox|loading|page|index|docs|documentation|blog|news)$/i;
const fold = text => String(text ?? "").normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();

/** What tabs from one site call it at the end of their titles
 * ("Soup | smitten kitchen" → "Smitten Kitchen"), or null. */
function titleName(tabs, domain) {
  const ends = tabs.map(tab => String(tab.title ?? "").split(SEPARATOR)).filter(parts => parts.length > 1).map(parts => parts.at(-1).trim());
  if (ends.length < 2 || ends.length < tabs.length - 1) return null;
  const name = ends[0];
  if (!ends.every(end => end.toLowerCase() === name.toLowerCase()) || name.length < 2 || name.length > 24 || GENERIC.test(name) || !/\p{L}/u.test(name)) return null;
  // Every tab says it, or it spells the site's own name.
  const own = fold(domain.split(".")[0]);
  if (ends.length < tabs.length && !(fold(name).includes(own) || own.includes(fold(name)))) return null;
  // All lowercase is the site's styling; a heading reads better capitalized.
  return name === name.toLowerCase() ? name.replace(/(^|\s)(\p{L})/gu, (_, space, letter) => space + letter.toUpperCase()) : name;
}

/** A name for tabs that all come from one site: its well-known name, the
 * name its pages give it, or one made from its address. */
function siteLabel(tabs, domain) {
  const hosts = new Set(tabs.map(tab => hostOf(tab.url)));
  const host = hosts.size === 1 ? [...hosts][0] : domain;
  return knownName(host) ?? knownName(domain) ?? titleName(tabs, domain) ?? folderName(host);
}

/** Can the broom move this tab into a group? Loose temporary web pages
 * only. Moving loses nothing, so the tab you're on, one playing or one in a
 * call can move; tabs you arranged, renamed, saved or split stay. */
export function movable(tab) {
  return isLoose(tab) && !tab.blank && !tab.pinned && !tab.essential && !tab.split && !tab.live && /^https?:/.test(tab.url ?? "");
}

/** Named groups for loose, related tabs. Tabs of one kind (a category)
 * gather; when they all come from one site the group takes the site's name
 * ("Wikipedia", not "Reference"). Tabs in no category gather by site. A
 * group needs two tabs, or an existing group of that name to join
 * (`reusable`); a tab that fits nothing stays where it is, never in a
 * catch-all. With `similar(a, b)` (how alike two tab ids are, from shared
 * words and the Mac's language model), tabs left loose join the group
 * they're most like or gather by meaning (tab-semantic.sys.mjs). Returns
 * [label, tabs] pairs. */
export function categorize(tabs, reusable = new Set(), { similar = null, thresholds = undefined } = {}) {
  const byCategory = new Map();
  const bySite = new Map();
  for (const tab of tabs) {
    if (!movable(tab)) continue;
    const host = hostOf(tab.url);
    if (!host) continue;
    const category = categoryOf(tab.url);
    const [bucket, key] = category ? [byCategory, category] : [bySite, domainOf(host)];
    if (!bucket.has(key)) bucket.set(key, []);
    bucket.get(key).push(tab);
  }
  const found = [];
  for (const [category, list] of byCategory) {
    const domains = new Set(list.map(tab => domainOf(hostOf(tab.url))));
    const label = domains.size === 1 && !reusable.has(category) ? siteLabel(list, [...domains][0]) : category;
    found.push({ label, list, rank: CATEGORIES.indexOf(category) });
  }
  for (const [domain, list] of bySite) found.push({ label: siteLabel(list, domain), list, rank: CATEGORIES.length });
  // Two buckets can arrive at one name ("Google Docs" …): they share a group.
  const named = new Map();
  for (const item of found.sort((a, b) => a.rank - b.rank)) {
    const same = named.get(item.label);
    if (same) same.list.push(...item.list); else named.set(item.label, item);
  }
  const kept = [...named.values()].filter(({ label, list }) => list.length >= 2 || reusable.has(label));
  if (similar) {
    const loose = [...named.values()].filter(item => !kept.includes(item)).flatMap(({ list }) => list);
    kept.push(...gatherLoose(kept, loose, similar, thresholds));
  }
  return kept.map(({ label, list }) => [label, list]);
}
