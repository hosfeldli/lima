// Turning the Cookbook's pages by hand, on the phone (phone-cookbook-page.js
// starts it when the Cookbook tab shows the whole book).
//
// The page is the Mac's cookbook.js in its narrow, one-page-at-a-time mode;
// this never changes its state itself. A turn presses the page's own turn
// buttons (the ← → that turn its pages on the Mac), or lets a tap on a
// chapter, a recipe card or a search result go through, and draws the paper
// moving between what was there and what the page drew:
//
// - Before the page changes, the page you're on is copied into a leaf on top.
// - Forward, that leaf lifts from the spine, following your finger, and shows
//   the next page under it. Back, the page before swings in over it.
// - Let go partway and it finishes or falls back, by how far and how fast you
//   moved. Falling back presses the opposite turn, under the leaf.
// - The fold's shadow (cookbook.css' cookbook-sweep) moves with the leaf's
//   edge across the page beneath, and the leaf darkens as it turns away.
// - A jump of several pages (a chapter from the contents, back to the
//   contents) riffles through a few more leaves.
// - Under Reduce Motion the pages cross-fade, as the Mac's do.
//
// Only transform and opacity move, on layers of their own; the page under
// the leaf is drawn once, before the turn starts. The page's own 240 ms turn
// (cookbook.js animate) is cancelled for turns drawn here.
import { SETTLE, SPRING } from "./shared/motion.sys.mjs";

/** The id of every animation this file starts, so the page's own are told apart. */
export const TURN_ID = "phone-turn";
/** A whole turn, untouched: a little longer than the Mac's 240 ms, as a phone page is a larger share of the screen. */
export const TURN_MS = 340;
const RIFFLE_GAP = 55;
// A turn on its own (a tap) speeds up and slows down as a page falls; one
// let go by a finger carries on at its speed and settles (motion.sys.mjs SETTLE).
const FALL = "cubic-bezier(.45, .05, .3, 1)";
const PERSPECTIVE = 2200;

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** The leaf's angle (degrees, lifting toward you) when its free edge, seen in
 * perspective, has moved `progress` of the way to the spine: the edge stays
 * under the finger. A page `width` wide lifting toward you first looks wider,
 * so the angle starts past that bulge and is found by halving. */
export function leafAngle(progress, width = 390, distance = PERSPECTIVE) {
  // The first few points ease in from flat, so a turn never jumps as it starts.
  const EASE_IN = 0.1;
  if (progress < EASE_IN) return progress <= 0 ? 0 : leafAngle(EASE_IN, width, distance) * progress / EASE_IN;
  const edge = clamp(1 - progress, 0, 1) * width;
  const seen = angle => width * Math.cos(angle) * distance / (distance - width * Math.sin(angle));
  let low = Math.asin(Math.min(1, width / distance)), high = Math.PI / 2;
  for (let step = 0; step < 24; step++) {
    const middle = (low + high) / 2;
    if (seen(middle) > edge) low = middle; else high = middle;
  }
  return -(low + high) / 2 * 180 / Math.PI;
}

/** Whether a turn let go at `progress` (0–1) moving at `speed` (px/ms, toward
 * the turn's end) finishes, as a page in a real book would fall. */
export function finishes(progress, speed) {
  if (speed > 0.35) return true;
  if (speed < -0.35) return false;
  return progress > 0.4;
}

/** How long the rest of a turn takes: what's left of the page's width at the
 * finger's speed, never slower than a turn on its own. */
export function restOf(progress, target, speed, width) {
  const left = Math.abs(target - progress);
  const pace = Math.max(Math.abs(speed), width / TURN_MS);
  return clamp(left * width / pace, 90, TURN_MS);
}

