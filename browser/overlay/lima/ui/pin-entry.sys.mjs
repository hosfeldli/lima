/* Entering a PIN as four dots (App Lock's lock screen, Censor Mode's
 * unlock, the sheets that set or change the PIN, Settings).
 *
 * The dots sit over a hidden numeric field, so typing, pasting 4 digits,
 * Backspace, VoiceOver and the keyboard all work as they do in any text
 * field; the digits are never drawn. On the last digit the PIN is checked
 * at once, with no Return or button.
 *
 * The field takes the keyboard as soon as it shows, and again when its
 * window comes back to the front (after macOS's Touch ID prompt, say), so
 * you never click before typing.
 *
 * Once in a hundred unlocks the dots celebrate (lime confetti, a smile, a
 * ripple) on a layer of their own that outlives the lock, so the unlock
 * itself never waits. Never under Reduce Motion.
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

/** What a key pressed outside the PIN field means for it, while a lock
 * card is up: "digit", "delete", "submit", or null (leave it alone). A
 * click on the card or the blurred page takes focus off the field; without
 * this, the digits typed next went nowhere and the card never unlocked. */
export function keyForPIN(event) {
  if (!event || event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = String(event.key ?? "");
  if (/^[0-9]$/.test(key)) return "digit";
  if (key === "Backspace" || key === "Delete") return "delete";
  if (key === "Enter") return "submit";
  return null;
}

const HTML = "http://www.w3.org/1999/xhtml";

/** The rare unlock celebrations, and how rare: one unlock in a hundred. */
export const CELEBRATIONS = ["confetti", "smile", "ripple"];
export const CELEBRATION_CHANCE = 0.01;
/** The longest a celebration may run, delays included. */
export const CELEBRATION_MS = 600;

/** Which celebration plays for this unlock, or null (99 times in 100).
 * `random()` returns [0, 1); the first roll decides whether, the second
 * which. */
export function pickCelebration(random = Math.random) {
  if (!(random() < CELEBRATION_CHANCE)) return null;
  const index = Math.floor(random() * CELEBRATIONS.length);
  return CELEBRATIONS[Math.min(Math.max(index, 0), CELEBRATIONS.length - 1)];
}

/** Where the celebrations' randomness comes from. Lima's packaged tests
 * replace `random` to force each one; nothing else touches it. */
export const celebrationSource = { random: Math.random };

/** The pieces of a celebration, from the dots' centres ({x, y}, in window
 * pixels): each a shape ("dot", "bit" or "ring"), its size, where it
 * starts, its keyframes ({x, y} offsets from there, with opacity, scale and
 * rotation) and timing. Pure, so it's tested in Node. */
export function celebrationPieces(kind, centers, random = Math.random) {
  if (!centers?.length) return [];
  const mid = {
    x: centers.reduce((sum, c) => sum + c.x, 0) / centers.length,
    y: centers.reduce((sum, c) => sum + c.y, 0) / centers.length,
  };
  const span = Math.max(24, Math.abs(centers.at(-1).x - centers[0].x));
  if (kind === "confetti") {
    // Four bits from each dot, thrown up and out, falling as they fade.
    return centers.flatMap(center => Array.from({ length: 4 }, () => {
      const angle = -Math.PI / 2 + (random() - 0.5) * Math.PI * 1.1;
      const reach = 34 + random() * 40;
      const dx = Math.cos(angle) * reach;
      const dy = Math.sin(angle) * reach;
      const turn = (random() - 0.5) * 540;
      const duration = Math.round(480 + random() * 120);
      return {
        shape: "bit", size: 6, from: center, duration, delay: 0, easing: "cubic-bezier(.2, .7, .3, 1)",
        frames: [
          { x: 0, y: 0, opacity: 1, scale: 1, rotate: 0 },
          { x: dx * 0.75, y: dy, opacity: 1, scale: 1, rotate: turn * 0.6, offset: 0.55 },
          { x: dx, y: dy + 28, opacity: 0, scale: 0.8, rotate: turn },
        ],
      };
    }));
  }
  if (kind === "smile") {
    // The dots turn lime and bounce into a smile: the ends up, the middle down.
    const last = Math.max(1, centers.length - 1);
    return centers.map((center, index) => {
      const t = (index / last) * 2 - 1;
      const lift = (1 - t * t) * 9 - 4;
      return {
        shape: "dot", size: 16, from: center, duration: 600, delay: 0, easing: "cubic-bezier(.3, 1.4, .5, 1)",
        frames: [
          { x: 0, y: 0, opacity: 1, scale: 1, rotate: 0 },
          { x: -t * 4, y: lift - 10, opacity: 1, scale: 1.15, rotate: 0, offset: 0.3 },
          { x: -t * 4, y: lift, opacity: 1, scale: 1, rotate: 0, offset: 0.6 },
          { x: -t * 4, y: lift, opacity: 0, scale: 0.9, rotate: 0 },
        ],
      };
    });
  }
  if (kind === "ripple") {
    // Two lime rings spread from the middle of the dots and fade.
    return [0, 90].map(delay => ({
      shape: "ring", size: span, from: mid, duration: CELEBRATION_MS - delay, delay, easing: "cubic-bezier(.2, .8, .25, 1)",
      frames: [
        { x: 0, y: 0, opacity: 0.9, scale: 0.35, rotate: 0 },
        { x: 0, y: 0, opacity: 0, scale: 2.4, rotate: 0 },
      ],
    }));
  }
  return [];
}

/** Plays `kind` over the dots at `centers` on a layer of its own in `doc`,
 * which removes itself within CELEBRATION_MS. Nothing waits for it; it
 * takes no clicks. Returns the layer, or null under Reduce Motion. */
export function playCelebration(doc, kind, centers, random = Math.random) {
  const win = doc?.defaultView;
  if (!win || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return null;
  const pieces = celebrationPieces(kind, centers, random);
  if (!pieces.length) return null;
  const layer = doc.createElementNS(HTML, "div");
  layer.className = "lima-pin-party";
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.kind = kind;
  for (const piece of pieces) {
    const node = doc.createElementNS(HTML, "span");
    node.className = `lima-pin-party-${piece.shape}`;
    node.style.width = node.style.height = `${piece.size}px`;
    if (piece.shape === "bit") node.style.height = `${Math.round(piece.size / 2)}px`;
    node.style.left = `${piece.from.x - piece.size / 2}px`;
    node.style.top = `${piece.from.y - (piece.shape === "bit" ? piece.size / 4 : piece.size / 2)}px`;
    layer.append(node);
    node.animate?.(piece.frames.map(({ x, y, opacity, scale, rotate, offset }) => ({
      transform: `translate(${x}px, ${y}px) rotate(${rotate}deg) scale(${scale})`, opacity, ...(offset == null ? {} : { offset }),
    })), { duration: piece.duration, delay: piece.delay, easing: piece.easing, fill: "both" });
  }
  (doc.body ?? doc.documentElement).append(layer);
  win.setTimeout(() => layer.remove(), CELEBRATION_MS + 40);
  return layer;
}

/** Four dots over a hidden field. `onComplete(pin)` runs on the last digit
 * (or Return, for a PIN of unknown length); while the promise it returns is
 * pending the field takes no more digits. Returns the element and
 * `focus()`, `clear()`, `wrong()` (shake, or under Reduce Motion a colour
 * change only, then empty), `celebrate()` (call it on a good unlock),
 * `length` and `disabled`.
 *
 * With `autofocus` (the default) the field takes the keyboard as soon as it
 * shows, and again whenever its window comes back to the front with nothing
 * else focused. */
export function pinDots(doc, { length = PIN_LENGTH, label = "PIN", onComplete = () => {}, onRefused = () => {}, autofocus = true } = {}) {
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

  // Typing straight away: once it shows, and when the window is back.
  const win = doc.defaultView;
  // Not while hidden behind something else (App Lock's screen hides Censor
  // Mode's card with visibility, which keeps its boxes).
  const showing = () => root.isConnected && !input.disabled && root.getClientRects().length > 0
    && win?.getComputedStyle(root)?.visibility === "visible";
  const idle = () => {
    const active = doc.activeElement;
    return !active || active === doc.body || active === doc.documentElement || active === input;
  };
  const claim = () => {
    if (!showing()) return false;
    if (doc.activeElement !== input) input.focus();
    return true;
  };
  if (autofocus && win) {
    // Up to about a second and a half for it to be put on screen.
    let frames = 0;
    const firstShow = () => { if (!claim() && ++frames < 90) win.requestAnimationFrame(firstShow); };
    win.requestAnimationFrame(firstShow);
    let seen = false;
    const back = () => {
      if (!root.isConnected) {
        if (seen) { win.removeEventListener("focus", back); win.removeEventListener("activate", back); }
        return;
      }
      seen = true;
      // The window restores its own focus first; take it if nothing has.
      win.setTimeout(() => { if (idle()) claim(); }, 0);
    };
    win.addEventListener("focus", back);
    win.addEventListener("activate", back);
  }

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
    /** A key pressed elsewhere on the lock (see keyForPIN): focus comes back
     * to the field and the key counts. Returns whether it was used. */
    type(event) {
      const kind = event?.type === "keydown" ? keyForPIN(event) : null;
      if (!kind || input.disabled || input.readOnly) return false;
      input.focus();
      if (kind === "digit") {
        input.value += event.key;
        input.dispatchEvent(new win.Event("input", { bubbles: true }));
      } else if (kind === "delete") {
        input.value = input.value.slice(0, -1);
        input.dispatchEvent(new win.Event("input", { bubbles: true }));
      } else if (pinLength == null && input.value.length >= PIN_LENGTH) check();
      return true;
    },
    /** A good unlock: once in a hundred, a celebration over the dots
     * (never under Reduce Motion). Never delays anything. Returns its
     * name, or null. */
    celebrate({ random = celebrationSource.random } = {}) {
      try {
        const kind = pickCelebration(random);
        if (!kind) return null;
        const centers = [...dots.children].map(dot => {
          const box = dot.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
        return playCelebration(doc, kind, centers, random) ? kind : null;
      } catch {
        return null;
      }
    },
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

/** The other way to unlock, under the dots: "Use Touch ID" with a
 * fingerprint, or "Use Mac Password" with a key. While macOS's prompt is up
 * it says so (`asking`). */
export function unlockOption(doc, { biometrics = false, onClick = () => {} } = {}) {
  const button = doc.createElementNS(HTML, "button");
  button.type = "button";
  button.className = "lima-unlock-alt";
  const glyph = doc.createElementNS(HTML, "span");
  glyph.className = "lima-unlock-alt-glyph";
  glyph.setAttribute("aria-hidden", "true");
  const label = doc.createElementNS(HTML, "span");
  button.append(glyph, label);
  button.addEventListener("click", onClick);
  const paint = ({ biometrics: touch = biometrics, asking = false } = {}) => {
    button.dataset.kind = touch ? "touchid" : "password";
    button.toggleAttribute("data-asking", asking);
    label.textContent = asking ? (touch ? "Waiting for Touch ID…" : "Waiting for your password…") : touch ? "Use Touch ID" : "Use Mac Password";
  };
  paint();
  const divider = doc.createElementNS(HTML, "div");
  divider.className = "lima-unlock-or";
  divider.setAttribute("aria-hidden", "true");
  divider.textContent = "or";
  return { button, divider, paint };
}
