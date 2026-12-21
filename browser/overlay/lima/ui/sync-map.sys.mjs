/* The Sync Map: which Space or container on one Mac syncs with which on
 * another (LimaSync.sys.mjs applies it; LimaSyncMap.sys.mjs draws it).
 * Pure, for the node tests.
 *
 * Every Mac publishes one "macs" record: its name, its Spaces (the first is
 * the main Space) and its containers. Links you draw are "links" records,
 * shared by all your Macs, so every Mac draws the same map:
 *   { a, b, on: true, cookies }  a link you drew;
 *   { a, b, on: false }          a same-name link you cut.
 * a and b are node ids: mac id, "space" or "container", and the name.
 *
 * Spaces with the same name on two Macs are linked unless you cut it, as
 * Lima always synced them. Containers are linked only when you draw it,
 * since a container stays on its Mac until you choose. A container links
 * to a container, or to a Mac's main Space; a Space to a Space.
 *
 * What travels where: everything linked together, across all your Macs,
 * shares one key. Spaces linked only by their name keep the name as the key
 * (what 6.4 sent); a group whose names differ, or a name two groups share,
 * takes its first node's id. Containers share a channel (c:name, or main
 * when a main Space is in the group). */

const SEP = "\u0001";
const LINK_SEP = "\u0003";
export const GROUP_PREFIX = "\u0002";

export const NODE_TYPES = Object.freeze(["space", "container"]);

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

