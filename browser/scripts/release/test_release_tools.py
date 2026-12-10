#!/usr/bin/env python3
"""Tests for the signed feed files and the rollout guard.

    python3 -m unittest browser/scripts/release/test_release_tools.py
"""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rollout_guard  # noqa: E402
import signed_files  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import lima_codesign  # noqa: E402

FEED = {"build": 6003003, "version": "6.3.3", "publishedAt": "2026-12-09T00:00:00Z", "rolloutPercent": 10, "critical": False}
T0 = 1_796_774_400  # 2026-12-09T00:00:00Z


class SwitchTests(unittest.TestCase):
    def test_a_switch_turns_features_and_rules_off_and_keeps_the_rest(self):
        current = {"schemaVersion": 1, "serial": 5, "features": {"old": "off"}, "rules": ["search-clean/bing/ai"]}
        value = signed_files.switch(current, off=["slow-traces"], on=["beta-preview:0a1b2c3d"], beta=["new-thing"],
                                    off_rules=["search-clean/google/ads/#tads"], clear_rules=["search-clean/bing/ai"])
        self.assertGreater(value["serial"], 5)
        self.assertEqual(value["features"]["old"], "off")
        self.assertEqual(value["features"]["slow-traces"], "off")
        self.assertEqual(value["features"]["beta-preview"], {"state": "on", "macs": ["0a1b2c3d"]})
        self.assertEqual(value["features"]["new-thing"], {"state": "on", "channels": ["beta"]})
        self.assertEqual(value["rules"], ["search-clean/google/ads/#tads"])
        self.assertEqual(signed_files.switch(current, reset=True)["features"], {})

    def test_bad_names_are_refused_before_signing(self):
        for bad in (dict(off=["Not A Name"]), dict(on=["x:nothex"]), dict(off_rules=["no slashes"])):
            with self.assertRaises(signed_files.Invalid):
                signed_files.switch(None, **bad)

    def test_check_names_the_kind_by_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "rollout.json")
            path.write_text(json.dumps({"schemaVersion": 1, "serial": 1, "build": 1, "percent": 140}))
            self.assertEqual(signed_files.main(["check", str(path)]), 1)
            path.write_text(json.dumps({"schemaVersion": 1, "serial": 1, "build": 1, "percent": 40, "paused": False}))
            self.assertEqual(signed_files.main(["check", str(path)]), 0)

    def test_site_fixes_list_what_enough_people_shared(self):
        stats = {"siteFixes": {"example.com|dns": 2, "example.com|dns+tracking": 4, "rare.org|dns": 1, "bad host|dns": 9, "x.org|tracking+dns": 9}}
        value = signed_files.site_fixes(stats, minimum=3, current={"schemaVersion": 1, "serial": 2, "sites": {"kept.net": {"fix": "dns"}}})
        self.assertEqual(value["sites"], {"example.com": {"fix": "dns+tracking"}, "kept.net": {"fix": "dns"}})


