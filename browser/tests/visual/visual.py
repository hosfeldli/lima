#!/usr/bin/env python3
"""Screenshot checks for Lima's own screens, in light and dark.

  python3 browser/tests/visual/visual.py build/Lima.app            # compare with the saved images
  python3 browser/tests/visual/visual.py build/Lima.app --update   # save new images after a deliberate change

Each scene sets up fixture content in a fresh headless profile, hides what
changes from run to run (Pip's seeded looks, dates, animation), and captures
the window. A scene fails when more than 0.4% of its pixels differ noticeably
from browser/tests/visual/golden/<scene>-<theme>.png; the differences are
written to build/visual-diff/ in red. Run it before a release (see
docs/RELEASING.md). Saved images belong to one macOS version and font set, so
update them on the Mac that releases.
"""
import base64, html, http.server, json, os, socket, struct, subprocess, sys, tempfile, threading, time
from urllib.parse import parse_qs, urlsplit


class Page(http.server.BaseHTTPRequestHandler):
    """Fixture pages on loopback, titled by their `t` parameter, so the
    sidebar looks the same on every run and needs no network."""
    def do_GET(self):
        title = parse_qs(urlsplit(self.path).query).get("t", ["Page"])[0]
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(f"<!doctype html><title>{html.escape(title)}</title><p>{html.escape(title)}</p>".encode())

    def log_message(self, *_):
        pass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
GOLDEN = Path(__file__).resolve().parent / "golden"
DIFFS = ROOT / "build" / "visual-diff"
sys.path.insert(0, str(ROOT / "browser" / "scripts"))
from source_smoke import read_packet  # noqa: E402

TOLERANCE = 0.004      # share of pixels allowed to differ
PIXEL_DELTA = 48       # summed RGB difference that counts as a change

STEADY = """
*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }
.companion, .lima-sidebar-pip, time, .page-date, .note-date, .activity-time, .whats-new-confetti, .relative-time,
[data-relative-time], .update-checked, .workspace-meta code, .recipe-ready, .lima-sp-facts, .lima-s-when, .lima-sp-figure > canvas,
#lima-search-spinner { visibility: hidden !important; }
"""

