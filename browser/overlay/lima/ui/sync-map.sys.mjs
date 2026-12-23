/* The Sync Map: which container on one Mac syncs with which container on
 * another (LimaSync.sys.mjs applies it; LimaSyncMap.sys.mjs draws it).
 * Pure, for the node tests.
 *
 * Every Mac publishes one "macs" record: its name and its containers. Links
 * you draw are "links" records, shared by all your Macs, so every Mac draws
 * the same map: { a, b, on: true, cookies }, a and b node ids (mac id,
 * "container", the name).
 *
 * Only container to container, on two different Macs: that's the one kind
 * of link, so the map stays simple and nothing outside a container you
 * chose ever moves. Zen's Spaces aren't on it (Lima shows one sidebar and
 * hides the rest), and nor is a main Space. Records older Lima wrote with
 * Spaces, same-name Space links or links to a main Space are ignored.
 *
 * What travels where: containers linked together, across all your Macs,
 * share one channel: c:name when they all have one name and no other group
 * does, else c:␂ and the group's first node id. */

const SEP = "\u0001";
const LINK_SEP = "\u0003";
export const GROUP_PREFIX = "\u0002";

export const NODE_TYPES = Object.freeze(["container"]);

const clean = value => String(value ?? "").trim().slice(0, 80);
const fold = value => clean(value).toLocaleLowerCase();

export function nodeID(mac, type, name) {
  return [String(mac ?? ""), type, clean(name)].join(SEP);
}

export function parseNodeID(id) {
  const [mac = "", type = "", ...rest] = String(id ?? "").split(SEP);
  return { mac, type, name: rest.join(SEP) };
}

/** A link's id: its two ends, in order, so either Mac drawing it names it alike. */
export function linkID(a, b) {
  return [String(a), String(b)].sort().join(LINK_SEP);
}

