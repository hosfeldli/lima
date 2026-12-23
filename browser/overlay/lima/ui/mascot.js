import { pageStorage } from "./page-prefs.sys.mjs";
import { SPRING, SETTLE } from "./motion.sys.mjs";
import { generateMascot, mascotColors } from "./mascot-look.sys.mjs";
/* The mascot engine: every workspace and chat gets its own companion,
 * generated from its id (ears, eyes, markings, an accessory and a colour),
 * drawn in the chosen theme, kept lively with small idle moments, and
 * reacting to what its agent does with a varied pick of reactions.
 *
 * Everything here is decoration. It pauses off screen and in hidden pages,
 * stops with Reduce Motion, and the Off personality keeps mascots still.
 * companion.js draws the art; this module decides what it looks like and
 * how it moves. */

// MARK: Generation

export const THEMES = { graphite: "Graphite", pastel: "Pastel", outline: "Outline" };
let theme = "graphite";
try { theme = pageStorage.getItem("lima.mascotTheme") ?? "graphite"; } catch {}

export function setMascotTheme(value) {
  if (!THEMES[value]) return;
  theme = value;
  try { pageStorage.setItem("lima.mascotTheme", value); } catch {}
  for (const character of document.querySelectorAll(".companion[data-look]")) paintLook(character);
}
export const mascotTheme = () => theme;

/** Applies a character's colours and its look's attributes. Both the light
 * and dark palettes are set; CSS picks one from the page's theme, so a
 * mascot follows light and dark mode the moment it changes. */
export function paintLook(character) {
  const look = character.limaLook;
  if (!look) return;
  for (const [mode, dark] of [["light", false], ["dark", true]]) {
    for (const [name, value] of Object.entries(mascotColors(look, dark, theme))) character.style.setProperty(`${name}-${mode}`, value);
  }
  character.dataset.look = "";
  character.dataset.ears = look.ears;
  character.dataset.eyes = look.eyes;
  character.dataset.marking = look.marking;
  character.dataset.extra = look.extra;
  character.dataset.mascotTheme = theme;
  character.style.setProperty("--mascot-tilt", `${look.tilt}deg`);
}

// MARK: Motion

const lively = character => character.dataset.personality === "full" && !character.hasAttribute("data-offscreen") &&
  !document.documentElement.hasAttribute("lima-hidden") && !matchMedia("(prefers-reduced-motion: reduce)").matches;
const part = (character, name) => character.querySelector(`.companion-${name}`);

/** Small things a resting mascot does now and then. */
const IDLES = {
  look: c => part(c, "eyes")?.animate([{ transform: "none" }, { transform: "translateX(-2px)", offset: .3 }, { transform: "translateX(-2px)", offset: .5 },
    { transform: "translateX(2px)", offset: .75 }, { transform: "none" }], { duration: 1800, easing: "ease-in-out" }),
  stretch: c => part(c, "body")?.animate([{ transform: "none" }, { transform: "scale(1.04, .94) translateY(1px)", offset: .3 },
    { transform: "scale(.97, 1.06) translateY(-2px)", offset: .65 }, { transform: "none" }], { duration: 1200, easing: "ease-in-out" }),
  blink: c => part(c, "eyes")?.animate([{ transform: "none" }, { transform: "scaleY(.1)", offset: .15 }, { transform: "none", offset: .3 },
    { transform: "scaleY(.1)", offset: .45 }, { transform: "none", offset: .6 }], { duration: 700 }),
  twitch: c => c.querySelector(".companion-ears")?.animate([{ transform: "none" }, { transform: "rotate(-6deg)", offset: .2 },
    { transform: "rotate(4deg)", offset: .4 }, { transform: "none", offset: .6 }], { duration: 650, easing: "ease-out" }),
  hop: c => part(c, "body")?.animate([{ transform: "none" }, { transform: "translateY(-5px) scale(.97, 1.04)", offset: .4 },
    { transform: "scale(1.05, .93)", offset: .7 }, { transform: "none" }], { duration: 650, easing: SPRING }),
  yawn: c => part(c, "speaking")?.animate([{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "scale(1.5)", offset: .4 },
    { opacity: 1, transform: "scale(1.5)", offset: .7 }, { opacity: 0, transform: "scale(.6)" }], { duration: 1500, easing: "ease-in-out" }),
};

