#!/usr/bin/env python3
"""Tests for the source-build gates: python3 -m unittest browser/scripts/engine/test_engine_tools.py"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app_ini  # noqa: E402
import intent_check  # noqa: E402
import patch_budget  # noqa: E402
import safebrowsing_check  # noqa: E402
import tier  # noqa: E402
import verify_source_bundle  # noqa: E402
import wrapper_check  # noqa: E402
import zen_trim  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


PATCH = "--- a/{0}\n+++ b/{0}\n@@ -1 +1,2 @@\n-old\n+new\n+more\n"


class ZenTrimTests(unittest.TestCase):
    def test_manifest_drops_the_two_named_patches(self):
        manifest = json.loads((ROOT / "browser/source/zen-trim.json").read_text())
        decisions = {entry["patch"]: entry["decision"] for entry in manifest["patches"]}
        self.assertEqual(decisions["external-patches/firefox/override_cert_checks_temp.patch"], "drop")
        self.assertEqual(decisions["external-patches/firefox/no_liquid_glass_icon.patch"], "drop")
        self.assertTrue(all(entry["reason"] for entry in manifest["patches"]))

    def test_identity_and_profile_patches_stay(self):
        for path in ("toolkit/xre/nsXREDirProvider-cpp.patch", "toolkit/modules/AppConstants-sys-mjs.patch",
                     "toolkit/mozapps/extensions/AddonManager-sys-mjs.patch", "dom/ipc/BrowserParent-cpp.patch",
                     "layout/style/nsStyleSheetService-h.patch"):
            self.assertEqual(zen_trim.decide(path)[0], "keep", path)

    def test_other_platforms_and_lint_drop(self):
        for path in ("widget/gtk/nsDragSessionSource-cpp.patch", "browser/installer/windows/nsis/shared-nsh.patch",
                     "tools/lint/ignorefile-yml.patch", "-stylelintrc-js.patch"):
            self.assertEqual(zen_trim.decide(path)[0], "drop", path)

    def test_build_counts_lines_and_rejects_an_undecided_patch(self):
        with tempfile.TemporaryDirectory() as folder:
            zen = Path(folder)
            write(zen / "src/toolkit/xre/Foo-cpp.patch", PATCH.format("toolkit/xre/Foo.cpp"))
            write(zen / "src/widget/gtk/Bar-cpp.patch", PATCH.format("widget/gtk/Bar.cpp"))
            manifest = zen_trim.build(zen)
            self.assertEqual(manifest["summary"], {"patches": 2, "kept": 1, "dropped": 1, "keptChangedLines": 3, "groups": {"identity": 1}})
            self.assertEqual(manifest["patches"][0]["kind"], "c++")
            write(zen / "src/newdir/Unknown-cpp.patch", PATCH.format("newdir/Unknown.cpp"))
            with self.assertRaisesRegex(ValueError, "newdir/Unknown-cpp.patch"):
                zen_trim.build(zen)

    def test_boosts_is_dropped_entirely(self):
        manifest = json.loads((ROOT / "browser/source/zen-trim.json").read_text())
        for path in ("widget/ScrollbarDrawingWin11-cpp.patch", "layout/style/StyleColor-cpp.patch",
                     "servo/ports/geckolib/cbindgen-toml.patch", "docshell/base/BrowsingContext-h.patch"):
            self.assertEqual(zen_trim.decide(path)[0], "drop", path)
        self.assertNotIn("boosts", [group["name"] for group in manifest["groups"]])
        self.assertTrue(all(entry["group"] == "dropped" for entry in manifest["patches"] if entry["decision"] == "drop"))

    def test_groups_are_listed_in_apply_order_with_counts(self):
        manifest = json.loads((ROOT / "browser/source/zen-trim.json").read_text())
        kept = [entry for entry in manifest["patches"] if entry["decision"] == "keep"]
        order = []
        for entry in kept:
            if entry["group"] not in order:
                order.append(entry["group"])
        self.assertEqual([group["name"] for group in manifest["groups"]], order)
        for group in manifest["groups"]:
            self.assertEqual(group["patches"], sum(1 for entry in kept if entry["group"] == group["name"]))
            self.assertEqual(manifest["summary"]["groups"][group["name"]], group["patches"])
            self.assertTrue(group["label"])


class WrapperCheckTests(unittest.TestCase):
    def overlay(self, folder, text):
        overlay = Path(folder) / "overlay"
        write(overlay / "LimaThing.sys.mjs", text)
        write(overlay / "ui/page.js", "const original = proto.x;\nproto.x = function () { return original(); };\n")
        return overlay

    def test_finds_saved_and_replaced_functions_only(self):
        with tempfile.TemporaryDirectory() as folder:
            overlay = self.overlay(folder, "\n".join([
                "const original = gBrowser.addTab;",
                "gBrowser.addTab = function (...args) { return original.apply(this, args); };",
                "const run = commands[name];",
                "commands[name] = (...args) => run(...args);",
                "win.limaOriginal = win.focus;",          # Lima's own property
                "win.limaOriginal = () => {};",
                "state.count = state.count + 1;",          # not a function
                "this.open = () => this.open;",            # its own object
                "panel.hidden = (x => x)(panel.hidden);",  # a call, not a function
            ]))
            self.assertEqual(wrapper_check.wrap_sites(overlay),
                             {("LimaThing.sys.mjs", "gBrowser.addTab"), ("LimaThing.sys.mjs", "commands[name]")})

    def test_scan_reports_unlisted_and_stale_entries(self):
        with tempfile.TemporaryDirectory() as folder:
            overlay = self.overlay(folder, "const o = gBrowser.addTab;\ngBrowser.addTab = function () { return o(); };\n")
            manifest = {"wrapped": [{"module": "LimaThing.sys.mjs", "target": "win.focus", "owner": "Window",
                                     "members": ["focus"], "source": "dom/webidl/Window.webidl"}]}
            problems = wrapper_check.scan(manifest, overlay)
            self.assertEqual(len(problems), 2)
            self.assertIn("gBrowser.addTab wraps an engine function", problems[0])
            self.assertIn("win.focus is listed", problems[1])

    def test_verify_finds_removed_members(self):
        with tempfile.TemporaryDirectory() as folder:
            tree = Path(folder)
            write(tree / "a/Tabbrowser.sys.mjs", "  addTab(uri, params = {}) {\n  }\n  async explicitUnloadTabs(tabs) {}\n")
            write(tree / "a/Window.webidl", "  [Throws] undefined focus();\n  readonly attribute boolean closed;\n")
            write(tree / "a/browser.js", "async function gLazyFindCommand(cmd) {}\nvar XULBrowserWindow = {\n  setOverLink(url) {},\n};\n")
            entries = [
                {"module": "m", "owner": "gBrowser", "members": ["addTab", "explicitUnloadTabs"], "source": "a/Tabbrowser.sys.mjs"},
                {"module": "m", "owner": "Window", "members": ["focus"], "source": "a/Window.webidl"},
                {"module": "m", "owner": "window", "members": ["gLazyFindCommand", "setOverLink"], "source": "a/browser.js"},
            ]
            self.assertEqual(wrapper_check.verify({"wrapped": entries}, tree), [])
            entries.append({"module": "m", "owner": "gBrowser", "members": ["discardBrowser"], "source": "a/Tabbrowser.sys.mjs"})
            entries.append({"module": "m", "owner": "PanelUI", "members": ["show"], "source": "a/panelUI.js"})
            problems = wrapper_check.verify({"wrapped": entries}, tree)
            self.assertEqual(len(problems), 2)
            self.assertIn("gBrowser.discardBrowser is no longer defined", problems[0])
            self.assertIn("a/panelUI.js is missing", problems[1])

    def test_the_real_overlay_matches_the_manifest(self):
        self.assertEqual(wrapper_check.scan(wrapper_check.load()), [])


RANGE_DIFF = """\
1:  aaaaaaa = 1:  bbbbbbb Context only moved
2:  ccccccc ! 2:  ddddddd Context only changed
    @@ browser/base/content/browser.js
    -     let x = 1;
    +     let x = 2;
