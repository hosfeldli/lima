/* Censor Mode in a page (web pages and Lima's own): the page blurs until you
 * turn it off. Nothing in the page changes: its text, form values, editors
 * and media stay exactly as they are (a call keeps going). A stylesheet does
 * the work (censor-content.css): blur, no selection, no sideways scrolling or
 * swipes. The browser's shield keeps clicks, keys and focus out. */

const SHEET = "resource://lima/censor-content.css";

function censorOn() {
  try { return Services.cpmm.sharedData.get("lima.censor") === true; } catch { return false; }
}

export class LimaCensorChild extends JSWindowActorChild {
  #on = false;

  handleEvent() {
    if (censorOn()) this.#enable();
  }

  receiveMessage({ name, data }) {
    if (name !== "set") return null;
    if (data?.on) this.#enable();
    else this.#disable();
    return { on: this.#on, blurred: this.#on };
  }

  #enable() {
    const win = this.contentWindow;
    if (this.#on || !win) return;
    try {
      win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AGENT_SHEET);
      this.#on = true;
    } catch (error) {
      Cu.reportError(error);
    }
  }

  #disable() {
    if (!this.#on) return;
    this.#on = false;
    const win = this.contentWindow;
    try { win?.windowUtils.removeSheetUsingURIString(SHEET, win.windowUtils.AGENT_SHEET); } catch {}
  }
}