/** Reactions, by event: each event draws from a pool so it doesn't always look the same. */
const REACTIONS = {
  complete: ["celebrate", "heart", "spin", "celebrate"],
  failed: ["surprised", "shrug"],
  blocked: ["question", "wave"],
  delegate: ["wave", "salute"],
  listen: ["perk", "tilt"],
  receive: ["perk", "heart"],
};

function overlay(character, draw, keyframes, duration) {
  const art = character.querySelector(".companion-art");
  if (!art) return;
  const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
  group.setAttribute("class", "companion-reaction");
  draw(group);
  art.append(group);
  const animation = group.animate(keyframes, { duration, easing: SETTLE, fill: "forwards" });
  animation.finished.then(() => group.remove(), () => group.remove());
}

function svg(name, attributes) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

const PERFORM = {
  celebrate: c => {
    IDLES.hop(c);
    overlay(c, group => {
      for (let i = 0; i < 9; i++) {
        const angle = (i / 9) * Math.PI * 2;
        group.append(svg("circle", { cx: 51 + Math.cos(angle) * 34, cy: 44 + Math.sin(angle) * 26, r: i % 3 ? 1.8 : 2.4,
          fill: i % 2 ? "var(--mascot-accent, var(--lima-secondary))" : "var(--lima-fg)" }));
      }
    }, [{ opacity: 0, transform: "scale(.4)" }, { opacity: 1, transform: "scale(1.05)", offset: .35 }, { opacity: 0, transform: "scale(1.25) translateY(-4px)" }], 1100);
  },
  heart: c => {
    IDLES.hop(c);
    overlay(c, group => group.append(svg("path", { d: "M82 22c-3-5-11-3-10 3 1 4 6 7 10 10 4-3 9-6 10-10 1-6-7-8-10-3Z",
      fill: "var(--mascot-accent, var(--lima-secondary))", stroke: "var(--lima-fg)", "stroke-width": 1.6 })),
    [{ opacity: 0, transform: "translateY(6px) scale(.5)" }, { opacity: 1, transform: "translateY(-2px) scale(1.1)", offset: .4 }, { opacity: 0, transform: "translateY(-12px) scale(1)" }], 1300);
  },
  spin: c => part(c, "body")?.animate([{ transform: "none" }, { transform: "rotate(-8deg) translateY(-4px)", offset: .25 },
    { transform: "rotate(360deg) translateY(-6px)", offset: .75 }, { transform: "rotate(360deg)" }], { duration: 900, easing: "ease-in-out" }),
  surprised: c => {
    part(c, "eyes")?.animate([{ transform: "none" }, { transform: "scale(1.5)", offset: .2 }, { transform: "scale(1.5)", offset: .7 }, { transform: "none" }], { duration: 900 });
    part(c, "body")?.animate([{ transform: "none" }, { transform: "translateY(2px) scale(1.04, .95)", offset: .2 }, { transform: "none" }], { duration: 500 });
    overlay(c, group => group.append(svg("path", { d: "M84 16v12m0 5v1", stroke: "var(--lima-fg)", "stroke-width": 3, "stroke-linecap": "round", fill: "none" })),
      [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none", offset: .2 }, { opacity: 1, offset: .75 }, { opacity: 0 }], 1100);
  },
  shrug: c => part(c, "hands")?.animate([{ transform: "none" }, { transform: "translateY(-4px)", offset: .3 }, { transform: "translateY(-4px)", offset: .6 }, { transform: "none" }],
    { duration: 900, easing: "ease-in-out" }),
  question: c => {
    IDLES.look(c);
    overlay(c, group => group.append(svg("path", { d: "M80 17c0-4 8-4 8 1 0 3-4 4-4 7m0 4v1", stroke: "var(--lima-fg)", "stroke-width": 2.4, "stroke-linecap": "round", fill: "none" })),
      [{ opacity: 0, transform: "rotate(-12deg) scale(.6)" }, { opacity: 1, transform: "none", offset: .25 }, { opacity: 1, offset: .8 }, { opacity: 0 }], 1600);
  },
  wave: c => part(c, "hands")?.animate([{ transform: "none" }, { transform: "rotate(-8deg) translateY(-3px)", offset: .2 }, { transform: "rotate(6deg) translateY(-3px)", offset: .4 },
    { transform: "rotate(-8deg) translateY(-3px)", offset: .6 }, { transform: "none" }], { duration: 950, easing: "ease-in-out" }),
  salute: c => {
    PERFORM.wave(c);
    IDLES.hop(c);
  },
  perk: c => {
    c.querySelector(".companion-ears")?.animate([{ transform: "none" }, { transform: "translateY(-2px) scale(1.05)", offset: .35 }, { transform: "none" }], { duration: 420, easing: SPRING });
    part(c, "body")?.animate([{ transform: "none" }, { transform: "translateY(-2px)", offset: .35 }, { transform: "none" }], { duration: 420, easing: SPRING });
  },
  tilt: c => part(c, "body")?.animate([{ transform: "none" }, { transform: "rotate(-7deg)", offset: .35 }, { transform: "rotate(-7deg)", offset: .7 }, { transform: "none" }],
    { duration: 1100, easing: "ease-in-out" }),
};

/** Plays a reaction to `event` (complete, failed, blocked, delegate, listen, receive). */
export function react(character, event) {
  if (character) { character.limaActiveAt = Date.now(); wake(character); }
  if (!character?.isConnected || !lively(character)) return;
  const pool = REACTIONS[event];
  if (!pool) return;
  const choices = pool.filter(name => name !== character.limaLastReaction);
  const name = (choices.length ? choices : pool)[Math.floor(Math.random() * (choices.length || pool.length))];
  character.limaLastReaction = name;
  try { PERFORM[name]?.(character); } catch {}
}

// The idle scheduler: one timer for the page, picking a resting mascot now and then.
const resting = new Set();
let idleTimer = 0;
function scheduleIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    for (const character of [...resting]) if (!character.isConnected) resting.delete(character);
    const candidates = [...resting].filter(character => lively(character) && ["idle", undefined, "complete"].includes(character.dataset.state));
    if (candidates.length) {
      const character = candidates[Math.floor(Math.random() * candidates.length)];
      const names = Object.keys(IDLES).filter(name => name !== character.limaLastIdle);
      const name = names[Math.floor(Math.random() * names.length)];
      character.limaLastIdle = name;
      try { IDLES[name](character); } catch {}
    }
    idleTimer = 0;
    if (resting.size) scheduleIdle();
  }, 30000 + Math.random() * 25000);
}

