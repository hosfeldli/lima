/* A reactive calculation graph: named cells that are either a value or a
 * formula over other cells. Changing one cell recalculates only the cells
 * that depend on it, in dependency order; cells that need each other get a
 * "Circular: A2 → B2 → A2" error naming the loop. Used by table formulas. */

export class CalcGraph {
  #nodes = new Map();
  #dependents = new Map();
  #dirty = new Set();

  /** Defines or updates `id`. `key` fingerprints its definition: the same
   * key again changes nothing. `compute(get)` returns the cell's value
   * (`get(id)` gives another cell's value, or null); without it the cell
   * holds `value`. Returns whether anything changed. */
  define(id, { key, deps = [], compute = null, value = null }) {
    const old = this.#nodes.get(id);
    if (old && old.key === key) return false;
    if (old) for (const dep of old.deps) this.#dependents.get(dep)?.delete(id);
    const unique = [...new Set(deps)];
    for (const dep of unique) {
      if (!this.#dependents.has(dep)) this.#dependents.set(dep, new Set());
      this.#dependents.get(dep).add(id);
    }
    this.#nodes.set(id, { key, deps: unique, compute, value: compute ? null : value, error: null });
    this.#dirty.add(id);
    return true;
  }

  /** Removes `id`; whatever used it recalculates. */
  remove(id) {
    const old = this.#nodes.get(id);
    if (!old) return;
    for (const dep of old.deps) this.#dependents.get(dep)?.delete(id);
    this.#nodes.delete(id);
    for (const user of this.#dependents.get(id) ?? []) this.#dirty.add(user);
  }

  ids() { return [...this.#nodes.keys()]; }
  value(id) { return this.#nodes.get(id)?.value ?? null; }
  error(id) { return this.#nodes.get(id)?.error ?? null; }

  /** Recalculates what changed since the last call and everything that
   * depends on it. Returns the ids it computed, in order. */
  recalc() {
    // Everything downstream of a change.
    const affected = new Set();
    const stack = [...this.#dirty];
    this.#dirty.clear();
    while (stack.length) {
      const id = stack.pop();
      if (affected.has(id)) continue;
      affected.add(id);
      for (const user of this.#dependents.get(id) ?? []) stack.push(user);
    }
    // Dependency order, finding loops on the way.
    const order = [];
    const state = new Map();
    const loops = new Map();
    const path = [];
    const visit = id => {
      if (state.get(id) === 2) return;
      if (state.get(id) === 1) {
        const loop = [...path.slice(path.indexOf(id)), id];
        const text = `Circular: ${loop.join(" → ")}`;
        for (const member of loop) if (!loops.has(member)) loops.set(member, text);
        return;
      }
      state.set(id, 1);
      path.push(id);
      for (const dep of this.#nodes.get(id)?.deps ?? []) if (affected.has(dep)) visit(dep);
      path.pop();
      state.set(id, 2);
      order.push(id);
    };
    for (const id of affected) visit(id);

    const computed = [];
    for (const id of order) {
      const node = this.#nodes.get(id);
      if (!node) continue;
      if (!node.compute) { node.error = null; computed.push(id); continue; }
      computed.push(id);
      if (loops.has(id)) { node.value = null; node.error = loops.get(id); continue; }
      const looped = node.deps.find(dep => this.#nodes.get(dep)?.error?.startsWith("Circular"));
      if (looped) { node.value = null; node.error = `Circular: needs ${looped}, which is in a loop`; continue; }
      try {
        node.value = node.compute(dep => this.#nodes.get(dep)?.value ?? null);
        node.error = null;
      } catch (error) {
        node.value = null;
        node.error = error.message;
      }
    }
    return computed;
  }
}