3:  eeeeeee ! 3:  fffffff Its own line changed
    @@ browser/base/content/browser.js
    -+  hook();
    ++  hook(window);
4:  9999999 < -:  ------- Gone upstream
-:  ------- > 4:  1234567 Added by the agent
"""


class TierTests(unittest.TestCase):
    patterns = tier.load_patterns()

    def test_protected_globs(self):
        self.assertTrue(tier.protected("toolkit/mozapps/update/common/x.cpp", self.patterns))
        self.assertTrue(tier.protected("security/sandbox/mac/Sandbox.mm", self.patterns))
        self.assertTrue(tier.protected("browser/config/mozconfigs/macosx64/common", self.patterns))
        self.assertTrue(tier.protected("mozconfig", self.patterns))
        self.assertFalse(tier.protected("browser/base/content/browser.js", self.patterns))
        self.assertFalse(tier.protected("zen/glance/ZenGlanceManager.mjs", self.patterns))

    def test_range_diff_separates_rewrites_from_moved_context(self):
        rewritten, dropped = tier.rewritten_by_range_diff(RANGE_DIFF)
        self.assertEqual(rewritten, ["fffffff", "1234567"])
        self.assertEqual(dropped, ["9999999"])

    def test_tiers(self):
        clean = {"rewritten": [], "gatesPassed": True}
        self.assertEqual(tier.decide(clean, self.patterns)["tier"], "A")
        outside = {"rewritten": [{"commit": "f" * 40, "files": ["browser/base/content/browser.js"], "intentTest": True}],
                   "agentChangedLines": 12, "gatesPassed": True}
        self.assertEqual(tier.decide(outside, self.patterns)["tier"], "B")
        for change in ({"gatesPassed": False}, {"agentChangedLines": 51}, {"dropped": ["9" * 40]},
                       {"rewritten": [{"commit": "f" * 40, "files": ["ipc/glue/x.cpp"], "intentTest": True}]},
                       {"rewritten": [{"commit": "f" * 40, "files": ["browser/base/content/browser.js"], "intentTest": False}]}):
            report = {**outside, **change}
            self.assertEqual(tier.decide(report, self.patterns)["tier"], "C", change)


class TierFailClosedTests(unittest.TestCase):
    patterns = tier.load_patterns()
    ok = {"rewritten": [], "gatesPassed": True}

    def test_failed_comparison_is_tier_c(self):
        self.assertEqual(tier.decide({**self.ok, "comparisonFailed": True}, self.patterns)["tier"], "C")

    def test_failed_flag_discards_output_and_marks_the_comparison(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = subprocess.run([sys.executable, str(Path(tier.__file__)), "range-diff",
                                  str(write(Path(tmp) / "r.txt", "")), "--failed"],
                                 capture_output=True, text=True, check=True).stdout
        self.assertTrue(json.loads(out)["comparisonFailed"])

    def test_tag_commit_with_exactly_the_tag_file_is_not_a_rewrite(self):
        tag = {"commit": "a" * 40, "subject": "Record Firefox tag FIREFOX_163_0_RELEASE",
               "files": ["browser/lima/firefox-tag"], "intentTest": True}
        self.assertEqual(tier.decide({**self.ok, "rewritten": [tag]}, self.patterns)["tier"], "A")

    def test_tag_commit_touching_anything_else_is_tier_c(self):
        tag = {"commit": "a" * 40, "subject": "Record Firefox tag FIREFOX_163_0_RELEASE", "intentTest": True}
        for files in (["browser/lima/firefox-tag", "browser/base/content/browser.js"],
                      ["browser/lima/other"], []):
            report = {**self.ok, "rewritten": [{**tag, "files": files}]}
            self.assertEqual(tier.decide(report, self.patterns)["tier"], "C" if files != [] else "B", files)

    def test_other_commit_with_the_tag_file_stays_protected(self):
        other = {"commit": "a" * 40, "subject": "Change things", "files": ["browser/lima/firefox-tag"], "intentTest": True}
        self.assertEqual(tier.decide({**self.ok, "rewritten": [other]}, self.patterns)["tier"], "C")

    def test_name_status_parsing_keeps_both_sides_of_renames_and_copies(self):
        data = "M\0a b.txt\0R100\0ipc/glue/x.cpp\0browser/new.js\0C75\0browser/a.js\0remote/b.js\0A\0caf\u00e9 \u00fc.txt\0"
        self.assertEqual(tier.parse_name_status(data),
                         ["a b.txt", "ipc/glue/x.cpp", "browser/new.js", "browser/a.js", "remote/b.js", "caf\u00e9 \u00fc.txt"])
        with self.assertRaises(ValueError):
            tier.parse_name_status("R100\0only-one\0")

    def test_rename_in_or_out_of_a_protected_path_is_tier_c(self):
        for old, new in (("browser/base/a.js", "ipc/glue/a.js"), ("ipc/glue/a.js", "browser/base/a.js")):
            files = tier.parse_name_status(f"R090\0{old}\0{new}\0")
            report = {**self.ok, "rewritten": [{"commit": "f" * 40, "files": files, "intentTest": True}]}
            self.assertEqual(tier.decide(report, self.patterns)["tier"], "C", (old, new))

    def test_changed_files_in_a_real_repository(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            def run(*args):
                subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=repo, check=True,
                               capture_output=True)
            run("init", "-q")
            write(repo / "browser/base/caf\u00e9 one.js", "x\n" * 20)
            run("add", "-A")
            run("commit", "-qm", "one")
            (repo / "ipc").mkdir()
            run("mv", "browser/base/caf\u00e9 one.js", "ipc/caf\u00e9 two.js")
            run("commit", "-qm", "two")
            sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True).stdout.strip()
            files = tier.changed_files(sha, repo)
            self.assertEqual(sorted(files), ["browser/base/caf\u00e9 one.js", "ipc/caf\u00e9 two.js"])


class PatchBudgetTests(unittest.TestCase):
    config = {"budget": 10, "ownedPaths": ["zen/", "browser/lima/"]}

    def test_counts_only_firefox_files(self):
        numstat = "3\t2\tbrowser/base/content/browser.js\n100\t0\tzen/glance/x.mjs\n-\t-\tbrowser/icon.png\n4\t0\tbrowser/lima/a.mjs\n"
        self.assertEqual(patch_budget.count(numstat, self.config["ownedPaths"]), (5, {"browser/base/content/browser.js": 5}))

    def test_over_budget_needs_the_label(self):
        numstat = "8\t4\tdom/base/Document.cpp\n"
        result = patch_budget.check(numstat, self.config)
        self.assertTrue(result["over"])
        self.assertFalse(result["allowed"])
        self.assertTrue(patch_budget.check(numstat, self.config, ["engine-patch"])["allowed"])
        self.assertFalse(patch_budget.check("1\t1\tdom/base/Document.cpp\n", self.config)["over"])

    def test_committed_budget_is_readable(self):
        config = patch_budget.load()
        self.assertGreater(config["budget"], 0)
        self.assertIn("zen/", config["ownedPaths"])


class SafeBrowsingTests(unittest.TestCase):
    def app(self, folder, constants):
        app = Path(folder) / "Lima.app"
        resources = app / "Contents/Resources"
        (resources / "browser").mkdir(parents=True)
        with ZipFile(resources / "omni.ja", "w") as omni:
            omni.writestr("modules/AppConstants.sys.mjs", constants)
            omni.writestr("modules/SafeBrowsing.sys.mjs", 'if (key == "no-google-safebrowsing-api-key")')
        with ZipFile(resources / "browser/omni.ja", "w") as omni:
            omni.writestr("defaults/preferences/firefox.js", 'pref("a", 1);')
        return app

    def test_placeholder_fails_even_where_firefox_code_quotes_it(self):
        with tempfile.TemporaryDirectory() as folder:
            app = self.app(folder, 'MOZ_GOOGLE_SAFEBROWSING_API_KEY: "no-google-safebrowsing-api-key",')
            self.assertFalse(safebrowsing_check.compiled_key(app))
            self.assertEqual(len(safebrowsing_check.check(app)), 2)

    def test_real_key_passes(self):
        with tempfile.TemporaryDirectory() as folder:
            app = self.app(folder, 'MOZ_GOOGLE_SAFEBROWSING_API_KEY: "AIza-lima",')
            self.assertEqual(safebrowsing_check.check(app), [])

    def cfg(self, app, update_key, gethash_key="REALKEY"):
        url = "https://safebrowsing.googleapis.com/v4/%s?$ct=application/x-protobuf&key=%s&$httpMethod=POST"
        (Path(app) / "Contents/Resources/lima.cfg").write_text(
            '// lima\ndefaultPref("browser.safebrowsing.provider.google4.updateURL", "%s");\n'
            'defaultPref("browser.safebrowsing.provider.google4.gethashURL", "%s");\n'
            % (url % ("threatListUpdates:fetch", update_key), url % ("fullHashes:find", gethash_key)))

    def test_injected_prefs_pass_a_placeholder_build(self):
        with tempfile.TemporaryDirectory() as folder:
            app = self.app(folder, 'MOZ_GOOGLE_SAFEBROWSING_API_KEY: "no-google-safebrowsing-api-key",')
            self.cfg(app, "REALKEY")
            self.assertEqual(safebrowsing_check.check(app), [])

    def test_missing_or_placeholder_prefs_fail_and_never_print_a_key(self):
        with tempfile.TemporaryDirectory() as folder:
            app = self.app(folder, 'MOZ_GOOGLE_SAFEBROWSING_API_KEY: "no-google-safebrowsing-api-key",')
            self.assertEqual(len(safebrowsing_check.check(app)), 2)
            self.cfg(app, "%GOOGLE_SAFEBROWSING_API_KEY%", "SECRETKEY")
            problems = safebrowsing_check.check(app)
            self.assertEqual(len(problems), 1)
            self.assertIn("google4.updateURL", problems[0])
            self.assertNotIn("SECRETKEY", "".join(problems))

    def run_cli(self, *args):
        return subprocess.run([sys.executable, str(Path(safebrowsing_check.__file__)), *args], capture_output=True, text=True)

    def test_release_flag_decides_between_warning_and_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            app = self.app(folder, 'MOZ_GOOGLE_SAFEBROWSING_API_KEY: "no-google-safebrowsing-api-key",')
            warned = self.run_cli(str(app))
            self.assertEqual(warned.returncode, 0)
            self.assertIn("warning:", warned.stdout)
            self.assertNotEqual(self.run_cli(str(app), "--release").returncode, 0)
            self.cfg(app, "REALKEY")
            passed = self.run_cli(str(app), "--release")
            self.assertEqual(passed.returncode, 0)
            self.assertIn("key present", passed.stdout)
            self.assertNotIn("REALKEY", passed.stdout)


class IntentCheckTests(unittest.TestCase):
    def test_commits_need_a_trailer_naming_a_test_in_the_tree(self):
        with tempfile.TemporaryDirectory() as folder:
            def git(*args):
                return subprocess.run(["git", "-C", folder, *args], check=True, capture_output=True, text=True).stdout
            git("init", "-q", "-b", "main")
            git("config", "user.email", "test@example.invalid")
            git("config", "user.name", "Test")
            write(Path(folder) / "README", "firefox\n")
            git("add", "-A")
            git("commit", "-qm", "Firefox")
            git("tag", "FIREFOX_TEST_RELEASE")
            write(Path(folder) / "browser/lima/tests/browser_startup.js", "test\n")
            git("add", "-A")
            git("commit", "-qm", "Start Lima from Zen's startup\n\nIntent-Test: browser/lima/tests/browser_startup.js::test_start")
            write(Path(folder) / "a.txt", "a\n")
            git("add", "-A")
            git("commit", "-qm", "Change without a test")
            write(Path(folder) / "b.txt", "b\n")
            git("add", "-A")
            git("commit", "-qm", "Change naming a missing test\n\nIntent-Test: browser/lima/tests/browser_gone.js")
            problems = intent_check.problems(folder, "FIREFOX_TEST_RELEASE", "HEAD")
            self.assertEqual(len(problems), 2)
            self.assertIn("Change without a test: no Intent-Test trailer", problems[0])
            self.assertIn("browser_gone.js isn't in the tree", problems[1])

    def test_zen_commits_need_a_group_with_an_existing_intent_test(self):
        manifest = {"groups": [{"name": "glance", "intentTests": ["zen/tests/glance/browser_a.js"]},
                               {"name": "build", "intentTests": []}]}
        present = {"zen/tests/glance/browser_a.js"}
        entries = [
            ("a" * 40, "Glance", "Glance\n\nZen-Patch: browser/x.patch\nZen-Group: glance"),
            ("b" * 40, "Build", "Build\n\nZen-Patch: build/y.patch\nZen-Group: build"),
            ("c" * 40, "Unknown", "Unknown\n\nZen-Patch: z.patch\nZen-Group: nope"),
            ("d" * 40, "Bulk", "Bulk\n\nZen-Source: src/zen\nZen-Group: glance"),
            ("e" * 40, "NoGroup", "NoGroup\n\nZen-Patch: w.patch"),
            ("f" * 40, "Lima", "Lima\n\nNo trailer"),
        ]
        found = intent_check.problems(".", "base", "head", entries=entries, manifest=manifest,
                                      exists_fn=lambda repo, head, path: path in present)
        self.assertEqual(len(found), 4)
        self.assertIn("Build: Zen-Group build has no intent test in the tree", found[0])
        self.assertIn("Zen-Group nope isn't in zen-trim.json", found[1])
        self.assertIn("no Zen-Group trailer", found[2])
        self.assertIn("Lima: no Intent-Test trailer", found[3])

    def test_zen_groups_without_zen_tests_vouch_through_lima_checks(self):
        manifest = {"groups": [{"name": "build", "intentTests": [], "limaTests": ["browser/scripts/source_smoke.py"]},
                               {"name": "gone", "intentTests": [], "limaTests": ["browser/tests/not_there.py"]}]}
        entries = [("a" * 40, "Build", "Build\n\nZen-Patch: build/y.patch\nZen-Group: build"),
                   ("b" * 40, "Gone", "Gone\n\nZen-Patch: g.patch\nZen-Group: gone")]
        found = intent_check.problems(".", "base", "head", entries=entries, manifest=manifest,
                                      exists_fn=lambda repo, head, path: False)
        self.assertEqual(len(found), 1)
        self.assertIn("Zen-Group gone has no intent test", found[0])


ENGINE_INI = """\
[App]
Vendor=Mozilla
Name=Firefox
Version=162.0
BuildID=20261201000000
Profile=Lima Browser
ID={ec8030f7-c20a-464f-9b0e-13a3a9e97384}

