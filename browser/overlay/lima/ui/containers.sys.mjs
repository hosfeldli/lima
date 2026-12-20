/* Containers: folders whose tabs keep their own cookies, site data, cache
 * and sign-ins (Firefox's contextual identities, one userContextId each).
 * The plain rules LimaContainers.sys.mjs follows, kept here so node can test
 * them:
 *
 *  - which folder is which container (a saved map, folder id → container id),
 *  - the colour a new container gets (the folder colours, least used first),
 *  - which pages move into a container (web pages; Lima's own pages don't),
 *  - and the keys Forget on Close uses, one per site per container. */

/** Container colours, in the order new containers take them. Each is both a
 * folder colour (ui/folder-colors.sys.mjs) and a Firefox container colour,
 * by the same name; grey is a folder colour only. */
export const CONTAINER_COLORS = Object.freeze(["blue", "purple", "green", "orange", "red", "turquoise", "pink", "yellow"]);

/** Firefox's icon for every Lima container (the row shows Lima's own mark). */
export const CONTAINER_ICON = "fingerprint";

export const DEFAULT_NAME = "New Container";

/** The saved map, cleaned: folder ids to positive container ids. */
export function parseContainers(saved) {
  let parsed = {};
  try { parsed = JSON.parse(saved || "{}"); } catch {}
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out = {};
  for (const [folderId, value] of Object.entries(parsed)) {
    const id = Number(value);
    if (typeof folderId === "string" && folderId && folderId.length <= 200 && Number.isInteger(id) && id > 0) out[folderId] = id;
  }
  return out;
}

/** The colour for a new container: the first that fewest containers use. */
export function nextColor(used = []) {
  const counts = new Map(CONTAINER_COLORS.map(color => [color, 0]));
  for (const color of used) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
  return [...counts].reduce((best, entry) => entry[1] < best[1] ? entry : best)[0];
}

/** A colour Lima can show for a container, or the first one. */
export function containerColor(color) {
  return CONTAINER_COLORS.includes(color) ? color : CONTAINER_COLORS[0];
}

/** A name no other container has: "New Container", then "New Container 2"
 * and on, so Open in Container never lists two the same. */
export function uniqueName(label, taken = []) {
  const names = new Set(taken.map(name => String(name).toLowerCase()));
  const base = containerName(label);
  if (!names.has(base.toLowerCase())) return base;
  for (let count = 2; ; count++) {
    const name = `${base} ${count}`;
    if (!names.has(name.toLowerCase())) return name;
  }
}

/** A container's name from its folder's label. */
export function containerName(label) {
  const name = String(label ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  return name || DEFAULT_NAME;
}

/** Whether a tab showing `url` is reopened when it moves into a container.
 * Web pages and blank tabs are; Lima's and Firefox's own pages keep theirs. */
export function movesIntoContainer(url) {
  return /^https?:/i.test(String(url ?? "")) || url === "about:blank";
}

/** Forget on Close keeps one key per site and container. */
export function siteKey(site, userContextId = 0) {
  return `${site}|${Number(userContextId) || 0}`;
}

/** What closing the last tab of a site in one container clears: that
 * container's data for the site always, history only once no container has
 * the site open. `open` are the siteKey()s of every tab left. */
export function forgetPlan(site, userContextId, open) {
  const key = siteKey(site, userContextId);
  if (!site || open.includes(key)) return null;
  return { userContextId: Number(userContextId) || 0, history: !open.some(other => other.startsWith(`${site}|`)) };
}