/** This Mac's record for the map. Spaces in sidebar order; containers by name. */
export function macRecord(id, { name = "Mac", spaces = [], containers = [] } = {}) {
  const seen = new Set();
  const unique = list => (list ?? []).filter(item => {
    const key = fold(item?.name);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const space = unique(spaces).map(item => ({ name: clean(item.name), ...(item.icon ? { icon: String(item.icon).slice(0, 40) } : {}) }));
  seen.clear();
  const container = unique(containers).map(item => ({ name: clean(item.name), ...(item.color ? { color: String(item.color).slice(0, 20) } : {}) }));
  return { i: String(id), v: { name: clean(name) || "Mac", spaces: space, containers: container } };
}

/** A link record: drawn (on) or a same-name link you cut (off). */
export function linkRecord(a, b, { on = true, cookies = false } = {}) {
  return { i: linkID(a, b), v: { a: String(a), b: String(b), on: !!on, ...(on && cookies ? { cookies: true } : {}) } };
}

/** The map from the records: { me, macs: [{ id, name, me, spaces, containers }], nodes, edges }.
 * `macs` and `links` are records ({ i, v }); tombstones (no v) are skipped.
 * Edges: { id, a, b, by: "name" | "drawn", cookies }. This Mac comes first,
 * then the others by name. */
export function buildMap(macs, links, me, mine = null) {
  const byMac = new Map();
  for (const record of macs ?? []) if (record?.v && record.i) byMac.set(record.i, record.v);
  if (mine) byMac.set(me, mine);
  const list = [...byMac].map(([id, value]) => {
    const spaces = (value.spaces ?? []).map((space, index) => ({ id: nodeID(id, "space", space.name), mac: id, type: "space",
      name: clean(space.name), icon: space.icon ?? "", main: index === 0 }));
    const containers = (value.containers ?? []).map(container => ({ id: nodeID(id, "container", container.name), mac: id, type: "container",
      name: clean(container.name), color: container.color ?? "" }));
    return { id, name: clean(value.name) || "Mac", me: id === me, spaces, containers };
  }).sort((x, y) => (y.me - x.me) || x.name.localeCompare(y.name) || x.id.localeCompare(y.id));
  const nodes = new Map();
  for (const mac of list) for (const node of [...mac.spaces, ...mac.containers]) nodes.set(node.id, node);

  const drawn = new Map(), cut = new Set();
  for (const record of links ?? []) {
    const value = record?.v;
    if (!value?.a || !value?.b) continue;
    const id = linkID(value.a, value.b);
    if (value.on === false) cut.add(id);
    else drawn.set(id, value);
  }
  const edges = [];
  // Spaces with the same name on two Macs, unless you cut it.
  const spaces = [...nodes.values()].filter(node => node.type === "space");
  for (let i = 0; i < spaces.length; i++) {
    for (let j = i + 1; j < spaces.length; j++) {
      const a = spaces[i], b = spaces[j];
      if (a.mac === b.mac || fold(a.name) !== fold(b.name)) continue;
      const id = linkID(a.id, b.id);
      if (!cut.has(id) && !drawn.has(id)) edges.push({ id, a: a.id, b: b.id, by: "name", cookies: false });
    }
  }
  for (const [id, value] of drawn) {
    const a = nodes.get(value.a), b = nodes.get(value.b);
    if (!a || !b || connectProblem(a, b)) continue;
    const both = a.type === "container" && b.type === "container";
    edges.push({ id, a: a.id, b: b.id, by: "drawn", cookies: both && !!value.cookies });
  }
  return { me, macs: list, nodes, edges, cut };
}

/** Why two nodes can't be linked, in plain words, or null. */
export function connectProblem(a, b) {
  if (!a || !b) return "That isn't on the map any more.";
  if (a.mac === b.mac) return "Connect it to something on another Mac.";
  if (a.type === "space" && b.type === "space") return null;
  if (a.type === "container" && b.type === "container") return null;
  const space = a.type === "space" ? a : b;
  return space.main ? null : "A container connects to another container, or to a Mac's main Space.";
}

/** What linking `from` with every other node would do: [{ node, problem, linked }]. */
export function targetsFor(map, fromId) {
  const from = map.nodes.get(fromId);
  if (!from) return [];
  const linked = new Set(map.edges.filter(edge => edge.a === fromId || edge.b === fromId).map(edge => edge.a === fromId ? edge.b : edge.a));
  return [...map.nodes.values()].filter(node => node.mac !== from.mac)
    .map(node => ({ node, problem: connectProblem(from, node), linked: linked.has(node.id) }));
}

/** The records that make `a` and `b` linked: a same-name pair you cut
 * comes back; anything else is drawn. Returns { put, remove } (link ids). */
export function planConnect(map, a, b, { cookies = false } = {}) {
  const problem = connectProblem(map.nodes.get(a), map.nodes.get(b));
  if (problem) throw new Error(problem);
  const id = linkID(a, b);
  const sameName = map.nodes.get(a).type === "space" && map.nodes.get(b).type === "space"
    && fold(map.nodes.get(a).name) === fold(map.nodes.get(b).name);
  if (sameName && map.cut.has(id)) return { put: [], remove: [id] };
  if (map.edges.some(edge => edge.id === id)) return { put: [], remove: [] };
  return { put: [linkRecord(a, b, { cookies })], remove: [] };
}

/** The records that unlink an edge: a drawn one goes; a same-name one is cut. */
export function planDisconnect(map, edgeId) {
  const edge = map.edges.find(item => item.id === edgeId);
  if (!edge) return { put: [], remove: [] };
  if (edge.by === "name") return { put: [linkRecord(edge.a, edge.b, { on: false })], remove: [] };
  return { put: [], remove: [edge.id] };
}

/** Groups of linked nodes: [[nodeId, …], …], each sorted, for the nodes
 * `include` accepts and the edges between them. */
function groups(map, include) {
  const parent = new Map();
  const find = id => { while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); } return id; };
  for (const node of map.nodes.values()) if (include(node)) parent.set(node.id, node.id);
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

/** Each of this Mac's Spaces' sync keys: { [space name]: key | null }.
 * null: a Space whose every same-name link you cut stays on this Mac. */
export function spaceKeys(map) {
  const out = {};
  const all = groups(map, node => node.type === "space");
  const uniform = new Map();
  for (const ids of all) {
    if (ids.length < 2) continue;
    const names = new Set(ids.map(id => fold(map.nodes.get(id).name)));
    if (names.size === 1) { const [name] = names; uniform.set(name, (uniform.get(name) ?? 0) + 1); }
  }
  for (const ids of all) {
    const own = ids.map(id => map.nodes.get(id)).filter(node => node.mac === map.me);
    if (!own.length) continue;
    const names = new Set(ids.map(id => fold(map.nodes.get(id).name)));
    for (const node of own) {
      if (ids.length === 1) {
        // On its own: still sent under its name for a Mac not on the map
        // yet, unless another Mac has this name and you cut the link.
        const elsewhere = [...map.nodes.values()].some(other => other.type === "space" && other.mac !== map.me && fold(other.name) === fold(node.name));
        out[node.name] = elsewhere ? null : node.name;
      } else if (names.size === 1 && uniform.get(fold(node.name)) === 1) {
        out[node.name] = node.name;
      } else {
        out[node.name] = GROUP_PREFIX + ids[0];
      }
    }
  }
  return out;
}

/** Until another Mac sends under a group's key, what it sent under its
 * Space's own name belongs to the Space here it's linked with:
 * { "mac␁name": key }, for linked Spaces on other Macs whose name isn't the key. */
export function spaceAliases(map, keys = spaceKeys(map)) {
  const out = {};
  const all = groups(map, node => node.type === "space");
  for (const ids of all) {
    const own = ids.map(id => map.nodes.get(id)).find(node => node.mac === map.me);
    const key = own && keys[own.name];
    if (!key) continue;
    for (const id of ids) {
      const node = map.nodes.get(id);
      if (node.mac !== map.me && node.name !== key) out[`${node.mac}${SEP}${node.name}`] = key;
    }
  }
  return out;
}

/** A pulled record of `kind` with its Space named by this Mac's key, when
 * it came from a linked Space under its own name (aliases above). */
export function aliasChange(kind, change, aliases) {
  const alias = space => aliases[`${change.d}${SEP}${space}`];
  if (kind === "pinned") {
    const key = alias(change.i);
    return key ? { ...change, i: key } : change;
  }
  if (kind === "folders" || kind === "folderRules") {
    const [space, ...path] = String(change.i).split(SEP);
    const key = alias(space);
    if (!key) return change;
    const v = kind === "folders" && change.v ? { ...change.v, space: key } : change.v;
    return { ...change, i: [key, ...path].join(SEP), v };
  }
  return change;
}

/** Each of this Mac's containers' choices, by name: { mode: "map",
 * channel, cookies } for a linked one; a container left out stays here.
 * And whether this Mac's main Space shares the "main" channel. */
export function containerPlan(map) {
  const choices = {};
  let mainLinked = false;
  const linkedTypes = edge => {
    const a = map.nodes.get(edge.a), b = map.nodes.get(edge.b);
    return a && b && (a.type === "container" || b.type === "container");
  };
  const containerEdges = map.edges.filter(linkedTypes);
  const sub = { ...map, edges: containerEdges };
  const inGroup = node => node.type === "container" || (node.main && containerEdges.some(edge => edge.a === node.id || edge.b === node.id));
  const used = new Map();
  const all = groups(sub, inGroup).filter(ids => ids.length > 1);
  for (const ids of all) {
    const names = new Set(ids.map(id => map.nodes.get(id)).filter(node => node.type === "container").map(node => fold(node.name)));
    if (names.size === 1) { const [name] = names; used.set(name, (used.get(name) ?? 0) + 1); }
  }
  for (const ids of all) {
    const members = ids.map(id => map.nodes.get(id));
    const main = members.some(node => node.type === "space");
    const names = new Set(members.filter(node => node.type === "container").map(node => fold(node.name)));
    const [only] = names;
    const channel = main ? "main" : names.size === 1 && used.get(only) === 1 ? `c:${only}` : `c:${GROUP_PREFIX}${ids[0]}`;
    for (const node of members) {
      if (node.mac !== map.me) continue;
      if (node.type === "space") { mainLinked = true; continue; }
      const cookies = !main && containerEdges.some(edge => edge.cookies && (edge.a === node.id || edge.b === node.id));
      choices[node.name] = { mode: "map", channel, cookies };
    }
  }
  return { choices, mainLinked };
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
    kinds: ["notebook", "folders", "essentials", "pinned", "folderRules", "settings", "learning", "containers", "cookbook", "containerTabs"] },
  { id: "sidebar", title: "Just the sidebar", detail: "Shelf, pinned tabs, folders and their rules, and the containers you link.",
    kinds: ["folders", "essentials", "pinned", "folderRules", "containers", "containerTabs"] },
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