FIXTURE = r"""
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const wait = ms => new Promise(r => win.setTimeout(r, ms));
win.gZenCompactModeManager.preference = false;
const note = await LimaBridge.request("notes.create", { title: "Brunch", markdown:
  "Plan for {{guests := 6 in 1..12}} guests, vegan {{vegan := no}}, size {{size := medium in small=0.8, medium=1, large=1.3}}.\n\n" +
  "Budget {{budget := 180}}: {{each = budget / guests as $}} each.\n\n| Item | Cost |\n| --- | --- |\n| Flour | 4.50 |\n| Berries | 12.25 |\n\n" +
  "Total {{cost_sum as $}}.\n\n- [x] Buy flour\n- [ ] Prep batter\n\nProgress {{done / tasks * 100 as %}}." });
// What's New reads this release's notes; a fixed set stands in for them here.
const original = LimaBridge.request.bind(LimaBridge);
LimaBridge.request = async (method, params) => method === "update.status"
  ? { ...(await original(method, params)), currentVersion: "5.0.99", releaseNotes:
      "## Smaller updates\n\n- Updates download only what changed\n\n## Notes scripting\n\n- Sliders, switches and choices\n\n## Fix the sidebar gap" }
  : original(method, params);
for (const folder of win.document.querySelectorAll("zen-folder[lima-workspace]")) folder.collapsed = false;
// The sidebar Lima 6 organizes: a folder with a rule, a temporary group, and
// a duplicate for Review Cleanup to find.
const space = win.gZenWorkspaces.activeWorkspace;
const system = Services.scriptSecurityManager.getSystemPrincipal();
const page = (url, title) => {
  const tab = win.gBrowser.addTab(url, { triggeringPrincipal: system, inBackground: true, createLazyBrowser: true, lazyTabTitle: title });
  tab.setAttribute("zen-workspace-id", space);
  win.gBrowser._setTabLabel(tab, title, { _zenChangeLabelFlag: true });
  return tab;
};
const at = (path, title) => `{{PAGES}}/${path}?t=${encodeURIComponent(title)}`;
const reading = win.gZenFolders.createFolder([page(at("swift", "The Swift Programming Language"), "The Swift Programming Language"),
  page(at("hig", "Human Interface Guidelines"), "Human Interface Guidelines")], { label: "Reading", workspaceId: space });
Services.prefs.setStringPref("lima.folders.rules", JSON.stringify([[reading.id, { domain: "", address: "", title: "swift" }]]));
const dev = [page(at("browser", "lima/browser: A Mac browser"), "lima/browser: A Mac browser"), page(at("notes", "lima/notes: Issues"), "lima/notes: Issues")];
win.gBrowser.addTabGroup(dev, { label: "Development", color: "gray", insertBefore: dev[0] }).setAttribute("lima-automatic-group", "Development");
page(`${at("story", "A long read about browsers")}&utm_source=feed`, "A long read about browsers");
page(at("story", "A long read about browsers"), "A long read about browsers");
// A saved recipe, read from a fixture page by Lima's own recipe reader.
const { detectRecipe } = ChromeUtils.importESModule("resource://lima/ui/recipe-detect.sys.mjs");
const { recipeMarkdown } = ChromeUtils.importESModule("resource://lima/ui/recipe.sys.mjs");
const recipePage = new win.DOMParser().parseFromString(await IOUtils.readUTF8("{{RECIPES}}/wprm-yoast-graph.html"), "text/html");
const recipe = detectRecipe(recipePage, { url: "https://weeknightskillet.example/tuscan-chicken-pasta/" });
recipe.image = `lima-attachment:${(await LimaBridge.request("notes.image.add", { source: "{{RECIPES}}/hero.jpg", alt: recipe.title })).id}`;
const recipeNote = await LimaBridge.request("notes.create", { title: recipe.title, markdown: recipeMarkdown(recipe) });
// The Cookbook: recipes from the fixture pages, saved on a fixed day, and
// the recipe notes already moved (so no toast shows).
Services.prefs.setStringPref("lima.cookbook.migrated", "done");
const { recordFromRecipe } = ChromeUtils.importESModule("resource://lima/ui/cookbook.sys.mjs");
const book = {};
let day = Date.UTC(2026, 11, 1);
for (const name of ["wprm-yoast-graph.html", "microdata-classic.html", "plugin-markup-only.html", "blog-no-schema.html", "rdfa-lite.html",
  "sections/headings-per-part.html", "sections/tasty-groups.html"]) {
  const doc = new win.DOMParser().parseFromString(await IOUtils.readUTF8(`{{RECIPES}}/${name}`), "text/html");
  const read = detectRecipe(doc, { url: `https://recipes.example/${name}` });
  read.image = "";
  const id = name.replace(/\W+/g, "-").replace(/-html$/, "");
  const record = { ...recordFromRecipe(read, { id, now: day }), updatedAt: day };
  if (name === "microdata-classic.html") Object.assign(record, { cookedAt: day, note: "Two bananas is plenty. Walnuts on top." });
  await LimaBridge.request("cookbook.put", { recipe: record });
  book[id] = true;
  day += 86400000;
}
// Files for the editor scenes: code, and a CSV table.
const files = PathUtils.join(PathUtils.tempDir, `lima-visual-files-${Date.now()}`);
await IOUtils.makeDirectory(files);
const code = PathUtils.join(files, "server.py"), sheet = PathUtils.join(files, "budget.csv");
await IOUtils.writeUTF8(code, "#!/usr/bin/env python3\n# A tiny server for the visual check.\nimport http.server\n\nPORT = 8080\n\n" +
  "class Handler(http.server.BaseHTTPRequestHandler):\n    def do_GET(self):\n        self.send_response(200)\n        self.end_headers()\n" +
  "        self.wfile.write(b\"Hello from Lima\")\n\nif __name__ == \"__main__\":\n    http.server.HTTPServer((\"\", PORT), Handler).serve_forever()\n");
await IOUtils.writeUTF8(sheet, "Item,Category,Cost\nRent,Home,1200\nGroceries,Food,310.50\nBike repair,Transport,45\n\"Coffee, beans\",Food,18\n");
win.__visual = { note: note.id, recipe: recipeNote.id, cookbookRecipe: "microdata-classic", cookbookCook: "plugin-markup-only",
  code: encodeURIComponent(code), sheet: encodeURIComponent(sheet) };
await wait(1500);
return JSON.stringify(win.__visual);
"""

