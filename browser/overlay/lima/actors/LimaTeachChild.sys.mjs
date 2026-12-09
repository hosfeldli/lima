/* Teach Lima, in a page: while you're teaching (the "lima.teach" shared
 * flag), your clicks and typing are described (what was clicked: its words,
 * label, id and place in the page) and sent to LimaAutomations, which turns
 * them into a "Do on a Page" step. Password fields, card numbers and
 * one-time codes are never read. When an automation runs that step, the
 * browser asks for one action at a time (teach:do): the element is found
 * again (waiting for it to appear), clicked or typed into, and the answer
 * says what happened.
 *
 * Nothing is sent unless you're teaching, and nothing in the page changes
 * unless an automation you made runs. */

const TEACHING = "lima.teach";
const FIND_MS = 8000;
// Fields Lima never records.
const SECRET_TYPES = new Set(["password", "hidden", "file"]);
const SECRET_AUTOCOMPLETE = /(^|\s)(cc-|one-time-code|current-password|new-password)/;

const teaching = () => { try { return Services.cpmm.sharedData.get(TEACHING) === true; } catch { return false; } };
const clean = (text, limit = 80) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, limit);

/** The element that was meant: the link, button or field around the click. */
function actionable(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  return element?.closest?.("a[href], button, input, textarea, select, summary, label, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=option], [onclick]")
    ?? element;
}

function secret(element) {
  if (!element) return false;
  const type = String(element.type ?? "").toLowerCase();
  return element.localName === "input" && SECRET_TYPES.has(type) || SECRET_AUTOCOMPLETE.test(String(element.getAttribute?.("autocomplete") ?? ""));
}

/** A path from the body that finds the element again: tag:nth-of-type, at
 * most six levels, starting at the nearest ancestor with a steady id. */
function selectorFor(element) {
  const parts = [];
  for (let node = element; node && node.nodeType === 1 && node.localName !== "body" && parts.length < 6; node = node.parentElement) {
    if (node.id && steadyId(node.id)) { parts.unshift(`#${CSS.escape(node.id)}`); break; }
    const siblings = [...(node.parentElement?.children ?? [])].filter(child => child.localName === node.localName);
    parts.unshift(siblings.length > 1 ? `${node.localName}:nth-of-type(${siblings.indexOf(node) + 1})` : node.localName);
  }
  return parts.join(" > ");
}

/** Ids a page makes up each load ("ember123", "react-aria-5") don't find it again. */
const steadyId = id => id.length <= 60 && !/\d{3,}|[:]|^(ember|react|radix|headlessui|mui|rc-|_)/i.test(id);

function describe(element) {
  const label = element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.getAttribute("title")
    || element.getAttribute("name") || (element.labels?.[0] ? element.labels[0].textContent : "") || "";
  const field = ["input", "textarea", "select"].includes(element.localName);
  return {
    tag: element.localName,
    text: field ? "" : clean(element.innerText || element.value || element.getAttribute("alt"), 80),
    label: clean(label, 60),
    id: element.id && steadyId(element.id) ? element.id : "",
    type: element.localName === "input" ? String(element.type ?? "").toLowerCase() : "",
    selector: selectorFor(element),
  };
}

const visible = element => !!element?.isConnected && element.getClientRects().length > 0
  && element.ownerDocument?.defaultView?.getComputedStyle(element).visibility !== "hidden";

/** Finds a described element: by its id, then by its words or label among
 * elements of its kind, then by its place in the page. */
function find(doc, target = {}) {
  if (target.id) {
    const byId = doc.getElementById(target.id);
    if (visible(byId)) return byId;
  }
  const tag = /^[a-z][a-z0-9-]*$/.test(target.tag ?? "") ? target.tag : "*";
  const words = clean(target.text, 80).toLowerCase();
  const label = clean(target.label, 60).toLowerCase();
  if (words || label) {
    const candidates = [...doc.querySelectorAll(tag)].filter(visible);
    const match = candidates.find(element => {
      const own = describe(element);
      return (words && own.text.toLowerCase() === words) || (label && own.label.toLowerCase() === label);
    });
    if (match) return match;
  }
  try {
    const bySelector = target.selector ? doc.querySelector(target.selector) : null;
    if (visible(bySelector)) return bySelector;
  } catch {}
  return null;
}

function setValue(win, element, value) {
  element.focus();
  if (element.localName === "select") {
    element.value = value;
  } else if (element.isContentEditable) {
    element.textContent = value;
  } else {
    // The page's own setter, so frameworks that watch it see the change.
    const proto = element.localName === "textarea" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(element, value); else element.value = value;
  }
  element.dispatchEvent(new win.Event("input", { bubbles: true }));
  element.dispatchEvent(new win.Event("change", { bubbles: true }));
}

export class LimaTeachChild extends JSWindowActorChild {
  handleEvent(event) {
    if (!teaching() || !event.isTrusted) return;
    const doc = this.document;
    if (!doc || !/^https?:$/.test(doc.location?.protocol ?? "")) return;
    const url = doc.location.href;
    if (event.type === "click") {
      const element = actionable(event.composedTarget ?? event.target);
      if (!element || secret(element)) return;
      // Typing fields are recorded when their value changes, not on click.
      if (["input", "textarea", "select"].includes(element.localName) && !["checkbox", "radio", "submit", "button", "reset", "image"].includes(String(element.type ?? "").toLowerCase())) return;
      this.sendAsyncMessage("teach:action", { url, action: { kind: "click", target: describe(element) } });
    } else if (event.type === "change") {
      const element = event.composedTarget ?? event.target;
      if (!element || secret(element) || !["input", "textarea", "select"].includes(element.localName)) return;
      if (["checkbox", "radio", "submit", "button", "reset", "image"].includes(String(element.type ?? "").toLowerCase())) return;
      this.sendAsyncMessage("teach:action", { url, action: { kind: "type", target: describe(element), value: String(element.value ?? "").slice(0, 2000) } });
    } else if (event.type === "keydown" && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      const element = event.composedTarget ?? event.target;
      if (!element || secret(element) || element.localName !== "input") return;
      // The value first (change fires after Enter in some pages).
      this.sendAsyncMessage("teach:action", { url, action: { kind: "type", target: describe(element), value: String(element.value ?? "").slice(0, 2000) } });
      this.sendAsyncMessage("teach:action", { url, action: { kind: "key", value: "Enter", target: describe(element) } });
    }
  }

  async receiveMessage({ name, data }) {
    if (name !== "teach:do") return null;
    const action = data ?? {};
    const doc = this.document;
    const started = Date.now();
    let element = null;
    while (!(element = find(doc, action.target)) && Date.now() - started < FIND_MS) {
      await new Promise(resolve => this.contentWindow.setTimeout(resolve, 200));
    }
    if (!element) return { ok: false, error: `Couldn't find ${action.target?.text || action.target?.label || "what you clicked"} on the page.` };
    try {
      element.scrollIntoView({ block: "center", inline: "nearest" });
      if (action.kind === "type") setValue(this.contentWindow, element, String(action.value ?? ""));
      else if (action.kind === "key") {
        const win = this.contentWindow;
        for (const type of ["keydown", "keypress", "keyup"]) {
          element.dispatchEvent(new win.KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        }
        element.form?.requestSubmit?.();
      } else {
        element.focus?.();
        element.click();
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }
}