/** Gives a character its generated look and joins it to the idle moments. */
export function bringToLife(character, seed) {
  character.limaLook = generateMascot(seed);
  character.limaSeed = seed ?? "";
  paintLook(character);
  resting.add(character);
  if (!idleTimer) scheduleIdle();
  restTimer ??= setInterval(checkRest, 10_000);
}

/* Celebrations, for meaningful finished work only (companion.js decides):
 * Subtle is a short hop with sparks (about a second); Expressive adds a
 * burst of confetti (under two seconds). Drawn inside Pip's own art, so
 * nothing covers the page or takes clicks or focus. Off: none. */
let celebrations = "subtle";
export function setCelebrations(value) { if (["off", "subtle", "expressive"].includes(value)) celebrations = value; }

export function celebrate(character, level = "standard") {
  if (!character?.isConnected || celebrations === "off") return;
  character.limaActiveAt = Date.now();
  wake(character);
  if (!lively(character)) return;
  try {
    if (level === "major") { PERFORM.spin(character); setTimeout(() => character.isConnected && PERFORM.celebrate(character), 450); }
    else { IDLES.hop(character); PERFORM.celebrate(character); }
    // Large completions (several agents) and milestones get confetti at
    // either setting; Expressive adds it to every completion.
    if (level === "major" || level === "milestone" || celebrations === "expressive") {
      if (level === "milestone") PERFORM.heart(character);
      overlay(character, group => {
        for (let i = 0; i < (level === "milestone" ? 18 : level === "major" ? 14 : 9); i++) {
          const angle = (i / 9) * Math.PI * 2;
          group.append(svg("rect", { x: 50 + Math.cos(angle) * 30, y: 40 + Math.sin(angle) * 22, width: 4, height: 7, rx: 1,
            transform: `rotate(${i * 37} ${50 + Math.cos(angle) * 30} ${40 + Math.sin(angle) * 22})`,
            fill: i % 3 === 0 ? "var(--mascot-accent, var(--lima-secondary))" : i % 3 === 1 ? "var(--lima-fg)" : "var(--lima-muted, #999)" }));
        }
      }, [{ opacity: 0, transform: "scale(.5)" }, { opacity: 1, transform: "scale(1.1)", offset: .3 }, { opacity: 0, transform: "scale(1.35) translateY(-6px)" }], level === "milestone" ? 2000 : level === "major" ? 1800 : 1300);
    }
  } catch {}
}

