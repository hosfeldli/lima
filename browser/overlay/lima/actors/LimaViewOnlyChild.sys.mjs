/* A page in use on another Mac, in the page (LimaTabHandoff): view only.
 * You can read it and scroll it (wheel, trackpad, the arrow, page and space
 * keys) and use the browser's own shortcuts; clicks, typing, forms, pasting
 * and drops are kept out, and whatever had focus loses it. The page itself
 * is left exactly as it is and keeps running. Each frame follows the shared
 * `lima.viewOnly` list of browsers (and the browser's direct word), so a
 * frame that loads while the page is view only is too. Registered only
 * while some page is view only; Take Over unregisters it, which takes every
 * listener away. */

import { viewOnlyBlocks } from "resource://lima/ui/tab-elsewhere.sys.mjs";

const KEY = "lima.viewOnly";
const TYPES = ["click", "auxclick", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend",
  "submit", "beforeinput", "input", "paste", "cut", "drop", "dragstart", "dragover", "change", "keydown", "keypress", "keyup"];

function listed(browserId) {
  try {
    const ids = Services.cpmm.sharedData.get(KEY);
    return Array.isArray(ids) && ids.includes(browserId);
  } catch {
    return false;
  }
}

export class LimaViewOnlyChild extends JSWindowActorChild {
  #on = false;
  #targets = [];
  #listening = false;
  #told = 0;

  #onShared = event => {
    if (event.changedKeys?.includes(KEY)) this.#set(listed(this.browsingContext.browserId));
  };

  #block = event => {
    if (!viewOnlyBlocks(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // A click or key the page didn't get: the bar says why (at most twice a second).
    if (["mousedown", "keydown", "touchstart"].includes(event.type) && Date.now() - this.#told > 500) {
      this.#told = Date.now();
      try { this.sendAsyncMessage("blocked", { type: event.type }); } catch {}
    }
  };

  #unfocus = event => {
    const target = event.target;
    if (target && typeof target.blur === "function" && target !== this.contentWindow) {
      try { target.blur(); } catch {}
    }
  };

  actorCreated() {
    try {
      Services.cpmm.sharedData.addEventListener("change", this.#onShared);
      this.#listening = true;
    } catch {}
    this.#set(listed(this.browsingContext.browserId));
  }

  didDestroy() {
    this.#set(false);
    if (!this.#listening) return;
    this.#listening = false;
    try { Services.cpmm.sharedData.removeEventListener("change", this.#onShared); } catch {}
  }

  handleEvent() {
    this.#set(listed(this.browsingContext.browserId));
  }

  receiveMessage({ name, data }) {
    if (name === "set") this.#set(!!data?.on);
    if (name === "set" || name === "state") {
      const win = this.contentWindow;
      return { on: this.#on, focused: win?.document?.activeElement?.localName ?? null };
    }
    return null;
  }

  #set(on) {
    if (on === this.#on) return;
    const win = this.contentWindow;
    if (on && !win) return;
    this.#on = on;
    if (on) {
      // The frame's root, ahead of anything the page listens to; the window too,
      // for a frame without one.
      let root = null;
      try { root = this.docShell?.chromeEventHandler ?? null; } catch {}
      this.#targets = [root, win].filter(Boolean);
      for (const target of this.#targets) {
        for (const type of TYPES) target.addEventListener(type, this.#block, { capture: true });
        target.addEventListener("focusin", this.#unfocus, { capture: true });
      }
      try {
        const active = win.document?.activeElement;
        if (active && active !== win.document.body && active !== win.document.documentElement) active.blur();
      } catch {}
    } else {
      for (const target of this.#targets) {
        try {
          for (const type of TYPES) target.removeEventListener(type, this.#block, { capture: true });
          target.removeEventListener("focusin", this.#unfocus, { capture: true });
        } catch {}
      }
      this.#targets = [];
    }
  }
}
