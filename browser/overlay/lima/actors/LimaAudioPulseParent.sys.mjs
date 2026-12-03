/* Loudness readings from a tab's music (LimaAudioPulseChild) for the
 * sidebar's notes. `watchTabAudio` starts the readings in every frame of a
 * tab and returns a function that stops them. */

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

/** Calls `onLevels({ rms, interval })` with the tab's loudness until the
 * returned function is called. Asking again renews the readings (they stop by
 * themselves after a few seconds without), so a page that navigates or adds
 * a player is picked up. */
export function watchTabAudio(win, browser, onLevels) {
  watchers.set(browser, onLevels);
  send(browser, "LimaAudioPulse:Start");
  const renew = win.setInterval(() => send(browser, "LimaAudioPulse:Start"), 3000);
  return () => {
    win.clearInterval(renew);
    if (watchers.get(browser) === onLevels) watchers.delete(browser);
    send(browser, "LimaAudioPulse:Stop");
  };
}

export class LimaAudioPulseParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    if (name !== "LimaAudioPulse:Levels") return;
    const browser = this.browsingContext.top?.embedderElement;
    const watcher = browser && watchers.get(browser);
    if (watcher && Array.isArray(data?.rms)) watcher({ rms: data.rms.filter(Number.isFinite), interval: Number(data.interval) || 50 });
  }
}