export function bookTurns({ book, left, right, prev, next, back }) {
  const doc = book.ownerDocument;
  const shown = () => book.dataset.side === "1" ? right : left;
  const can = delta => !(delta > 0 ? next : prev).disabled;
  const press = delta => (delta > 0 ? next : prev).click();
  const pageNumber = page => Number(page?.querySelector(":scope > .cookbook-page-number")?.textContent) || null;
  let active = null;

  /** Resolves once the page has drawn what an action asked for (or 800 ms on). */
  function drawn() {
    return new Promise(resolve => {
      let over = false;
      const observer = new MutationObserver(() => end());
      const timer = setTimeout(() => end(), 800);
      function end() {
        if (over) return;
        over = true;
        observer.disconnect();
        clearTimeout(timer);
        resolve();
      }
      observer.observe(book, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-side", "data-view"] });
    });
  }

  /** The page's own turn (cookbook.js animate) gives way to the one drawn here. */
  function quiet() {
    book.classList.remove("cookbook-turning");
    for (const animation of book.getAnimations({ subtree: true })) {
      if (animation.id === TURN_ID || animation instanceof CSSTransition) continue;
      if (animation instanceof CSSAnimation && animation.animationName !== "cookbook-sweep") continue;
      const target = animation.effect?.target;
      if (target === book || target === left || target === right) animation.cancel();
    }
  }

  /** A copy of `page` as it looks now: ticks, notes and how far it's scrolled. */
  function leafOf(page) {
    const leaf = page.cloneNode(true);
    leaf.classList.add("phone-leaf");
    leaf.setAttribute("aria-hidden", "true");
    leaf.inert = true;
    const from = page.querySelectorAll("input, textarea, select");
    const to = leaf.querySelectorAll("input, textarea, select");
    from.forEach((node, at) => {
      if (!to[at]) return;
      if (node.type === "checkbox" || node.type === "radio") to[at].checked = node.checked;
      else if (node.type !== "file") to[at].value = node.value;
    });
    leaf.append(shade());
    book.append(leaf);
    leaf.scrollTop = page.scrollTop;
    return leaf;
  }
  const shade = () => Object.assign(doc.createElement("div"), { className: "phone-leaf-shade" });
  function blankLeaf() {
    const leaf = doc.createElement("div");
    leaf.className = "phone-leaf phone-blank";
    leaf.setAttribute("aria-hidden", "true");
    leaf.append(shade());
    book.append(leaf);
    return leaf;
  }

  /** The look of a leaf at `progress` (0 where it starts, 1 where it ends). */
  let width = 390;
  function frames(direction, progress) {
    // Forward the leaf lifts away from you; back, the page before lands on you.
    const lift = direction > 0 ? progress : 1 - progress;
    return {
      leaf: { transform: `perspective(${PERSPECTIVE}px) rotateY(${leafAngle(lift, width)}deg)` },
      shade: { opacity: lift * 0.55 },
      // The fold's shadow follows the leaf's free edge across the page beneath.
      cast: { transform: `translateX(${(1 - lift) * 100}%)`, opacity: Math.min(1, lift * 6) * (1 - lift * 0.7) },
    };
  }
  const fade = progress => ({ leaf: { opacity: 1 - progress }, shade: { opacity: 0 }, cast: { opacity: 0 } });

  function paint(layers, look) {
    layers.leaf.style.transform = look.leaf.transform ?? "";
    layers.leaf.style.opacity = look.leaf.opacity ?? "";
    layers.shade.style.opacity = look.shade.opacity;
    if (layers.cast) {
      layers.cast.style.transform = look.cast.transform ?? "";
      layers.cast.style.opacity = look.cast.opacity;
    }
  }

  /** Runs `layers` from `from` to `to` in `duration`, as WAAPI keyframes
   * sampled along the way (so the edge moves as it did under the finger). */
  function run(layers, look, from, to, duration, { delay = 0, easing = SETTLE } = {}) {
    const steps = 8;
    const samples = Array.from({ length: steps + 1 }, (_, at) => look(from + (to - from) * at / steps));
    const timing = { duration, delay, easing, fill: "both", id: TURN_ID };
    const parts = [layers.leaf.animate(samples.map(sample => sample.leaf), timing),
      layers.shade.animate(samples.map(sample => sample.shade), timing)];
    if (layers.cast) parts.push(layers.cast.animate(samples.map(sample => sample.cast), timing));
    for (const part of parts) part.id = TURN_ID;
    return Promise.all(parts.map(part => part.finished)).catch(() => {});
  }

  /** Starts a turn toward `direction`: copies the page, then `act` changes it. */
  function start(direction, act) {
    if (active) active.settle();
    const page = shown();
    width = book.clientWidth || width;
    const fromNumber = pageNumber(page);
    const leaf = leafOf(page);
    // The fold's shadow, in a frame of the book's size that clips it.
    const castFrame = doc.createElement("div");
    castFrame.className = "phone-cast-frame";
    const cast = castFrame.appendChild(doc.createElement("div"));
    cast.className = "phone-cast";
    book.append(castFrame);
    book.classList.add("phone-turning");
    const reduce = still();
    const turn = {
      direction, progress: 0, reduce, leaf, cast, castFrame, live: null, target: null, riffle: [], settled: false, frame: 0,
      ready: null,
      layers: null,
    };
    const ready = drawn();
    act?.();
    turn.ready = ready.then(() => {
      quiet();
      const live = shown();
      turn.live = live;
      turn.cooking = doc.documentElement.hasAttribute("data-cookbook-cooking");
      if (reduce) {
        // A cross-fade: the copy of the old page fades off the new one.
        turn.layers = { leaf, shade: leaf.lastChild, cast: null };
        castFrame.remove();
      } else if (direction > 0) {
        turn.layers = { leaf, shade: leaf.lastChild, cast };
      } else {
        // Back: the page before swings in over the copy of this one.
        leaf.classList.add("phone-under");
        live.classList.add("phone-live");
        const liveShade = shade();
        live.append(liveShade);
        turn.layers = { leaf: live, shade: liveShade, cast };
      }
      turn.look = reduce ? fade : progress => frames(direction, progress);
      // A jump of several pages turns a few blank leaves too.
      const jump = Math.abs((pageNumber(live) ?? fromNumber ?? 0) - (fromNumber ?? 0));
      turn.extra = reduce ? 0 : clamp(jump - 1, 0, 3);
      paint(turn.layers, turn.look(turn.progress));
    });
    turn.move = progress => {
      turn.progress = clamp(progress, 0, 1);
      if (!turn.layers || turn.frame) return;
      turn.frame = requestAnimationFrame(() => {
        turn.frame = 0;
        if (turn.layers && !turn.settled) paint(turn.layers, turn.look(turn.progress));
      });
    };
    turn.end = async (speed = 0, { force } = {}) => {
      await turn.ready;
      if (turn.settled) return;
      cancelAnimationFrame(turn.frame);
      turn.frame = 0;
      const width = book.clientWidth || 1;
      // A turn into a recipe you're cooking always finishes (the page is in Cook along now).
      const done = force ?? (turn.cooking || finishes(turn.progress, speed));
      const target = done ? 1 : 0;
      turn.target = target;
      const duration = turn.reduce ? 240 * Math.abs(target - turn.progress) + 1 : restOf(turn.progress, target, speed, width);
      const extra = done ? turn.extra : 0;
      // Back through several pages, the page you land on comes last, over the riffle.
      const delay = extra && turn.direction < 0 ? extra * RIFFLE_GAP : 0;
      const easing = turn.reduce ? "ease-out" : force ? FALL : SETTLE;
      const moves = [run(turn.layers, turn.look, turn.progress, target, force && !turn.reduce ? TURN_MS : duration, { delay, easing })];
      if (extra) moves.push(...riffle(turn, duration));
      turn.running = moves;
      await Promise.all(moves);
      if (turn.settled) return;
      if (done) finish(turn);
      else await fallBack(turn);
    };
    turn.settle = () => {
      // A new turn while this one runs: this one ends where it was going,
      // and one falling back turns the page back first.
      if (turn.settled) return;
      for (const animation of book.getAnimations({ subtree: true })) if (animation.id === TURN_ID) animation.finish();
      if (turn.target === 0) press(-turn.direction);
      finish(turn);
      quiet();
    };
    active = turn;
    return turn;
  }

  /** Blank leaves after (forward) or before (back) the main one: a riffle. */
  function riffle(turn, duration) {
    const moves = [];
    const forward = turn.direction > 0;
    for (let at = 0; at < turn.extra; at++) {
      const leaf = blankLeaf();
      // Between the leaf that turns first and the page it lands on.
      leaf.classList.add("phone-between");
      turn.riffle.push(leaf);
      const layers = { leaf, shade: leaf.lastChild, cast: null };
      const look = progress => frames(turn.direction, progress);
      paint(layers, look(0));
      const delay = forward ? (at + 1) * RIFFLE_GAP : at * RIFFLE_GAP;
      moves.push(run(layers, look, 0, 1, Math.max(180, duration * 0.75), { delay, easing: FALL }));
    }
    return moves;
  }

  function finish(turn) {
    if (turn.settled) return;
    turn.settled = true;
    cancelAnimationFrame(turn.frame);
    turn.leaf.remove();
    turn.castFrame.remove();
    for (const leaf of turn.riffle) leaf.remove();
    if (turn.live) {
      turn.live.classList.remove("phone-live");
      turn.live.querySelector(":scope > .phone-leaf-shade")?.remove();
      for (const animation of turn.live.getAnimations()) if (animation.id === TURN_ID) animation.cancel();
      turn.live.style.transform = "";
      turn.live.style.opacity = "";
    }
    book.classList.remove("phone-turning");
    if (active === turn) active = null;
  }

  /** Let go too early: the leaf is back where it was, and under it the page
   * turns back too (the opposite of the turn that was pressed). */
  async function fallBack(turn) {
    turn.target = null;
    const ready = drawn();
    press(-turn.direction);
    await ready;
    quiet();
    finish(turn);
  }

  /** A page that can't turn (the first or the last) gives a little, then settles back. */
  function resist(direction) {
    const page = shown();
    let frame = 0;
    let amount = 0;
    const look = value => `translateX(${-direction * 22 * (1 - Math.exp(-value * 4))}px)`;
    return {
      move(progress) {
        amount = progress;
        if (frame) return;
        frame = requestAnimationFrame(() => { frame = 0; page.style.transform = look(amount); });
      },
      async end() {
        cancelAnimationFrame(frame);
        const animation = page.animate([{ transform: look(amount) }, { transform: "none" }], { duration: 420, easing: SPRING, id: TURN_ID });
        page.style.transform = "";
        await animation.finished.catch(() => {});
      },
    };
  }

  /** A whole turn on its own: a tap on the page's edge, or a jump the page makes. */
  async function flip(direction, act) {
    const turn = start(direction, act);
    await turn.end(0, { force: true });
  }

  return {
    /** By hand: `direction` 1 is the next page, -1 the one before. */
    drag(direction) {
      if (!can(direction)) return resist(direction);
      return start(direction, () => press(direction));
    },
    /** A tap on the page's edge. */
    turn(direction) {
      if (!can(direction)) return false;
      flip(direction, () => press(direction));
      return true;
    },
    /** A tap the page handles itself (a chapter, a card), drawn as a turn. */
    follow(direction) { flip(direction, null); },
    /** Back to the contents, riffling back through the pages between. */
    back() {
      if (back.hidden) return;
      flip(-1, () => back.click());
    },
    busy: () => Boolean(active && !active.settled),
  };
}
