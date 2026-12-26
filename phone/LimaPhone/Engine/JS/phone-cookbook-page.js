// The Mac's Cookbook page on the phone (Cookbook/RecipePage.swift loads
// lima-module://lima/cookbook.html?view=cookbook[&book=1][&recipe=<id>]). This
// does what the Mac's app.js does before it draws a page: the prefs, then the
// page. The page itself is cookbook.js, unchanged; window.lima is phone-bridge.js.
//
// What only a phone needs is here and in phone-cookbook.css, never in the
// Mac's files:
// - light or dark as the phone is;
// - the app told what's open (the contents, a chapter, search or a recipe,
//   and its title), and when Cook along starts and ends (so the screen stays on);
// - Cook along by touch: swipe left or tap the step for the next one, swipe
//   right for the one before. Those send the Mac page's own keys (↩ and ⌫),
//   so the step moves exactly as it does on the Mac;
// - with &book=1 (the Cookbook tab), the whole book one page at a time, turned
//   by hand: phone-cookbook-turn.js. A swipe across the page turns it, following
//   your finger; a tap on its outer edge turns it; a chapter, a recipe or
//   Contents turns to it.
import { loadPrefs } from "./shared/lib.js";
import { renderCookbook } from "./shared/cookbook.js";
import { bookTurns } from "./phone-cookbook-turn.js";

const root = document.documentElement;
const inBook = new URLSearchParams(location.search).has("book");
root.toggleAttribute("data-phone-book", inBook);

// Light or dark, as the phone is: theme.css reads lima-theme, as on the Mac.
const dark = matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => root.setAttribute("lima-theme", dark.matches ? "dark" : "light");
applyTheme();
dark.addEventListener("change", applyTheme);

const tell = message => window.webkit?.messageHandlers?.limaPage?.postMessage(message);
// A script error on the page reaches the app's log (debug builds print it).
addEventListener("error", event => tell({ error: String(event.message ?? event.error) }));
addEventListener("unhandledrejection", event => tell({ error: String(event.reason?.stack ?? event.reason) }));

// The page keeps its address on what's open (cookbook.js `address`, an
// about:lima address on the Mac). Here it's this page's own address, so a
// reload comes back to it, and it says which recipe is open.
let opened = null;
const replace = history.replaceState.bind(history);
history.replaceState = (state, title, url) => {
  const text = String(url ?? "");
  if (!text.startsWith("about:lima")) { try { replace(state, title, url); } catch {} return; }
  const query = new URLSearchParams(text.slice(text.indexOf("?") + 1));
  opened = query.get("recipe") || null;
  if (inBook) query.set("book", "1");
  try { replace(state, title, `cookbook.html?${query}`); } catch {}
  report();
};

// Cook along starts and ends: cookbook.js marks the page with data-cookbook-cooking.
let cooking = false;
new MutationObserver(() => {
  const now = root.hasAttribute("data-cookbook-cooking");
  if (now !== cooking) { cooking = now; tell({ cooking }); }
}).observe(root, { attributes: true, attributeFilter: ["data-cookbook-cooking"] });

// What's open, for the app's navigation bar: once a frame at most.
let said = "";
let reporting = false;
function report() {
  if (reporting) return;
  reporting = true;
  requestAnimationFrame(() => {
    reporting = false;
    const view = document.querySelector(".cookbook-book")?.dataset.view ?? "contents";
    const message = { view, recipe: view === "recipe" ? opened : null, title: document.title };
    const text = JSON.stringify(message);
    if (text !== said) { said = text; tell(message); }
  });
}

// Cook along by touch. "Which part first?" and buttons keep their own taps.
const press = key => document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
let start = null;
document.addEventListener("touchstart", event => {
  start = cooking && event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY, at: Date.now(), target: event.target } : null;
}, { passive: true });
document.addEventListener("touchend", event => {
  if (!start || !cooking) return;
  const touch = event.changedTouches[0];
  const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
  const from = start.target;
  start = null;
  if (from.closest?.("button, a, summary, input, textarea, select, .cookbook-timer")) return;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) press(dx < 0 ? "Enter" : "Backspace");
  else if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && from.closest?.(".cookbook-step[data-current]")) press("Enter");
}, { passive: true });

// Leaving the page (the app closing it) saves what's left to save, as a closed tab does on the Mac.
window.limaPhoneLeave = () => dispatchEvent(new Event("pagehide"));

