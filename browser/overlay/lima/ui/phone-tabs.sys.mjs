/* Your iPhone's tabs in an "iPhone" container on this Mac (LimaPhoneTabs,
 * LimaSync, LimaTabHandoff). Pure, for the node tests.
 *
 * Lima for iPhone is a linked container, as one of your Macs' is, and no
 * new kind of sync: its open pages travel as a containerTabs tree on the
 * phone's own channel (sync-kinds phoneChannel), and which one is in front
 * as its "tabs" state, so a page open here follows the phone live and the
 * first click takes it over (tab-elsewhere.sys.mjs).
 *
 *  - A Mac makes the phone's container the first time it hears from the
 *    phone (its tabs state says `phone: true`, or its tree arrives): named
 *    as the phone calls itself ("iPhone"), with the phone's icon, in the
 *    main window. Nothing else in the sidebar moves.
 *  - You can rename it or move it like any container. Delete it and this
 *    Mac stops showing that phone's tabs (`off`); the phone keeps its own.
 *  - The phone turning "Show iPhone tabs on your Mac" off (or turning sync
 *    off) sends an empty tree, a tombstone: each Mac's container for it goes
 *    (`stopped`), and comes back if the phone turns it on again.
 *
 * The pref `lima.sync.phones` keeps each phone's state on this Mac, by its
 * relay handle: { id } its container, { off: true } you deleted it, or
 * { stopped: true } the phone stopped. It never syncs. */
import { pathKey, phoneChannel } from "./sync-kinds.sys.mjs";

export const PHONES_PREF = "lima.sync.phones";
export const PHONE_ICON = "phone";
const HANDLE = /^[0-9a-f]{20}$/;

/** The phones in sync.tabs.others' answer: [{ handle, name, channel }]. */
export function phonesHeard(macs) {
  const out = [];
  for (const mac of macs ?? []) {
    if (mac?.phone !== true || !HANDLE.test(String(mac.device ?? ""))) continue;
    const name = String(mac.name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40) || "iPhone";
    out.push({ handle: mac.device, name, channel: phoneChannel(mac.device) });
  }
  return out;
}

/** The pref's map, held to what it may say. */
export function parsePhones(text) {
  let value = {};
  try { value = JSON.parse(text || "{}") ?? {}; } catch { return {}; }
  const out = {};
  for (const [handle, entry] of Object.entries(value)) {
    if (!HANDLE.test(handle) || !entry || typeof entry !== "object") continue;
    if (entry.off === true) out[handle] = Number.isInteger(entry.was) && entry.was > 0 ? { off: true, was: entry.was } : { off: true };
    else if (entry.stopped === true) out[handle] = { stopped: true };
    else if (Number.isInteger(entry.id) && entry.id > 0) out[handle] = { id: entry.id };
  }
  return out;
}

/** Whether this Mac should make a container for `handle` now: it has none
 * for it, and you didn't delete it. `containers` are this Mac's ({ id,
 * choice }). A phone that stopped and is heard again comes back. */
export function shouldMake(handle, phones, containers) {
  if (!HANDLE.test(String(handle ?? ""))) return false;
  if (phones?.[handle]?.off) return false;
  return !(containers ?? []).some(container => container.choice?.mode === "phone" && container.choice.phone === handle);
}

/** The phone's containers you deleted here: an entry whose container is
 * gone from `containerIds` (lima.containers' ids) becomes `off`; one that
 * Undo brought back is on again. */
export function afterContainersChanged(phones, containerIds) {
  const ids = new Set(containerIds ?? []);
  const next = {};
  for (const [handle, entry] of Object.entries(phones ?? {})) {
    if (entry.id && !ids.has(entry.id)) next[handle] = { off: true, was: entry.id };
    else if (entry.off && entry.was && ids.has(entry.was)) next[handle] = { id: entry.was };
    else next[handle] = entry;
  }
  return next;
}

/** In an iPhone's container, a page the phone moved on from in the same
 * place (a tab it navigated) and that's open here (`loaded` keys): the tab
 * here goes to the new page instead of closing and another opening.
 * Returns [{ from, to }] (local item, synced item). */
export function retargets(local, plan, loaded) {
  const out = [];
  const adds = new Map((plan?.add ?? []).map(item => [item.key, item]));
  const removed = new Set(plan?.remove ?? []);
  const siblings = new Map();
  for (const item of local ?? []) {
    const parent = pathKey(item.folder ? item.path.slice(0, -1) : item.path ?? []);
    if (!siblings.has(parent)) siblings.set(parent, []);
    siblings.get(parent).push(item.key);
  }
  const used = new Set();
  for (const item of local ?? []) {
    if (item.folder || !removed.has(item.key) || !loaded?.has(item.key)) continue;
    const parent = pathKey(item.path ?? []);
    const index = siblings.get(parent).indexOf(item.key);
    const key = (plan.order?.get?.(parent) ?? [])[index];
    const to = key && adds.get(key);
    if (!to || used.has(key) || pathKey(to.path ?? []) !== parent) continue;
    used.add(key);
    out.push({ from: item, to });
  }
  return out;
}

/** Plain words for the notice when a phone stops showing its tabs here. */
export function stoppedWords(name) {
  const phone = String(name || "Your iPhone");
  return { title: `${phone} stopped showing its tabs here`, detail: "Its container is gone from this Mac. Turn on “Show iPhone tabs on your Mac” on the phone to bring it back." };
}