SCENES = {
    "note": "about:lima?note={note}",
    "whats-new": "about:lima?view=whats-new",
    "notes-help": "about:lima?view=notes-help",
    "settings-data": "about:lima?view=integrations&section=data",
    "settings-help": "about:lima?view=integrations&section=help",
    "cleanup": "about:lima?view=cleanup",
    "welcome": "about:lima?view=welcome",
    "import": "about:lima?view=import",
    "design-system": "about:lima?page=design",
    # The editors; their tabs close after, so the sidebar stays as it was.
    "code-editor": "about:lima?view=document&path={code}",
    "csv-editor": "about:lima?view=document&path={sheet}",
    # Last, so its tab doesn't change the sidebar in the screens above.
    "recipe": "about:lima?note={recipe}",
    # The Cookbook: the contents, a recipe, and Cook along (its timer idle).
    "cookbook": "about:lima?view=cookbook",
    "cookbook-recipe": "about:lima?view=cookbook&recipe={cookbookRecipe}",
    "cookbook-cook": "about:lima?view=cookbook&recipe={cookbookCook}&cook=1",
    # Firefox's pages as Lima's (LimaFirefoxPages): a site that refuses the
    # connection, one that doesn't exist, and the new tab.
    "error-network": "http://127.0.0.1:{closed}/",
    "error-dns": "https://lima-visual.invalid/",
    "newtab": "about:newtab",
}

# Scenes whose tab closes once it's captured.
TRANSIENT = {"code-editor", "csv-editor"}


def bmp_pixels(png: Path):
    """RGB rows of a PNG, read through sips' uncompressed BMP (no Python image library needed)."""
    bmp = png.with_suffix(".bmp")
    subprocess.run(["sips", "-s", "format", "bmp", str(png), "--out", str(bmp)], check=True, capture_output=True)
    data = bmp.read_bytes()
    bmp.unlink()
    offset, = struct.unpack_from("<I", data, 10)
    width, height = struct.unpack_from("<ii", data, 18)
    bits, = struct.unpack_from("<H", data, 28)
    step = bits // 8
    stride = (width * step + 3) & ~3
    return width, abs(height), step, stride, memoryview(data)[offset:]


def compare(actual: Path, golden: Path, diff_out: Path) -> float:
    w1, h1, s1, r1, a = bmp_pixels(actual)
    w2, h2, s2, r2, b = bmp_pixels(golden)
    if (w1, h1) != (w2, h2):
        return 1.0
    changed = 0
    marks = bytearray(w1 * h1 * 3)
    for y in range(h1):
        ra, rb = a[y * r1:y * r1 + w1 * s1], b[y * r2:y * r2 + w2 * s2]
        if ra == rb:
            continue
        for x in range(w1):
            i, j = x * s1, x * s2
            if abs(ra[i] - rb[j]) + abs(ra[i + 1] - rb[j + 1]) + abs(ra[i + 2] - rb[j + 2]) > PIXEL_DELTA:
                changed += 1
                k = ((h1 - 1 - y) * w1 + x) * 3
                marks[k:k + 3] = b"\xff\x00\x00"
    share = changed / (w1 * h1)
    if share > TOLERANCE:
        diff_out.parent.mkdir(parents=True, exist_ok=True)
        ppm = diff_out.with_suffix(".ppm")
        ppm.write_bytes(b"P6 %d %d 255\n" % (w1, h1) + bytes(marks))
        subprocess.run(["sips", "-s", "format", "png", str(ppm), "--out", str(diff_out)], capture_output=True)
        ppm.unlink()
    return share