/** The book, turned by hand (the Cookbook tab). */
function handTurns() {
  const book = document.querySelector(".cookbook-book");
  const pages = bookTurns({
    book,
    left: book.querySelector(".cookbook-left"),
    right: book.querySelector(".cookbook-right"),
    prev: document.querySelector(".cookbook-turn.prev"),
    next: document.querySelector(".cookbook-turn.next"),
    back: document.querySelector(".cookbook-back"),
  });
  new MutationObserver(report).observe(book, { attributes: true, attributeFilter: ["data-view", "data-side"] });

  // Taps the page handles itself, drawn as a turn: forward to a chapter,
  // a recipe or Cooking now.
  document.addEventListener("click", event => {
    if (!event.isTrusted || cooking) return;
    const target = event.target.closest?.(".cookbook-chapter, .cookbook-card, .cookbook-hit, .cookbook-now");
    if (target && !target.closest(".phone-leaf")) pages.follow(1);
  }, true);

  // A swipe across the page, or a tap on its outer edge.
  const EDGE = 0.16;
  const SKIP = "input, textarea, select, [contenteditable], .cookbook-bar, details[open] .cookbook-picker";
  const CONTROL = "button, a, label, summary, input, textarea, select, [role='option'], .cookbook-tools";
  let hand = null;
  // A touch's moves and end go to the node it started on, even once a turn
  // has redrawn the page and taken that node out, so they're heard there.
  const listen = (node, on) => {
    const options = { passive: false };
    for (const [type, handler] of [["touchmove", move], ["touchend", release], ["touchcancel", release]]) node[on](type, handler, options);
  };
  document.addEventListener("touchstart", event => {
    if (hand) listen(hand.target, "removeEventListener");
    hand = null;
    if (cooking || event.touches.length !== 1) return;
    const target = event.target;
    // Selecting text, or a field: the page keeps the touch.
    if (target.closest?.(SKIP) || !(getSelection()?.isCollapsed ?? true)) return;
    const touch = event.touches[0];
    hand = { x: touch.clientX, y: touch.clientY, at: event.timeStamp, target, axis: null, turn: null, points: [] };
    listen(target, "addEventListener");
  }, { passive: true });
  function move(event) {
    if (!hand) return;
    const touch = event.touches[0];
    const dx = touch.clientX - hand.x, dy = touch.clientY - hand.y;
    if (!hand.axis) {
      if (Math.hypot(dx, dy) < 10) return;
      // A long press first is selecting text; mostly up or down is scrolling.
      if (event.timeStamp - hand.at > 500 || Math.abs(dx) < Math.abs(dy) * 1.2) { listen(hand.target, "removeEventListener"); hand = null; return; }
      hand.axis = "x";
      hand.direction = dx < 0 ? 1 : -1;
      hand.width = book.clientWidth || 1;
      hand.turn = pages.drag(hand.direction);
    }
    event.preventDefault();
    hand.points.push({ x: touch.clientX, at: event.timeStamp });
    if (hand.points.length > 6) hand.points.shift();
    hand.turn.move(Math.max(0, -hand.direction * dx) / hand.width * 1.15);
  }
  function release(event) {
    const was = hand;
    hand = null;
    if (!was) return;
    listen(was.target, "removeEventListener");
    if (was.turn) {
      // The finger's speed over its last moves, toward the turn's end (px/ms).
      const points = was.points;
      const first = points.find(point => event.timeStamp - point.at < 120) ?? points[0];
      const last = points.at(-1);
      const speed = first && last && last.at > first.at ? -was.direction * (last.x - first.x) / (last.at - first.at) : 0;
      was.turn.end(event.type === "touchcancel" ? -1 : speed);
      return;
    }
    if (event.type !== "touchend" || event.timeStamp - was.at > 350 || was.target.closest?.(CONTROL)) return;
    const touch = event.changedTouches[0];
    if (Math.hypot(touch.clientX - was.x, touch.clientY - was.y) > 10) return;
    const box = book.getBoundingClientRect();
    const at = (touch.clientX - box.left) / box.width;
    if (at > 1 - EDGE) pages.turn(1);
    else if (at < EDGE) pages.turn(-1);
  }

  // What the app asks for: back to the contents, and a recipe from a link or Search.
  window.limaPhoneBook = Object.freeze({
    back() {
      const search = document.querySelector(".cookbook-search");
      if (book.dataset.view === "search") {
        // Out of the search, as its esc does on the Mac.
        pages.follow(-1);
        search.value = "";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
      pages.back();
    },
    /** Opens a recipe as a turn to its page: its card if it's on this page,
     * else its search result. False if neither finds it (the app then loads it). */
    open(id) {
      if (cooking) return false;
      if (book.dataset.view === "recipe" && opened === id) return true;
      const card = [...book.querySelectorAll(".cookbook-page:not(.phone-leaf) [data-recipe]")].find(node => node.dataset.recipe === id && node.checkVisibility?.() !== false);
      if (card) { pages.follow(1); card.click(); return true; }
      return false;
    },
  });
}

const app = document.getElementById("app");
loadPrefs()
  .then(() => renderCookbook(app))
  .then(() => {
    if (inBook) handTurns();
    report();
    tell({ ready: true });
  })
  .catch(error => {
    app.textContent = `This recipe didn't open: ${error?.message ?? error}`;
    tell({ failed: String(error?.message ?? error) });
  });
