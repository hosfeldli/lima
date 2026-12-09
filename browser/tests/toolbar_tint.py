#!/usr/bin/env python3
"""The toolbar takes on the colour at the top of the page (LimaWebSurface).

Serves a page with a theme-color (and a dark-mode one), a page whose sticky
header changes colour as it scrolls, a plain white page, a busy gradient, a
top-to-bottom gradient, a picture whose top is one colour, a header that
changes colour by class without scrolling and one with a thin accent line
above it, then checks the toolbar's colour, its text contrast, the fade, the
cached colour on a tab switch, that a passing picture doesn't flicker it,
that a colour found while scrolling shows with the same frame (no fade, no
blur), and the setting. Pass a folder as the second argument
to keep screenshots in light and dark mode.

Round 8 (A3): the toolbar reads the page's top pixels as painted, not the
page's styles. A survey of 42 real sites found 15 where the toolbar didn't
match; each kind is a fixture here, and each failed before the fix:
- /themelie: a theme-color (meant for phones) that isn't what's at the top
  (python.org, react.dev, The Economist, Tesla, NASA, Reddit, BBC, Guardian);
- /frosted: a translucent, blurred header over the page (apple.com);
- /hidden-dark: a dark element the styles find at the top but that isn't
  painted (youtube.com's masthead before its theme loads);
- /dialog: a consent dialog over a dimmed page (youtube.com): neutral;
- /frame: a frame from another site across the top;
- /offwhite in Lima's dark look: a near-white page (notion.com, MDN) tints
  instead of sitting under a dark toolbar.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import base64
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

PAGES = {
    "/theme": """<!doctype html><meta charset="utf-8"><title>Theme colour</title>
