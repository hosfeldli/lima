/* The Agent Collaboration Map's layout: a task's agents as a directed graph,
 * parent → child, laid out in columns so agents that run at the same time
 * share a column and an agent that waits on another sits to its right.
 * Pure (no DOM), so `browser/tests` runs it in Node. */

export const MAP_STATES = {
  working: ["running", "verifying", "accepted", "planned"],
  waiting: ["queued", "waiting", "paused"],
  attention: ["blocked"],
  done: ["completed", "completed_with_warnings"],
  failed: ["failed", "canceled"],
};

/** working | waiting | attention | done | failed */
export function stateGroup(task) {
  if (task.attention && !task.attention.dismissed && task.attention.needsUser) return "attention";
  for (const [group, states] of Object.entries(MAP_STATES)) if (states.includes(task.state)) return group;
  return "waiting";
}

/** Columns: the coordinator first, then each helper one column after the
 * latest helper it depends on. Edges: delegation (coordinator → helper)
 * when it doesn't wait on anyone, dependency (helper → helper) otherwise. */
export function layoutTask(record, { filter = "all", collapseOver = 8 } = {}) {
  const { task, children } = record;
  const byId = new Map(children.map(child => [child.id, child]));
  const column = new Map();
  const depth = (child, seen = new Set()) => {
    if (column.has(child.id)) return column.get(child.id);
    if (seen.has(child.id)) return 1;
    seen.add(child.id);
    const parents = [...(child.dependsOn ?? []), child.parentID];
    const deps = parents.map(id => byId.get(id)).filter(Boolean);
    const value = deps.length ? Math.max(...deps.map(dep => depth(dep, seen))) + 1 : 1;
    column.set(child.id, value);
    return value;
  };
  for (const child of children) depth(child);
  let shown = children.filter(child => filter === "all" || stateGroup(child) === filter);
  // Many agents of one role in one column fold into a group you can open.
  const groups = [];
  if (shown.length > collapseOver) {
    const buckets = new Map();
    for (const child of shown) {
      const key = `${column.get(child.id)}:${child.role}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(child);
    }
    const folded = new Set();
    for (const [key, members] of buckets) {
      if (members.length < 3) continue;
      groups.push({ id: `group:${key}`, role: members[0].role, column: column.get(members[0].id), members: members.map(member => member.id) });
      for (const member of members) folded.add(member.id);
    }
    shown = shown.filter(child => !folded.has(child.id));
  }
  const nodes = [{ id: task.id, column: 0, task, coordinator: true }, ...shown.map(child => ({ id: child.id, column: column.get(child.id), task: child })),
    ...groups.map(group => ({ id: group.id, column: group.column, group }))];
  const rows = new Map();
  for (const node of nodes) {
    node.row = rows.get(node.column) ?? 0;
    rows.set(node.column, node.row + 1);
  }
  const present = new Set(nodes.map(node => node.id));
  const groupOf = new Map(groups.flatMap(group => group.members.map(member => [member, group.id])));
  const visible = id => present.has(id) ? id : groupOf.get(id) ?? null;
  const edges = [];
  const seenEdge = new Set();
  const add = (from, to, kind) => {
    const a = visible(from), b = visible(to);
    if (!a || !b || a === b || seenEdge.has(`${a}>${b}`)) return;
    seenEdge.add(`${a}>${b}`);
    edges.push({ from: a, to: b, kind });
  };
  for (const child of children) {
    const deps = (child.dependsOn ?? []).filter(id => byId.has(id));
    if (deps.length) for (const dep of deps) add(dep, child.id, "dependency");
    else add(byId.has(child.parentID) ? child.parentID : task.id, child.id, "delegation");
  }
  return { nodes, edges, columns: Math.max(1, ...nodes.map(node => node.column + 1)), rows: Math.max(1, ...rows.values()) };
}

/** "4m", "1h 12m" from start to end (or now). */
export function elapsed(task, now = Date.now()) {
  if (task.startedAt == null) return "";
  const minutes = Math.max(0, Math.round(((task.finishedAt ?? now) - task.startedAt) / 60000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
