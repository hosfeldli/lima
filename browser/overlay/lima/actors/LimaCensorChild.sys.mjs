/* Censor Mode in a page (web pages and Lima's own): the page blurs until you
 * turn it off. Nothing in the page changes: its text, form values, editors
 * and media stay exactly as they are (a call keeps going). A stylesheet does
 * the work (censor-content.css): blur, no selection, no sideways scrolling or
 * swipes. The browser's shield keeps clicks, keys and focus out.
 *
 * Turning it off removes the sheet, and that alone isn't enough: Gecko
 * doesn't restyle an element when an additional sheet that matched it is
 * removed from a page that hasn't been shown yet (a tab opened in the
 * background, Lima's Notebook, Settings or Today among them), so the page's
 * root kept `filter: blur(18px)` until it was rebuilt, and unlocking left
 * Lima's own pages blurred (round 8, A1). Adding a sheet does restyle what it
 * matches, so after the removal an empty `:root {}` sheet is added, the
 * style flushed, and that sheet removed again (an empty rule changes
 * nothing, restyled or not).
 *
 * Each page also follows the shared `lima.censor` value itself, as it
 * changes and whenever it's shown again (back/forward cache), so a page the
 * browser's message doesn't reach (outside a tab strip, or cached) never
 * stays blurred or unblurred. */

const SHEET = "resource://lima/censor-content.css";
const RESTYLE = "data:text/css,:root{}";
const KEY = "lima.censor";

function censorOn() {
  try { return Services.cpmm.sharedData.get(KEY) === true; } catch { return false; }
}

export class LimaCensorChild extends JSWindowActorChild {
  #on = false;
  #listening = false;

  #onShared = event => {
    if (event.changedKeys?.includes(KEY)) this.#sync();
  };

  actorCreated() {
    try {
      Services.cpmm.sharedData.addEventListener("change", this.#onShared);
      this.#listening = true;
    } catch {}
  }

  didDestroy() {
    if (!this.#listening) return;
    this.#listening = false;
    try { Services.cpmm.sharedData.removeEventListener("change", this.#onShared); } catch {}
  }

  handleEvent() {
    this.#sync();
  }

  receiveMessage({ name, data }) {
    // What the page really shows (its root's computed filter), for checks
    // and Diagnostics; changes nothing.
    if (name === "state") return this.#state();
    if (name !== "set") return null;
    if (data?.on) this.#enable();
    else this.#disable();
    return { on: this.#on, ...this.#state() };
  }

  #sync() {
    if (censorOn()) this.#enable();
    else this.#disable();
  }

  #state() {
    const win = this.contentWindow;
    let filter = null;
    try { filter = win.getComputedStyle(win.document.documentElement).filter; } catch {}
    return { url: win?.location?.href ?? null, sheet: this.#on, filter, blurred: /blur/.test(filter ?? "") };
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
    if (!win) return;
    const utils = win.windowUtils;
    try { utils.removeSheetUsingURIString(SHEET, utils.AGENT_SHEET); } catch (error) { Cu.reportError(error); }
    // Make Gecko restyle the root (see above).
    try {
      utils.loadSheetUsingURIString(RESTYLE, utils.AGENT_SHEET);
      const root = win.document.documentElement;
      if (root) win.getComputedStyle(root).filter;
      utils.removeSheetUsingURIString(RESTYLE, utils.AGENT_SHEET);
    } catch (error) {
      Cu.reportError(error);
    }
  }
}