[Gecko]
MinVersion=162.0
MaxVersion=162.0
"""


class AppIniTests(unittest.TestCase):
    def test_writes_lima_identity_and_leaves_gecko_alone(self):
        text = app_ini.rewrite(ENGINE_INI, {"Vendor": "Lima", "Version": "6.4.6", "BuildID": "20261211120000",
                                            "SourceStamp": "abc"})
        self.assertIn("Vendor=Lima\n", text)
        self.assertIn("Version=6.4.6\n", text)
        self.assertIn("SourceStamp=abc\n\n[Gecko]", text)
        self.assertIn("[Gecko]\nMinVersion=162.0\nMaxVersion=162.0\n", text)
        self.assertNotIn("Version=162.0\nBuildID", text)

    def test_needs_an_app_section(self):
        with self.assertRaises(ValueError):
            app_ini.rewrite("[Gecko]\nMinVersion=1\n", {"Version": "1"})


class VerifySourceBundleTests(unittest.TestCase):
    lock = {"engine": {"repository": "hosfeldli/lima-gecko", "commit": "c" * 40,
                       "firefoxTag": "FIREFOX_162_0_RELEASE", "firefoxVersion": "162.0"}}

    def engine(self, folder, executable=b"\xcf\xfa\xed\xfe\x0c\x00\x00\x01rest", webdriver=False):
        folder = Path(folder)
        app = folder / "Lima.app"
        (app / "Contents/MacOS").mkdir(parents=True)
        (app / "Contents/MacOS/lima").write_bytes(executable)
        write(app / "Contents/Resources/application.ini", ENGINE_INI)
        (app / "Contents/Resources/browser").mkdir()
        with ZipFile(app / "Contents/Resources/browser/omni.ja", "w") as omni:
            omni.writestr("modules/LimaSourceBootstrap.sys.mjs", "export function startLima() {}")
        archive = write(folder / "engine.tar.xz", "archive bytes")
        manifest = {"schemaVersion": 1, **self.lock["engine"], "target": "aarch64-apple-darwin",
                    "webdriver": webdriver, "archive": "engine.tar.xz",
                    "archiveSha256": verify_source_bundle.sha256(archive)}
        return app, write(folder / "engine.json", json.dumps(manifest)), archive

    def test_accepts_the_pinned_engine(self):
        with tempfile.TemporaryDirectory() as folder:
            app, manifest, archive = self.engine(folder)
            self.assertEqual(verify_source_bundle.verify(app, manifest, True, archive, self.lock)["commit"], "c" * 40)

    def test_rejects_mismatches(self):
        with tempfile.TemporaryDirectory() as folder:
            app, manifest, archive = self.engine(folder, webdriver=True)
            with self.assertRaisesRegex(ValueError, "disable-webdriver"):
                verify_source_bundle.verify(app, manifest, True, archive, self.lock)
            verify_source_bundle.verify(app, manifest, False, archive, self.lock)  # the test twin
            other = {"engine": {**self.lock["engine"], "commit": "d" * 40}}
            with self.assertRaisesRegex(ValueError, "commit"):
                verify_source_bundle.verify(app, manifest, False, archive, other)
            with self.assertRaisesRegex(ValueError, "no engine commit"):
                verify_source_bundle.verify(app, manifest, False, archive, {"engine": {"commit": None}})
            archive.write_text("tampered")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                verify_source_bundle.verify(app, manifest, False, archive, self.lock)

    def test_rejects_a_universal_or_zen_named_engine(self):
        with tempfile.TemporaryDirectory() as folder:
            app, manifest, archive = self.engine(folder, executable=b"\xca\xfe\xba\xbe\x00\x00\x00\x02")
            with self.assertRaisesRegex(ValueError, "arm64-only"):
                verify_source_bundle.verify(app, manifest, False, archive, self.lock)
        with tempfile.TemporaryDirectory() as folder:
            app, manifest, archive = self.engine(folder)
            (app / "Contents/MacOS/zen").write_bytes(b"")
            with self.assertRaisesRegex(ValueError, "Zen's executable"):
                verify_source_bundle.verify(app, manifest, False, archive, self.lock)

    def test_requires_the_archive(self):
        with tempfile.TemporaryDirectory() as folder:
            app, manifest, _ = self.engine(folder)
            with self.assertRaisesRegex(ValueError, "archive is required"):
                verify_source_bundle.verify(app, manifest, False, None, self.lock)

    def test_the_lock_has_an_engine_block_and_keeps_zen(self):
        lock = json.loads((ROOT / "browser/lima.lock.json").read_text())
        self.assertEqual(lock["engine"]["firefoxVersion"], lock["zen"]["firefoxVersion"])
        self.assertEqual(lock["engine"]["target"], "aarch64-apple-darwin")


if __name__ == "__main__":
    unittest.main()