class GuardTests(unittest.TestCase):
    def stats(self, new, old):
        return {"versions": {"6.3.3": {"crash": new, "freeze": 0, "report": new}, "6.3.2": {"crash": old, "freeze": 0, "report": old}}}

    def test_a_jump_in_crashes_pauses_the_rollout(self):
        decision = rollout_guard.decide(self.stats(new=4, old=6), FEED, now=T0 + 3600)
        self.assertEqual((decision["action"], decision["paused"], decision["percent"]), ("pause", True, 10))

    def test_reports_in_line_with_the_rest_widen_step_by_step(self):
        decision = rollout_guard.decide(self.stats(new=1, old=40), FEED, now=T0 + 7 * 3600)
        self.assertEqual((decision["action"], decision["percent"]), ("widen", 25))
        current = {"build": 6003003, "percent": 25, "paused": False, "updatedAt": T0 + 7 * 3600}
        self.assertEqual(rollout_guard.decide(self.stats(1, 40), FEED, current, now=T0 + 8 * 3600)["action"], "hold", "too soon")
        self.assertEqual(rollout_guard.decide(self.stats(1, 40), FEED, current, now=T0 + 14 * 3600)["percent"], 50)
        done = {"build": 6003003, "percent": 100, "paused": False, "updatedAt": T0}
        self.assertEqual(rollout_guard.decide(self.stats(1, 40), FEED, done, now=T0 + 99 * 3600)["action"], "done")

    def test_a_few_reports_alone_dont_pause(self):
        self.assertNotEqual(rollout_guard.decide(self.stats(new=2, old=0), FEED, now=T0 + 7 * 3600)["action"], "pause")

    def test_a_paused_rollout_waits_for_a_person(self):
        paused = {"build": 6003003, "percent": 10, "paused": True, "updatedAt": T0}
        self.assertEqual(rollout_guard.decide(self.stats(0, 40), FEED, paused, now=T0 + 99 * 3600)["action"], "hold")

    def test_a_critical_release_isnt_staged(self):
        self.assertEqual(rollout_guard.decide(self.stats(9, 0), dict(FEED, critical=True))["action"], "done")

    def test_the_first_run_for_a_build_writes_its_state(self):
        with tempfile.TemporaryDirectory() as folder:
            feed, stats, out = Path(folder, "latest.json"), Path(folder, "stats.json"), Path(folder, "rollout.json")
            feed.write_text(json.dumps(dict(FEED, publishedAt="2999-01-01T00:00:00Z")))
            stats.write_text(json.dumps(self.stats(0, 10)))
            self.assertEqual(rollout_guard.main(["--stats", str(stats), "--feed", str(feed), "--out", str(out)]), 0)
            written = json.loads(out.read_text())
            self.assertEqual((written["build"], written["percent"], written["paused"]), (6003003, 10, False))
            signed_files.check("rollout", written)


class HelperProfileTests(unittest.TestCase):
    """The helper's profile grants exactly Lima's key group, or the build stops."""

    def profile(self, **entitlements):
        import datetime
        base = {"com.apple.application-identifier": "575W282638.dev.lima.browser.helper",
                "com.apple.developer.team-identifier": "575W282638",
                "keychain-access-groups": ["575W282638.*"]}
        base.update(entitlements)
        return {"Entitlements": base, "ExpirationDate": datetime.datetime(2040, 1, 1)}

    def test_a_team_wildcard_profile_grants_only_the_key_group(self):
        grants = lima_codesign.helper_grants_from(self.profile(), "dev.lima.browser.helper")
        self.assertEqual(grants, {"com.apple.application-identifier": "575W282638.dev.lima.browser.helper",
                                  "com.apple.developer.team-identifier": "575W282638",
                                  "keychain-access-groups": ["575W282638.dev.lima.keys"]})
        named = self.profile(**{"keychain-access-groups": ["575W282638.dev.lima.keys"]})
        self.assertEqual(lima_codesign.helper_grants_from(named, "dev.lima.browser.helper")["keychain-access-groups"],
                         ["575W282638.dev.lima.keys"])

    def test_a_wrong_expired_or_groupless_profile_stops_the_build(self):
        import datetime
        with self.assertRaises(SystemExit):
            lima_codesign.helper_grants_from(self.profile(), "dev.lima.browser")
        with self.assertRaises(SystemExit):
            lima_codesign.helper_grants_from(self.profile(**{"keychain-access-groups": ["575W282638.other"]}), "dev.lima.browser.helper")
        expired = self.profile()
        expired["ExpirationDate"] = datetime.datetime(2020, 1, 1)
        with self.assertRaises(SystemExit):
            lima_codesign.helper_grants_from(expired, "dev.lima.browser.helper")

    def test_restricted_helper_entitlements_come_only_from_its_profile(self):
        self.assertEqual(lima_codesign.LIMA_ENTITLEMENTS[lima_codesign.HELPER_EXECUTABLE], {})
        self.assertTrue(all(key.startswith(lima_codesign.RESTRICTED_PREFIXES)
                            for key in lima_codesign.helper_grants_from(self.profile(), "dev.lima.browser.helper")))


if __name__ == "__main__":
    unittest.main()
