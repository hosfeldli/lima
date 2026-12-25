// The Mac's Cookbook page on the phone (Cookbook/RecipePage.swift loads
// lima-module://lima/cookbook.html?view=cookbook&recipe=<id>). This does what
// the Mac's app.js does before it draws a page: the prefs, then the page. The
// page itself is cookbook.js, unchanged; window.lima is phone-bridge.js.
//
// What only a phone needs is here and in phone-cookbook.css, never in the
// Mac's files: light or dark as the phone is, the app told when Cook along
// starts and ends (so the screen stays on), and Cook along by touch: swipe
// left or tap the step for the next one, swipe right for the one before.
// Those send the Mac page's own keys (↩ and ⌫), so the step moves exactly as
// it does on the Mac.
import { loadPrefs } from "./shared/lib.js";
import { renderCookbook } from "./shared/cookbook.js";

const root = document.documentElement;

// Light or dark, as the phone is: theme.css reads lima-theme, as on the Mac.
const dark = matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => root.setAttribute("lima-theme", dark.matches ? "dark" : "light");
applyTheme();
dark.addEventListener("change", applyTheme);

// Cook along starts and ends: cookbook.js marks the page with data-cookbook-cooking.
const tell = message => window.webkit?.messageHandlers?.limaPage?.postMessage(message);
let cooking = false;
new MutationObserver(() => {
  const now = root.hasAttribute("data-cookbook-cooking");
  if (now !== cooking) { cooking = now; tell({ cooking }); }
}).observe(root, { attributes: true, attributeFilter: ["data-cookbook-cooking"] });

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

const app = document.getElementById("app");
loadPrefs()
  .then(() => renderCookbook(app))
  .then(() => tell({ ready: true }))
  .catch(error => {
    app.textContent = `This recipe didn't open: ${error?.message ?? error}`;
    tell({ failed: String(error?.message ?? error) });
  });
