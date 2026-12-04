/* Beats from a tab's music (LimaAudioPulseChild) for the sidebar's notes.
 * `watchTabAudio` starts listening in every frame of a tab and returns a
 * function that stops it. */

const watchers = new Map();

function actors(browser) {
  const top = browser?.browsingContext;
  if (!top) return [];
  return top.getAllBrowsingContextsInSubtree().flatMap(context => {
    try { return [context.currentWindowGlobal?.getActor("LimaAudioPulse")].filter(Boolean); } catch { return []; }
  });
}

function send(browser, name) {
  for (const actor of actors(browser)) {
    try { actor.sendAsyncMessage(name); } catch {}
  }
}

/** Calls `onAudio.beat({ strength, level, pulse })` the moment the tab's
 * music beats, and `onAudio.status({ readable, pulse, intensity })` a few
 * times a second, until the returned function is called. `readable` is null
 * while nothing plays, false when the sound can't be read. Asking again renews the readings (they stop by
 * themselves after a few seconds without), so a page that navigates or adds
 * a player is picked up. */
export function watchTabAudio(win, browser, onAudio) {
  watchers.set(browser, onAudio);
  send(browser, "LimaAudioPulse:Start");
  const renew = win.setInterval(() => send(browser, "LimaAudioPulse:Start"), 3000);
  return () => {
    win.clearInterval(renew);
    if (watchers.get(browser) === onAudio) watchers.delete(browser);
    send(browser, "LimaAudioPulse:Stop");
  };
}

export class LimaAudioPulseParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top?.embedderElement;
    const watcher = browser && watchers.get(browser);
    if (!watcher || !data?.pulse) return;
    if (name === "LimaAudioPulse:Beat") watcher.beat?.(data);
    else if (name === "LimaAudioPulse:Status") watcher.status?.(data, this.browsingContext);
  }
}
