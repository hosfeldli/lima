// The phone's tabs as a linked container on your Macs (Sync/PhoneTabs.swift):
// Lima's own sync-kinds (the container's tree, and the plan that makes the
// phone's tabs match it) and tab-elsewhere (who holds a page, Take Over, the
// view-only words), unchanged. Maps and Sets don't cross into Swift, so they
// travel as arrays here.
import { pathKey, phoneChannel, planTree, treeItems } from "./shared/sync-kinds.sys.mjs";
import { retargets } from "./shared/phone-tabs.sys.mjs";
import { answerTakeOver, inUseElsewhere, newerView, presenceKey, presenceTabs, viewOnlyWords, viewWatchers } from "./shared/tab-elsewhere.sys.mjs";

export const channel = handle => phoneChannel(handle);
export const key = url => presenceKey(url);

/** A linked container's tree from rows, and each row's key (null for a row
 * the tree leaves out), matched as LimaSync's `indexed` matches them. */
export function tree(rows) {
  const items = treeItems(rows);
  const keys = [];
  let at = 0;
  for (const row of rows ?? []) {
    const item = items[at];
    const same = item && (row.folder ? item.folder && pathKey(item.path) === pathKey(row.path)
      : !item.folder && String(row.url) === item.url && pathKey(item.path) === pathKey(row.path ?? []));
    keys.push(same ? item.key : null);
    if (same) at++;
  }
  return { items, keys };
}

/** What makes the phone's tabs match a synced tree, with `order` as [[parent, keys]].
 * `retarget`: pages a Mac went on from in the same place ([{ from, to }]), which
 * go there too instead of closing and another opening. */
export function plan(local, synced) {
  const made = planTree(local, synced);
  const retarget = retargets(local, made, new Set((local ?? []).filter(item => !item.folder).map(item => item.key)));
  const from = new Set(retarget.map(pair => pair.from.key)), to = new Set(retarget.map(pair => pair.to.key));
  return { ...made, remove: made.remove.filter(key => !from.has(key)), add: made.add.filter(item => !to.has(item.key)),
    retarget: retarget.map(pair => ({ from: pair.from.key, to: pair.to })), order: [...made.order] };
}

/** The phone's tabs as it tells your Macs (`handedOff`: [[key, { at, device, name }]]). */
export const presence = (tabs, handedOff = []) => presenceTabs(tabs, { handedOff: new Map(handedOff) });

/** Which of the phone's pages a Mac holds: [[key, { device, name, since, took, taken }]]. */
export function marks(local, macs, { now = Date.now(), handedOff = [], device = "" } = {}) {
  return [...inUseElsewhere(local, macs, { now, handedOff: new Map(handedOff), device })];
}

export const watchers = (macs, page, now = Date.now()) => viewWatchers(macs, page, { now });
export const answer = (request, tab) => answerTakeOver(request, tab);
export const newer = (state, applied) => newerView(state, applied);
export const words = (phase, name, reason = "") => viewOnlyWords(phase, name, reason);