/* Naps: an idle Pip grows drowsy (slow blinks) and then sleeps (eyes
 * closed, slow breathing at a low frame rate); any activity, a new task or
 * a reaction wakes it. Never while working or asking for attention, never
 * when animations are off; Reduce Motion keeps the expressions still.
 * The nap time is a setting (Settings → General → Appearance). */
let napMinutes = 5;
let lastActivity = Date.now();
const RESTFUL = new Set(["idle", undefined, "complete"]);
export function setNapMinutes(value) { napMinutes = Number.isFinite(value) ? value : 5; checkRest(); }

/** Wakes a character (or every one): a stretch when it was asleep. */
export function wake(character = null) {
  lastActivity = Date.now();
  for (const node of character ? [character] : resting) {
    const was = node.dataset.rest;
    if (!was) continue;
    delete node.dataset.rest;
    if (was === "sleeping" && lively(node)) {
      node.dataset.rest = "waking";
      setTimeout(() => { if (node.dataset.rest === "waking") delete node.dataset.rest; }, 700);
    }
  }
}

function checkRest() {
  const idle = Date.now() - lastActivity;
  for (const character of resting) {
    if (!character.isConnected) continue;
    const restful = RESTFUL.has(character.dataset.state) && character.dataset.personality !== "off" && napMinutes > 0 && !document.hidden;
    const since = Math.min(idle, Date.now() - (character.limaActiveAt ?? 0));
    const next = !restful ? null : since >= napMinutes * 60_000 ? "sleeping" : since >= Math.min(2, napMinutes * 0.4) * 60_000 ? "drowsy" : null;
    if (next) { if (character.dataset.rest !== next && character.dataset.rest !== "waking") character.dataset.rest = next; }
    else if (character.dataset.rest && character.dataset.rest !== "waking") delete character.dataset.rest;
  }
}
// Started by the first mascot on the page, so pages without Pip (the
// Notebook, Settings) never wake for it.
let restTimer = null;
for (const type of ["pointerdown", "keydown", "wheel"]) addEventListener(type, () => { if (Date.now() - lastActivity > 1000) wake(); }, { passive: true, capture: true });

addEventListener("pagehide", () => { clearTimeout(idleTimer); clearInterval(restTimer); }, { once: true });

/** Confetti from a point on the page (a ticked milestone): drawn above the
 * page for under two seconds, never taking clicks or focus. */
export function confetti(x, y, { count = 28 } = {}) {
  if (celebrations === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.limaPersonality === "off") return;
  const layer = document.createElement("div");
  layer.className = "lima-confetti";
  layer.setAttribute("aria-hidden", "true");
  document.body.append(layer);
  const colors = ["var(--lima-fg)", "var(--mascot-accent, #e0a100)", "#d0435f", "#2f8f4e", "#6586a6"];
  for (let i = 0; i < count; i++) {
    const piece = document.createElement("i");
    piece.style.left = `${x}px`;
    piece.style.top = `${y}px`;
    piece.style.background = colors[i % colors.length];
    layer.append(piece);
    const angle = Math.random() * Math.PI * 2, distance = 60 + Math.random() * 120;
    piece.animate([{ transform: "translate(0, 0) rotate(0)", opacity: 1 },
      { transform: `translate(${Math.cos(angle) * distance}px, ${Math.sin(angle) * distance - 40}px) rotate(${Math.random() * 540}deg)`, opacity: 1, offset: .6 },
      { transform: `translate(${Math.cos(angle) * distance * 1.1}px, ${Math.sin(angle) * distance + 60}px) rotate(${Math.random() * 720}deg)`, opacity: 0 }],
      { duration: 1400 + Math.random() * 400, easing: "cubic-bezier(.2, .7, .3, 1)", fill: "forwards" });
  }
  setTimeout(() => layer.remove(), 2000);
}
