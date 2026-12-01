/* Which existing workspaces clearly belong in Workspaces, and which are up to
 * you. Pure, so `browser/tests` runs it in Node.
 *
 * A unit is what would move: a workspace, or a folder of nothing but
 * workspaces. { parentLabel, ownFolders, spaceName, mainSpace } says which of
 * your folders it's in, how many of your own (empty) folders are inside it,
 * and whether it's in Browse's main Space. */

/** Why a unit stays put unless you choose it, or null if it's clear. */
export function whyAsk({ parentLabel = null, ownFolders = 0, spaceName = null, mainSpace = true }) {
  if (!mainSpace) return `It’s in ${spaceName ? `your Space “${spaceName}”` : "a Space of yours"}, and would leave that Space.`;
  if (parentLabel !== null) return `It’s in “${parentLabel}” with your own tabs, and would leave that folder. The tabs stay.`;
  if (ownFolders > 0) return `It also holds ${ownFolders === 1 ? "a folder" : `${ownFolders} folders`} of yours, which would move with it.`;
  return null;
}

/** What to move unless you choose otherwise: only the clear ones. */
export const clearIds = plan => plan.filter(item => !item.reason).map(item => item.id);