/** This Mac's record for the map: its name and its containers, by name. */
export function macRecord(id, { name = "Mac", containers = [], kinds = null, version = "" } = {}) {
  const seen = new Set();
  const container = (containers ?? []).filter(item => {
    const key = fold(item?.name);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(item => ({ name: clean(item.name), ...(item.color ? { color: String(item.color).slice(0, 20) } : {}) }));
  return { i: String(id), v: { name: clean(name) || "Mac", containers: container,
    ...(Array.isArray(kinds) ? { kinds: cleanKinds(kinds) } : {}), ...(cleanVersion(version) ? { version: cleanVersion(version) } : {}) } };
}

/** What a Mac says it syncs: short kind ids, sorted, at most 16. */
function cleanKinds(kinds) {
  return [...new Set((kinds ?? []).filter(kind => typeof kind === "string" && /^[A-Za-z]{1,24}$/.test(kind)))].sort().slice(0, 16);
}

/** A Lima version as another Mac gave it ("6.5.10"), or "". */
function cleanVersion(version) {
  return /^\d{1,4}(\.\d{1,4}){0,3}$/.test(String(version ?? "")) ? String(version) : "";
}

/** A link record between two containers. */
export function linkRecord(a, b, { cookies = false } = {}) {
  return { i: linkID(a, b), v: { a: String(a), b: String(b), on: true, ...(cookies ? { cookies: true } : {}) } };
}

/** The map from the records: { me, macs: [{ id, name, me, containers }], nodes, edges }.
 * `macs` and `links` are records ({ i, v }); tombstones (no v) are skipped,
 * and so is anything older Lima drew that isn't container to container.
 * Edges: { id, a, b, by: "drawn", cookies }. This Mac comes first, then the
 * others by name. */
export function buildMap(macs, links, me, mine = null) {
  const byMac = new Map();
  for (const record of macs ?? []) if (record?.v && record.i) byMac.set(record.i, record.v);
  if (mine) byMac.set(me, mine);
  const list = [...byMac].map(([id, value]) => {
    const seen = new Set();
    const containers = (value.containers ?? []).filter(container => {
      const key = fold(container?.name);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(container => ({ id: nodeID(id, "container", container.name), mac: id, type: "container",
      name: clean(container.name), color: container.color ?? "" }));
    // `kinds` is null for a Mac on a Lima that didn't say (6.5.9 and earlier).
    return { id, name: clean(value.name) || "Mac", me: id === me, containers,
      kinds: Array.isArray(value.kinds) ? cleanKinds(value.kinds) : null, version: cleanVersion(value.version) };
  }).sort((x, y) => (y.me - x.me) || x.name.localeCompare(y.name) || x.id.localeCompare(y.id));
  const nodes = new Map();
  for (const mac of list) for (const node of mac.containers) nodes.set(node.id, node);

  const edges = [];
  for (const record of links ?? []) {
    const value = record?.v;
    if (!value?.a || !value?.b || value.on === false) continue;
    const a = nodes.get(value.a), b = nodes.get(value.b);
    if (!a || !b || connectProblem(a, b)) continue;
    const id = linkID(a.id, b.id);
    if (edges.some(edge => edge.id === id)) continue;
    edges.push({ id, a: a.id, b: b.id, by: "drawn", cookies: !!value.cookies });
  }
  return { me, macs: list, nodes, edges };
}

/** Why two nodes can't be linked, in plain words, or null. */
export function connectProblem(a, b) {
  if (!a || !b) return "That isn't on the map any more.";
  if (a.type !== "container" || b.type !== "container") return "Only a container links, to a container on another Mac.";
  if (a.mac === b.mac) return "Link it to a container on another Mac.";
  return null;
}

/** What linking `from` with every other node would do: [{ node, problem, linked }]. */
export function targetsFor(map, fromId) {
  const from = map.nodes.get(fromId);
  if (!from) return [];
  const linked = new Set(map.edges.filter(edge => edge.a === fromId || edge.b === fromId).map(edge => edge.a === fromId ? edge.b : edge.a));
  return [...map.nodes.values()].filter(node => node.mac !== from.mac)
    .map(node => ({ node, problem: connectProblem(from, node), linked: linked.has(node.id) }));
}

/** The records that link `a` and `b`. Returns { put, remove } (link ids). */
export function planConnect(map, a, b, { cookies = false } = {}) {
  const problem = connectProblem(map.nodes.get(a), map.nodes.get(b));
  if (problem) throw new Error(problem);
  const id = linkID(a, b);
  if (map.edges.some(edge => edge.id === id)) return { put: [], remove: [] };
  return { put: [linkRecord(a, b, { cookies })], remove: [] };
}

/** The records that unlink an edge. */
export function planDisconnect(map, edgeId) {
  return map.edges.some(item => item.id === edgeId) ? { put: [], remove: [edgeId] } : { put: [], remove: [] };
}

/** Groups of linked containers: [[nodeId, …], …], each sorted. */
function groups(map) {
  const parent = new Map();
  const find = id => { while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); } return id; };
  for (const node of map.nodes.values()) parent.set(node.id, node.id);
  for (const edge of map.edges) {
    if (!parent.has(edge.a) || !parent.has(edge.b)) continue;
    const x = find(edge.a), y = find(edge.b);
    if (x !== y) parent.set(x, y);
  }
  const out = new Map();
  for (const id of parent.keys()) {
    const root = find(id);
    if (!out.has(root)) out.set(root, []);
    out.get(root).push(id);
  }
  return [...out.values()].map(ids => ids.sort());
}

/** Each of this Mac's linked containers' choices, by name: { mode: "map",
 * channel, cookies }. A container left out stays on this Mac. Two
 * containers on one Mac linked into one group would fight over its tabs:
 * only the first by name takes part. */
export function containerPlan(map) {
  const choices = {};
  const all = groups(map).filter(ids => ids.length > 1);
  const used = new Map();
  for (const ids of all) {
    const names = new Set(ids.map(id => fold(map.nodes.get(id).name)));
    if (names.size === 1) { const [name] = names; used.set(name, (used.get(name) ?? 0) + 1); }
  }
  for (const ids of all) {
    const members = ids.map(id => map.nodes.get(id));
    const names = new Set(members.map(node => fold(node.name)));
    const [only] = names;
    const channel = names.size === 1 && used.get(only) === 1 ? `c:${only}` : `c:${GROUP_PREFIX}${ids[0]}`;
    const mine = members.filter(node => node.mac === map.me).sort((x, y) => x.name.localeCompare(y.name));
    if (!mine.length) continue;
    const node = mine[0];
    const cookies = map.edges.some(edge => edge.cookies && (edge.a === node.id || edge.b === node.id));
    choices[node.name] = { mode: "map", channel, cookies };
  }
  return { choices };
}

/** Plain words for a node's links: "Work on Studio, Job on Air". */
export function linksText(map, nodeId) {
  const names = map.edges.filter(edge => edge.a === nodeId || edge.b === nodeId).map(edge => {
    const other = map.nodes.get(edge.a === nodeId ? edge.b : edge.a);
    const mac = map.macs.find(item => item.id === other.mac);
    return `${other.name} on ${mac?.name ?? "another Mac"}`;
  });
  return names.length ? names.join(", ") : "Only on this Mac";
}

/** One click for the easy case: containers with the same name on two Macs,
 * not linked yet. [{ a, b, name, mac }] */
export function suggestions(map) {
  const out = [];
  const mine = map.macs.find(mac => mac.me);
  if (!mine) return out;
  const linked = new Set(map.edges.map(edge => edge.id));
  for (const container of mine.containers) {
    for (const mac of map.macs) {
      if (mac.me) continue;
      const twin = mac.containers.find(other => fold(other.name) === fold(container.name));
      if (twin && !linked.has(linkID(container.id, twin.id))) out.push({ a: container.id, b: twin.id, name: container.name, mac: mac.name });
    }
  }
  return out;
}

/** Ready-made choices for What syncs: which kinds each turns on. */
export const SYNC_PRESETS = Object.freeze([
  { id: "everything", title: "Everything", detail: "All of it except sign-ins, which you turn on yourself.",
    kinds: ["notebook", "settings", "learning", "containers", "cookbook", "containerTabs"] },
  { id: "containers", title: "Just my containers", detail: "The containers you link, and their setup.",
    kinds: ["containers", "containerTabs"] },
  { id: "notes", title: "Just my notes and recipes", detail: "The Notebook and the Cookbook.",
    kinds: ["notebook", "cookbook"] },
]);

/** Which preset the switches match, or "custom". `on` maps kind → bool. */
export function presetOf(on, kinds) {
  for (const preset of SYNC_PRESETS) {
    if (kinds.filter(kind => kind !== "cookies").every(kind => !!on[kind] === preset.kinds.includes(kind))) return preset.id;
  }
  return "custom";
}
