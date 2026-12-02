import { folderName, protection } from "./tab-cleanup.sys.mjs";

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

/** Return named groups for loose, related tabs that can safely move. A
 * group is named for what its tabs are (a category, or their site's own
 * name), never a catch-all; a tab that fits nothing stays where it is. Tabs
 * you arranged by hand stay put. */
export function categorize(tabs, reusable = new Set()) {
  const found = new Map();
  for (const tab of tabs) {
    if (!tab.temporary || tab.grouped || tab.renamed || tab.arranged || tab.blank || protection(tab)) continue;
    let host;
    try { host = new URL(tab.url).hostname.replace(/^www\./, ""); } catch { continue; }
    if (!host) continue;
    const label = categoryOf(tab.url) ?? folderName(host);
    if (!found.has(label)) found.set(label, []);
    found.get(label).push(tab);
  }
  const names = [...new Set([...CATEGORIES, ...found.keys()])];
  return names.flatMap(label => {
    const tabs = found.get(label);
    return tabs && (tabs.length >= 2 || reusable.has(label)) ? [[label, tabs]] : [];
  });
}