def capture(app: Path, theme: str, out: Path):
    with tempfile.TemporaryDirectory(prefix="lima-visual-", dir="/tmp") as temp:
        root = Path(temp)
        profile = root / "p"
        profile.mkdir()
        key = root / "key"
        key.write_bytes(os.urandom(32))
        key.chmod(0o600)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        (profile / "user.js").write_text("\n".join([
            f'user_pref("marionette.port", {port});', 'user_pref("lima.onboarding.done", true);',
            'user_pref("lima.welcome.finished", true);', 'user_pref("ui.prefersReducedMotion", 1);',
            f'user_pref("lima.theme", "{theme}");', 'user_pref("lima.personality", "off");']) + "\n")
        env = dict(os.environ, MOZ_HEADLESS="1", MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", LIMA_DATA_DIR=str(root / "rt"),
                   LIMA_KEY_FILE=str(key), LIMA_WORKSPACES_ROOT=str(root / "ws"), TZ="UTC",
                   LIMA_IMPORT_HOME=str(ROOT / "browser/tests/fixtures/import/home"))
        log = open(root / "log", "w+b")
        proc = subprocess.Popen([app / "Contents/MacOS/lima", "-profile", profile, "-no-remote", "-headless", "--marionette"],
                                env=env, stdout=log, stderr=log)
        try:
            for _ in range(160):
                try:
                    conn = socket.create_connection(("127.0.0.1", port), timeout=1)
                    break
                except OSError:
                    time.sleep(0.25)
            conn.settimeout(120)
            stream = conn.makefile("rb")
            read_packet(stream)
            counter = [0]

            def send(method, params):
                counter[0] += 1
                payload = json.dumps([0, counter[0], method, params]).encode()
                conn.sendall(str(len(payload)).encode() + b":" + payload)
                _, _, error, response = read_packet(stream)
                if error:
                    raise RuntimeError(error["message"])
                return response

            def chrome(script):
                return send("WebDriver:ExecuteAsyncScript", {"script": "const done=arguments[arguments.length-1];"
                    "const win=Services.wm.getMostRecentWindow('navigator:browser');(async()=>{" + script + "})()"
                    ".then(v=>done(v??null),e=>done('ERR '+e));", "args": []})["value"]

            send("WebDriver:NewSession", {"capabilities": {"alwaysMatch": {}}})
            send("Marionette:SetContext", {"value": "chrome"})
            send("WebDriver:SetWindowRect", {"width": 1280, "height": 820})
            time.sleep(6)
            pages = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
            threading.Thread(target=pages.serve_forever, daemon=True).start()
            fixture = chrome(FIXTURE.replace("{{PAGES}}", f"http://127.0.0.1:{pages.server_address[1]}")
                                    .replace("{{RECIPES}}", str(ROOT / "browser/tests/fixtures/recipes")))
            if not str(fixture).startswith("{"):
                raise RuntimeError(f"The {theme} fixture failed: {fixture}")
            ids = json.loads(fixture)
            # A port nothing listens on, for the "isn't answering" page.
            with socket.socket() as probe:
                probe.bind(("127.0.0.1", 0))
                ids["closed"] = probe.getsockname()[1]
            steady = json.dumps(STEADY)
            for name, template in SCENES.items():
                url = template.format(**ids)
                chrome(f"""
                  const doc = win.document;
                  doc.getElementById("lima-search-input")?.dispatchEvent(new win.KeyboardEvent("keydown", {{ key: "Escape", bubbles: true }}));
                  const tab = win.gBrowser.addTrustedTab({json.dumps(url)});
                  win.gBrowser.selectedTab = tab;
                  await new Promise(r => win.setTimeout(r, 2600));
                  doc.getElementById("lima-search-input")?.dispatchEvent(new win.KeyboardEvent("keydown", {{ key: "Escape", bubbles: true }}));
                  const style = doc.createElement("style"); style.textContent = {steady}; doc.documentElement.append(style);
                  return 1;""")
                # Lima's pages run in their own process: steady them from inside.
                send("Marionette:SetContext", {"value": "content"})
                handles = send("WebDriver:GetWindowHandles", {})
                for handle in (handles.get("value", []) if isinstance(handles, dict) else handles):
                    send("WebDriver:SwitchToWindow", {"handle": handle})
                    if send("WebDriver:GetCurrentURL", {})["value"] == url:
                        send("WebDriver:ExecuteScript", {"script": "const s=document.createElement('style');s.textContent=arguments[0];"
                             "document.head.append(s);", "args": [STEADY], "newSandbox": True})
                        break
                send("Marionette:SetContext", {"value": "chrome"})
                time.sleep(0.5)
                shot = send("WebDriver:TakeScreenshot", {"full": False})["value"]
                (out / f"{name}-{theme}.png").write_bytes(base64.b64decode(shot))
                if name in TRANSIENT:
                    chrome("win.gBrowser.removeTab(win.gBrowser.selectedTab); return 1;")
            # Lima Search, direction B: the list with a preview (wide), and
            # the 560 px list a window under 900 px gets (narrow).
            for scene, width in (("search-wide", 1280), ("search-narrow", 860)):
                send("WebDriver:SetWindowRect", {"width": width, "height": 820})
                time.sleep(0.6)
                chrome(f"""
                  const {{ LimaSearchPanel }} = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
                  Services.prefs.setBoolPref("browser.search.suggest.enabled", false);
                  LimaSearchPanel.panelFor(win)?.close({{ restoreFocus: false }});
                  LimaSearchPanel.open(win, "");
                  const input = win.document.getElementById("lima-search-input");
                  input.value = "browser";
                  input.dispatchEvent(new win.Event("input", {{ bubbles: true }}));
                  await new Promise(r => win.setTimeout(r, 1500));
                  const style = win.document.createElement("style"); style.textContent = {steady}; win.document.documentElement.append(style);
                  return 1;""")
                time.sleep(0.4)
                shot = send("WebDriver:TakeScreenshot", {"full": False})["value"]
                (out / f"{scene}-{theme}.png").write_bytes(base64.b64decode(shot))
                chrome("""
                  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
                  LimaSearchPanel.panelFor(win)?.close({ restoreFocus: false });
                  return 1;""")
            send("WebDriver:SetWindowRect", {"width": 1280, "height": 820})
            time.sleep(0.4)
            # The sidebar with folder colours (a tinted folder, a subfolder
            # inheriting it, one with its own), a container as one bounded
            # group, and the Shelf in two rows. After the screens above, so
            # they keep their sidebar.
            base = f"http://127.0.0.1:{pages.server_address[1]}"
            chrome(f"""
              const doc = win.document;
              const {{ setFolderColor }} = ChromeUtils.importESModule("resource://lima/LimaFolderIcons.sys.mjs");
              const {{ LimaContainers }} = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
              const {{ LimaShelf }} = ChromeUtils.importESModule("resource://lima/LimaShelf.sys.mjs");
              const space = win.gZenWorkspaces.activeWorkspace;
              const system = Services.scriptSecurityManager.getSystemPrincipal();
              const page = (path, title) => {{
                const tab = win.gBrowser.addTab(`{base}/${{path}}?t=${{encodeURIComponent(title)}}`, {{ triggeringPrincipal: system, inBackground: true, createLazyBrowser: true, lazyTabTitle: title }});
                tab.setAttribute("zen-workspace-id", space);
                win.gBrowser._setTabLabel(tab, title, {{ _zenChangeLabelFlag: true }});
                return tab;
              }};
              const trip = win.gZenFolders.createFolder([page("flights", "Flights to Lisbon")], {{ label: "Trip", workspaceId: space }});
              await new Promise(r => win.setTimeout(r, 300));
              const hotels = win.gZenFolders.createFolder([page("hotels", "Hotels in Alfama")], {{ label: "Hotels", workspaceId: space, insertAfter: trip.groupContainer.lastElementChild }});
              const food = win.gZenFolders.createFolder([page("food", "Where to eat")], {{ label: "Food", workspaceId: space, insertAfter: hotels }});
              await new Promise(r => win.setTimeout(r, 300));
              setFolderColor(trip, "turquoise");
              setFolderColor(food, "orange");
              const work = LimaContainers.create(win, {{ label: "Work", rename: false, tabs: [page("plan", "Q4 plan")] }}); work.collapsed = false;
              await new Promise(r => win.setTimeout(r, 300));
              // Moving a tab into a container reopens it there, lazily, without its title.
              for (const tab of work.tabs ?? []) win.gBrowser._setTabLabel(tab, "Q4 plan", {{ _zenChangeLabelFlag: true }});
              const shelf = ["Mail", "Calendar", "Music", "News", "Maps"].map(title => {{
                const tab = page(title.toLowerCase(), title);
                win.gZenPinnedTabManager.addToEssentials(tab);
                return tab;
              }});
              await new Promise(r => win.setTimeout(r, 300));
              LimaShelf.place(win, shelf.slice(2), {{ name: "Reading" }});
              for (const node of doc.querySelectorAll("#lima-toasts .lima-toast")) node.remove();
              win.gBrowser.selectedTab = win.gBrowser.addTrustedTab("about:lima?view=cleanup");
              await new Promise(r => win.setTimeout(r, 2600));
              doc.getElementById("lima-search-input")?.dispatchEvent(new win.KeyboardEvent("keydown", {{ key: "Escape", bubbles: true }}));
              for (const node of doc.querySelectorAll("#lima-toasts .lima-toast")) node.remove();
              // The top of the sidebar, where the Shelf, the folders and the container are.
              for (const host of doc.querySelectorAll("#tabbrowser-arrowscrollbox, .workspace-arrowscrollbox")) if (host.scrollbox) host.scrollbox.scrollTop = 0;
              await new Promise(r => win.setTimeout(r, 400));
              return 1;""")
            time.sleep(0.5)
            shot = send("WebDriver:TakeScreenshot", {"full": False})["value"]
            (out / f"sidebar-{theme}.png").write_bytes(base64.b64decode(shot))
            # Mini Lima: two pages from Slack in its pages row, Quick, with
            # the key hints line it shows the first few times.
            base = f"http://127.0.0.1:{pages.server_address[1]}"
            chrome(f"""
              const {{ LimaMini }} = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
              const source = {{ name: "Slack", bundleId: "com.tinyspeck.slackmacgap" }};
              Services.prefs.setIntPref("lima.mini.hintUses", 0);
              const mini = await LimaMini.open("{base}/plan?t=Q4%20plan", {{ source }});
              for (let i = 0; i < 100 && !mini.gBrowserInit?.delayedStartupFinished; i++) await new Promise(r => win.setTimeout(r, 100));
              await new Promise(r => win.setTimeout(r, 1200));
              await LimaMini.open("{base}/notes?t=Meeting%20notes", {{ source }});
              await new Promise(r => win.setTimeout(r, 2000));
              mini.resizeTo(820, 600);
              const style = mini.document.createElement("style"); style.textContent = {steady}; mini.document.documentElement.append(style);
              mini.document.getElementById("lima-mini-hint").hidden = true;
              await new Promise(r => win.setTimeout(r, 800));
              return 1;""")
            handles = send("WebDriver:GetWindowHandles", {})
            for handle in (handles.get("value", []) if isinstance(handles, dict) else handles):
                send("WebDriver:SwitchToWindow", {"handle": handle})
                if send("WebDriver:ExecuteScript", {"script": "return document.documentElement.hasAttribute('lima-mini');", "args": []})["value"]:
                    shot = send("WebDriver:TakeScreenshot", {"full": False})["value"]
                    (out / f"mini-{theme}.png").write_bytes(base64.b64decode(shot))
                    break
        finally:
            proc.terminate()
            try:
                proc.wait(15)
            except subprocess.TimeoutExpired:
                proc.kill()


def main():
    args = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    update = "--update" in sys.argv
    app = Path(args[0] if args else ROOT / "build" / "Lima.app").resolve()
    out = Path(tempfile.mkdtemp(prefix="lima-visual-out-"))
    for theme in ("light", "dark"):
        capture(app, theme, out)
    failures = []
    GOLDEN.mkdir(parents=True, exist_ok=True)
    for shot in sorted(out.glob("*.png")):
        golden = GOLDEN / shot.name
        if update or not golden.exists():
            golden.write_bytes(shot.read_bytes())
            print(f"saved   {shot.name}")
            continue
        share = compare(shot, golden, DIFFS / shot.name)
        status = "ok     " if share <= TOLERANCE else "CHANGED"
        print(f"{status} {shot.name}  {share * 100:.2f}% of pixels differ")
        if share > TOLERANCE:
            failures.append(shot.name)
            (DIFFS / f"actual-{shot.name}").write_bytes(shot.read_bytes())
    if failures:
        print(f"\n{len(failures)} screen(s) changed; see {DIFFS}. If the change is intended, run with --update.")
        sys.exit(1)


if __name__ == "__main__":
    main()
