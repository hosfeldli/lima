/* The reload button turns once when you reload (⌘R). A hard reload (⌘⇧R,
 * or ⇧-click) shows two arrows and turns twice as fast, so you can tell
 * the cache was skipped. The stop button returns once the turn ends if the
 * page is still loading. Under Reduce Motion the icon changes without
 * turning. */

const SPIN_MS = 560;

export const LimaReloadSpin = {
  install(win) {
    const commands = win.BrowserCommands;
    if (!commands || commands.limaSpin) return;
    commands.limaSpin = true;
    let timer = 0;
    const spin = kind => {
      const button = win.document.getElementById("stop-reload-button");
      if (!button) return;
      button.removeAttribute("lima-spin");
      // Restart the animation when you reload again mid-turn.
      void button.getBoundingClientRect();
      button.setAttribute("lima-spin", kind);
      win.clearTimeout(timer);
      timer = win.setTimeout(() => button.removeAttribute("lima-spin"), SPIN_MS);
    };
    const wrap = (name, kind) => {
      const original = commands[name];
      if (typeof original !== "function") return;
      commands[name] = function (...args) {
        try { spin(kind); } catch {}
        return original.apply(this, args);
      };
    };
    wrap("reload", "soft");
    wrap("reloadSkipCache", "hard");
  },
};
