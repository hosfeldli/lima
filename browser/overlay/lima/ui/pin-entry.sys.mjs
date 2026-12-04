/* Entering a PIN as four dots (App Lock's lock screen, Censor Mode's
 * unlock, the sheets that set or change the PIN, Settings).
 *
 * The dots sit over a hidden numeric field, so typing, pasting 4 digits,
 * Backspace, VoiceOver and the keyboard all work as they do in any text
 * field; the digits are never drawn. On the last digit the PIN is checked
 * at once, with no Return or button.
 *
 * Every new PIN is 4 digits. A PIN set before that (4 to 12 digits) still
 * works: the dots match its length once Lima knows it, and until then you
 * press Return when you're done.
 *
 * Pure logic first (tested in Node), then the element. No imports, so the
 * chrome loads it as a module and about:lima pages from the bundle. */

export const PIN_LENGTH = 4;
/** The longest PIN earlier versions of Lima allowed. */
export const LEGACY_MAX = 12;

/** Just the ASCII digits. */
export const digitsOnly = text => String(text ?? "").replace(/[^0-9]/g, "");

/** Whether `pin` can be a new PIN: exactly 4 digits. */
export const isNewPIN = pin => /^[0-9]{4}$/.test(String(pin ?? ""));

/** What the field keeps after an edit: digits only, never more than
 * `length` (12 for a PIN whose length isn't known yet). */
export function nextValue(text, length = PIN_LENGTH) {
  return digitsOnly(text).slice(0, length ?? LEGACY_MAX);
}

/** A paste: the digits it holds, or null to refuse it, when it has anything
 * else (spaces around them are fine) or more digits than the PIN. */
export function pastedPIN(text, length = PIN_LENGTH) {
  const trimmed = String(text ?? "").trim();
  if (!/^[0-9]+$/.test(trimmed) || trimmed.length > (length ?? LEGACY_MAX)) return null;
  return trimmed;
}

/** Whether to check now: every digit is in. A PIN of unknown length is
 * checked on Return instead. */
export const isComplete = (value, length = PIN_LENGTH) => length != null && String(value ?? "").length === length;

/** How many dots to draw: the PIN's length, or (unknown) at least 4 and
 * one per digit typed. */
export const dotCount = (value, length = PIN_LENGTH) => length ?? Math.max(PIN_LENGTH, String(value ?? "").length);

/** What VoiceOver reads: "PIN, 2 of 4 digits entered". */
export function pinLabel(count, length = PIN_LENGTH, label = "PIN") {
  if (length) return `${label}, ${count} of ${length} digits entered`;
  return `${label}, ${count} digit${count === 1 ? "" : "s"} entered`;
}

/** The PIN's length from `security.lock.status`: a number, or null for a
 * PIN set before PINs were 4 digits whose length Lima hasn't seen yet. */
export function lengthFromStatus(status) {
  if (!status?.pinSet && !status?.enabled) return PIN_LENGTH;
  const length = Number(status?.pinLength);
  return Number.isInteger(length) && length >= 1 && length <= LEGACY_MAX ? length : null;
}

/** Setting a PIN: enter it, then again. `enter(pin)` returns the next step
 * ("again", "first" after a mismatch, or "done" with the PIN). */
export function newPINSteps() {
  let first = "";
  return {
    get step() { return first ? "again" : "first"; },
    get prompt() { return first ? "Enter it again" : "Enter a 4-digit PIN"; },
    enter(pin) {
      if (!isNewPIN(pin)) return { step: this.step, error: "A PIN is 4 digits." };
      if (!first) { first = pin; return { step: "again" }; }
      const matched = pin === first;
      const chosen = first;
      first = "";
      return matched ? { step: "done", pin: chosen } : { step: "first", error: "The PINs didn't match. Enter a 4-digit PIN." };
    },
    reset() { first = ""; },
  };
}

const HTML = "http://www.w3.org/1999/xhtml";

/** Four dots over a hidden field. `onComplete(pin)` runs on the last digit
 * (or Return, for a PIN of unknown length); while the promise it returns is
 * pending the field takes no more digits. Returns the element and
 * `focus()`, `clear()`, `wrong()` (shake, or under Reduce Motion a colour
 * change only, then empty), `length` and `disabled`. */
export function pinDots(doc, { length = PIN_LENGTH, label = "PIN", onComplete = () => {}, onRefused = () => {} } = {}) {
  const make = (tag, className) => {
    const node = doc.createElementNS(HTML, tag);
    if (className) node.className = className;
    return node;
  };
  const root = make("div", "lima-pin");
  const input = make("input", "lima-pin-input");
  for (const [key, value] of Object.entries({ type: "password", inputmode: "numeric", autocomplete: "off",
    autocorrect: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "done" })) input.setAttribute(key, value);
  const dots = make("div", "lima-pin-dots");
  dots.setAttribute("aria-hidden", "true");
  root.append(input, dots);
  let pinLength = length;
  let checking = false;
  let timer = 0;

  function paint() {
    const value = input.value;
    const count = dotCount(value, pinLength);
    while (dots.children.length < count) dots.append(make("span", "lima-pin-dot"));
    while (dots.children.length > count) dots.lastChild.remove();
    [...dots.children].forEach((dot, index) => dot.toggleAttribute("filled", index < value.length));
    input.setAttribute("aria-label", pinLabel(value.length, pinLength, label));
    input.maxLength = pinLength ?? LEGACY_MAX;
  }
  async function check() {
    if (checking || input.disabled) return;
    checking = true;
    input.readOnly = true;
    try { await onComplete(input.value); }
    finally {
      checking = false;
      input.readOnly = false;
    }
  }
  input.addEventListener("input", () => {
    const value = nextValue(input.value, pinLength);
    if (value !== input.value) input.value = value;
    paint();
    if (isComplete(value, pinLength)) check();
  });
  input.addEventListener("paste", event => {
    event.preventDefault();
    if (checking || input.disabled) return;
    const pasted = pastedPIN(event.clipboardData?.getData("text/plain"), pinLength);
    if (pasted == null) { onRefused("Paste only the PIN's digits."); return; }
    input.value = pasted;
    paint();
    if (isComplete(pasted, pinLength)) check();
  });
  input.addEventListener("drop", event => event.preventDefault());
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (pinLength == null && input.value.length >= PIN_LENGTH) check();
    }
  });
  paint();

  return {
    element: root,
    input,
    get value() { return input.value; },
    get length() { return pinLength; },
    set length(value) {
      pinLength = value == null ? null : Number(value);
      input.value = nextValue(input.value, pinLength);
      paint();
    },
    get disabled() { return input.disabled; },
    set disabled(value) {
      input.disabled = !!value;
      root.toggleAttribute("disabled", !!value);
    },
    focus() { if (!input.disabled) input.focus(); },
    clear() {
      input.value = "";
      paint();
    },
    /** Wrong: shake (or, under Reduce Motion, a colour change only), then empty. */
    wrong() {
      const win = doc.defaultView;
      const still = !!win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      root.setAttribute("wrong", "");
      if (!still) {
        root.animate?.([{ transform: "translateX(0)" }, { transform: "translateX(-8px)" }, { transform: "translateX(7px)" },
          { transform: "translateX(-4px)" }, { transform: "translateX(2px)" }, { transform: "translateX(0)" }],
          { duration: 320, easing: "ease-out" });
      }
      win?.clearTimeout(timer);
      return new Promise(resolve => {
        timer = win?.setTimeout(() => {
          root.removeAttribute("wrong");
          input.value = "";
          paint();
          resolve();
        }, still ? 450 : 340) ?? 0;
        if (!win) resolve();
      });
    },
  };
}