<meta name="theme-color" content="#0b3d91" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#1a73e8">
<style>header{background:#1a73e8} @media (prefers-color-scheme: dark){header{background:#0b3d91}}</style>
<body style="margin:0;font:16px system-ui"><header style="color:white;padding:18px 24px">Theme colour</header>
<p style="padding:24px">A page that names its colour.</p>""",
    "/sticky": """<!doctype html><meta charset="utf-8"><title>Sticky header</title>
<style>body{margin:0;font:16px system-ui} header{position:sticky;top:0;height:56px;background:#2e7d32;color:white;
display:flex;align-items:center;padding:0 24px} header.scrolled{background:#0b2545} main{height:4000px;padding:24px}</style>
<header>Sticky header</header><main>Scroll me.</main>
<script>addEventListener("scroll", () => document.querySelector("header").classList.toggle("scrolled", scrollY > 200));</script>""",
    "/plain": """<!doctype html><meta charset="utf-8"><title>Plain</title><body style="font:16px system-ui">A plain white page.""",
    "/gradient": """<!doctype html><meta charset="utf-8"><title>Gradient</title><body style="margin:0">
<div style="height:200px;background:linear-gradient(90deg,#ff512f,#dd2476)"></div>""",
    "/vgradient": """<!doctype html><meta charset="utf-8"><title>Vertical gradient</title><body style="margin:0">
<header style="height:220px;background:linear-gradient(#1b5e20,#a5d6a7)"></header><main style="height:3000px"></main>""",
    "/picture": """<!doctype html><meta charset="utf-8"><title>Picture</title><body style="margin:0">
<img style="display:block;width:100%;height:240px" alt=""
 src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='240'%3E%3Crect width='400' height='60' fill='%236a1b9a'/%3E%3Ccircle cx='200' cy='160' r='70' fill='%23ffb300'/%3E%3C/svg%3E">
<main style="height:3000px"></main>""",
    "/switch": """<!doctype html><meta charset="utf-8"><title>Theme switch</title>
<style>body{margin:0;font:16px system-ui} header{height:56px;background:#00695c;color:white} .night header{background:#263238}</style>
<header>App</header><p>Switches its theme by itself.</p>
<script>setTimeout(() => document.documentElement.classList.add("night"), 1200);</script>""",
    "/accent": """<!doctype html><meta charset="utf-8"><title>Accent line</title><body style="margin:0">
<div style="height:3px;background:#ff1744"></div><header style="height:56px;background:#283593"></header>""",
    "/passing": """<!doctype html><meta charset="utf-8"><title>Passing picture</title>
<style>body{margin:0} header{position:sticky;top:0;height:56px;background:#4e342e} .photo{height:300px;
background:linear-gradient(90deg,#ff512f,#dd2476,#1e88e5)}</style>
<div class="photo"></div><header>Header</header><main style="height:4000px"></main>""",
    "/themelie": """<!doctype html><meta charset="utf-8"><title>Theme colour for phones</title>
<meta name="theme-color" content="#e3120b">
<body style="margin:0;font:16px system-ui"><header style="height:64px;background:#283593;color:white">Not red at all</header><main style="height:2000px"></main>""",
    "/frosted": """<!doctype html><meta charset="utf-8"><title>Frosted header</title>
<style>body{margin:0;background:#808080} nav{position:fixed;top:0;left:0;right:0;height:48px;background:rgba(22,22,23,.8);
backdrop-filter:saturate(180%) blur(20px)} main{height:3000px}</style><nav></nav><main></main>""",
    "/hidden-dark": """<!doctype html><meta charset="utf-8"><title>Hidden dark header</title>
<style>body{margin:0;background:#fff} #masthead{position:fixed;top:0;left:0;right:0;height:56px;background:#0f0f0f;clip-path:inset(0 0 100% 0)}</style>
<div id="masthead"></div><main style="height:2000px"></main>""",
    "/dialog": """<!doctype html><meta charset="utf-8"><title>Consent</title>
<style>body{margin:0;background:#fff} .scrim{position:fixed;inset:0;background:rgba(0,0,0,.5)}
.dialog{position:fixed;top:0;left:30%;right:30%;height:400px;background:#fff}</style>
<header style="height:56px;background:#fff">Site</header><div class="scrim"></div><div class="dialog">Before you continue</div>""",
    "/frame": """<!doctype html><meta charset="utf-8"><title>Frame at the top</title><body style="margin:0">
<iframe src="FRAME_ORIGIN/teal" style="display:block;border:0;width:100%;height:80px"></iframe><main style="height:2000px"></main>""",
    "/teal": """<!doctype html><meta charset="utf-8"><body style="margin:0;background:#00695c">""",
    "/offwhite": """<!doctype html><meta charset="utf-8"><title>Off-white</title><body style="margin:0;background:#f6f5f4;font:16px system-ui">A near-white page.""",
}


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGES.get(self.path.split("?")[0], "").replace("FRAME_ORIGIN", f"http://localhost:{self.server.server_address[1]}").encode()
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = """
const done = arguments[arguments.length - 1];
const { LimaWebSurface } = ChromeUtils.importESModule("resource://lima/LimaWebSurface.sys.mjs");
const { contrast } = ChromeUtils.importESModule("resource://lima-ui/web-surface.sys.mjs");
const root = document.documentElement;
const wrapper = document.getElementById("zen-appcontent-navbar-wrapper");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const parse = text => { const c = InspectorUtils.colorToRGBA(text); return { r: c.r, g: c.g, b: c.b, a: c.a }; };
const over = (top, bottom) => ({ r: Math.round(top.r * top.a + bottom.r * (1 - top.a)), g: Math.round(top.g * top.a + bottom.g * (1 - top.a)),
  b: Math.round(top.b * top.a + bottom.b * (1 - top.a)), a: 1 });
async function waitFor(check, message) {
  for (let i = 0; i < 100; i++) { const value = check(); if (value) return value; await sleep(50); }
  throw new Error(message + " " + JSON.stringify(state()));
}
function state() {
  const style = getComputedStyle(wrapper);
  const bg = parse(style.backgroundColor);
  const ink = root.style.getPropertyValue("--lima-tint-ink");
  const field = root.style.getPropertyValue("--lima-tint-field");
  const fieldColor = field ? over(parse(field), bg) : null;
  return { tint: root.getAttribute("lima-tint"), background: style.backgroundColor, ink, field,
    textContrast: ink ? +contrast(parse(ink), bg).toFixed(2) : null,
    fieldContrast: ink ? +contrast(parse(ink), fieldColor).toFixed(2) : null,
    transition: style.transitionDuration, current: LimaWebSurface.current(window) };
}
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""

TINTED = COMMON + """
const [expected] = arguments;
const near = (text, want) => { const a = parse(text), b = parse(want);
  return Math.abs(a.r - b.r) <= 3 && Math.abs(a.g - b.g) <= 3 && Math.abs(a.b - b.b) <= 3; };
run(async () => {
  // Near the expected colour (compositing rounds), and done fading to it.
  await waitFor(() => { const now = state(); return near(now.background, expected) && now.tint && now.background === now.current?.colors?.background; },
    "Expected the toolbar to turn " + expected);
  // A colour found while scrolling shows at once; other changes fade.
  await waitFor(() => !root.hasAttribute("lima-tint-instant"), "The toolbar stayed without its fade");
  const now = state();
  if (now.textContrast < 4.5 || now.fieldContrast < 4.5) throw new Error("Toolbar text below 4.5:1 " + JSON.stringify(now));
  if (!now.transition.split(",").some(part => part.trim() === "0.15s")) throw new Error("No 150 ms fade (round 8 D3) " + now.transition);
  return now;
});
"""

NEUTRAL = COMMON + """
run(async () => {
  await sleep(400);
  await waitFor(() => !root.hasAttribute("lima-tint") && LimaWebSurface.current(window), "Expected the neutral toolbar");
  return state();
});
"""

TAB_SWITCH = COMMON + """
const [first, second, firstColor] = arguments;
run(async () => {
  const original = gBrowser.selectedTab;
  const opened = [];
  for (const url of [first, second]) {
    const tab = gBrowser.addTrustedTab(url);
    gBrowser.selectedTab = tab;
    opened.push(tab);
    await waitFor(() => LimaWebSurface.current(window)?.colors, "Tab did not report a colour: " + url);
  }
  // Back to the first tab: its cached colour shows at once, with no neutral flash.
  const seen = [];
  const observer = new MutationObserver(() => seen.push(root.getAttribute("lima-tint")));
  observer.observe(root, { attributes: true, attributeFilter: ["lima-tint"] });
  gBrowser.selectedTab = opened[0];
  const immediate = root.style.getPropertyValue("--lima-tint-background");
  const instant = root.hasAttribute("lima-tint-instant");
  await sleep(300);
  observer.disconnect();
  gBrowser.selectedTab = original;
  for (const tab of opened) gBrowser.removeTab(tab);
  if (immediate !== firstColor || !instant || seen.includes(null)) {
    throw new Error("Tab switch flickered " + JSON.stringify({ immediate, instant, seen }));
  }
  return { immediate, seen };
});
"""

NO_FLICKER = COMMON + """
// Scrolling a picture past the top for a moment keeps the toolbar's colour:
// it never turns neutral in between.
const [settle] = arguments;
run(async () => {
  const seen = [];
  const observer = new MutationObserver(() => seen.push(root.getAttribute("lima-tint")));
  observer.observe(root, { attributes: true, attributeFilter: ["lima-tint"] });
  await sleep(settle);
  observer.disconnect();
  if (seen.includes(null)) throw new Error("The toolbar flickered to neutral " + JSON.stringify(seen));
  return { seen, now: state().background };
});
"""

SCROLL_LIVE = COMMON + """
// While the page scrolls, the toolbar takes each colour with the same frame
// (no fade behind the page), solid (no blur), and stays readable.
const [expected] = arguments;
run(async () => {
  const seen = [];
  const observer = new MutationObserver(() => seen.push({ background: root.style.getPropertyValue("--lima-tint-background"),
    instant: root.hasAttribute("lima-tint-instant") }));
  observer.observe(root, { attributes: true, attributeFilter: ["style"] });
  await waitFor(() => state().background === expected, "Expected the toolbar to follow the scroll to " + expected);
  observer.disconnect();
  const change = seen.find(entry => entry.background === expected);
  if (!change?.instant) throw new Error("The colour faded in behind the scroll " + JSON.stringify(seen));
  const blur = [wrapper, document.getElementById("nav-bar"), document.getElementById("urlbar-background")]
    .map(node => node && getComputedStyle(node).backdropFilter).filter(value => value && value !== "none");
  if (blur.length) throw new Error("The toolbar blurs the page " + JSON.stringify(blur));
  const now = state();
  if (now.textContrast < 4.5) throw new Error("Toolbar text below 4.5:1 " + JSON.stringify(now));
  return { ...now, change };
});
"""

STATS = COMMON + """
run(async () => LimaWebSurface.stats(gBrowser.selectedBrowser));
"""

SETTING = COMMON + """
run(async () => {
  Services.prefs.setBoolPref("lima.toolbar.tint", false);
  await waitFor(() => !root.hasAttribute("lima-tint"), "The setting didn't turn the tint off");
  Services.prefs.clearUserPref("lima.toolbar.tint");
  await waitFor(() => root.hasAttribute("lima-tint"), "The setting didn't turn the tint back on");
  return state();
});
"""


def navigate(lima, url):
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:Navigate", {"url": url})


def content(lima, script):
    lima.send("Marionette:SetContext", {"value": "content"})
    return lima.send("WebDriver:ExecuteScript", {"script": script, "args": []})["value"]


def screenshot(lima, folder, name):
    if not folder:
        return
    lima.send("Marionette:SetContext", {"value": "chrome"})
    data = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
    path = Path(folder) / f"{name}.png"
    path.write_bytes(base64.b64decode(data))
    print("screenshot", path)


def check(result, label):
    if isinstance(result, dict) and result.get("error"):
        raise RuntimeError(f"{label}: {result['error']}")
    return result


def main(app, shots=None):
    if shots:
        Path(shots).mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="lima-tint-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{server.server_address[1]}"
            results = {}
            try:
                lima.start()
                # Light first, whatever this Mac's appearance is.
                lima.run('const done = arguments[arguments.length - 1]; Services.prefs.setStringPref("lima.theme", "light");'
                         'Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", 1); done(true);')
                navigate(lima, f"{base}/plain")
                results["plain"] = check(run_script(lima.send, "chrome", NEUTRAL), "plain page")
                screenshot(lima, shots, "tint-plain-light")
                navigate(lima, f"{base}/gradient")
                results["gradient"] = check(run_script(lima.send, "chrome", NEUTRAL), "gradient page")
                navigate(lima, f"{base}/vgradient")
                results["vgradient"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(27, 94, 32)"]), "top-to-bottom gradient")
                screenshot(lima, shots, "tint-gradient-light")
                navigate(lima, f"{base}/picture")
                results["picture"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(106, 27, 154)"]), "picture with a one-colour top")
                screenshot(lima, shots, "tint-picture-light")
                navigate(lima, f"{base}/switch")
                results["switchBefore"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(0, 105, 92)"]), "header before its theme switch")
                results["switchAfter"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(38, 50, 56)"]), "header after its theme switch")
                navigate(lima, f"{base}/accent")
                results["accent"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(40, 53, 147)"]), "header under a thin accent line")
                navigate(lima, f"{base}/passing")
                content(lima, "window.scrollTo(0, 400);")
                results["passingStart"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(78, 52, 46)"]), "sticky header over a page")
                content(lima, "window.scrollTo(0, 100); setTimeout(() => window.scrollTo(0, 400), 120);")
                results["passing"] = check(run_script(lima.send, "chrome", NO_FLICKER, [700]), "a picture scrolling past")
                navigate(lima, f"{base}/themelie")
                results["themeLie"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(40, 53, 147)"]), "a theme-color that isn't the top")
                navigate(lima, f"{base}/frosted")
                results["frosted"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(43, 43, 44)"]), "a translucent blurred header")
                screenshot(lima, shots, "tint-frosted-light")
                navigate(lima, f"{base}/dialog")
                results["dialog"] = check(run_script(lima.send, "chrome", NEUTRAL), "a dialog over a dimmed page")
                navigate(lima, f"{base}/frame")
                results["frame"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(0, 105, 92)"]), "a frame from another site at the top")
                navigate(lima, f"{base}/hidden-dark")
                results["hiddenDark"] = check(run_script(lima.send, "chrome", NEUTRAL), "a dark header that isn't painted")
                navigate(lima, f"{base}/theme")
                results["theme"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(26, 115, 232)"]), "theme-color")
                screenshot(lima, shots, "tint-theme-color-light")
                navigate(lima, f"{base}/sticky")
                results["sticky"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(46, 125, 50)"]), "sticky header")
                screenshot(lima, shots, "tint-sticky-top")
                # The scroll starts once the chrome is watching the toolbar.
                content(lima, "setTimeout(() => window.scrollTo(0, 800), 400);")
                results["scrolled"] = check(run_script(lima.send, "chrome", SCROLL_LIVE, ["rgb(11, 37, 69)"]), "sticky header, followed as it scrolls")
                results["stats"] = run_script(lima.send, "chrome", STATS)
                screenshot(lima, shots, "tint-sticky-scrolled")
                content(lima, "window.scrollTo(0, 0);")
                results["scrolledBack"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(46, 125, 50)"]), "back at the top")
                results["setting"] = check(run_script(lima.send, "chrome", SETTING), "setting")
                results["tabSwitch"] = check(run_script(lima.send, "chrome", TAB_SWITCH, [f"{base}/theme", f"{base}/sticky", "rgb(26, 115, 232)"]), "tab switch")
                # Dark mode: Lima's dark chrome, and the page's dark theme-color.
                lima.run('const done = arguments[arguments.length - 1]; Services.prefs.setStringPref("lima.theme", "dark");'
                         'Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", 0); done(true);')
                navigate(lima, f"{base}/theme?dark")
                results["themeDark"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(11, 61, 145)"]), "dark theme-color")
                screenshot(lima, shots, "tint-theme-color-dark")
                navigate(lima, f"{base}/sticky?dark")
                results["stickyDark"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(46, 125, 50)"]), "sticky header, dark")
                screenshot(lima, shots, "tint-sticky-dark")
                navigate(lima, f"{base}/offwhite?dark")
                results["offwhiteDark"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(246, 245, 244)"]), "a near-white page under Lima's dark look")
                navigate(lima, f"{base}/hidden-dark?dark")
                results["hiddenDarkDark"] = check(run_script(lima.send, "chrome", TINTED, ["rgb(255, 255, 255)"]), "a white page whose dark header isn't painted, dark look")
                navigate(lima, f"{base}/plain?dark")
                screenshot(lima, shots, "tint-plain-dark")
                print(json.dumps(results, indent=2))
            except Exception:
                log = Path(folder) / "browser.log"
                if log.exists():
                    print(log.read_text(errors="replace")[-6000:], file=sys.stderr)
                raise
            finally:
                server.shutdown()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
