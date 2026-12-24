"""Tests for the phone's content rule compiler: python3 -m unittest phone/scripts/test_content_rules.py"""

import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import content_rules as cr  # noqa: E402


def compile_text(text):
    stats = cr.Stats()
    return cr.compile_lines(list(cr.preprocess(text)), stats), stats


def webkit_regex_ok(regex):
    """WebKit's url-filter subset: no alternation, counted repetition or escapes like \\d."""
    return "|" not in regex.replace("\\|", "") and "{" not in regex and not re.search(r"\\[dwsbDWSB]", regex)


class NetworkRules(unittest.TestCase):
    def test_host_filter_blocks_the_host_and_its_subdomains_only(self):
        compiled, _ = compile_text("||ads.example.com^")
        [rule] = compiled["block"]
        regex = rule["trigger"]["url-filter"]
        self.assertEqual(rule["action"], {"type": "block"})
        for url in ["https://ads.example.com/x.js", "https://cdn.ads.example.com/", "http://ads.example.com:8080/"]:
            self.assertRegex(url, regex)
        for url in ["https://ads.example.community/", "https://ads.example.com.evil/", "https://badads.example.com/"]:
            self.assertNotRegex(url, regex)
        self.assertIn("ads.example.com", compiled["hosts"])

    def test_options_become_triggers(self):
        compiled, _ = compile_text("||tracker.net/pixel^$image,third-party,domain=news.com|~sports.news.com")
        [rule] = compiled["block"]
        trigger = rule["trigger"]
        self.assertEqual(trigger["resource-type"], ["image", "svg-document"])
        self.assertEqual(trigger["load-type"], ["third-party"])
        self.assertEqual(trigger["if-domain"], ["*news.com"])
        self.assertNotIn("unless-domain", trigger)

    def test_pings_websockets_and_other_keep_their_own_types(self):
        # `*$ping,third-party` as "raw" blocked every third-party fetch: YouTube's video stream.
        compiled, _ = compile_text("*$ping,third-party\n*$beacon\n||ws.example^$websocket\n||o.example^$other,object")
        types = [rule["trigger"]["resource-type"] for rule in compiled["block"]]
        self.assertEqual(types, [["ping"], ["ping"], ["websocket"], ["other"]])

    def test_no_filter_becomes_a_block_on_everything(self):
        """A catch-all url-filter must be held to narrow types or to sites."""
        text = "*$ping,third-party\n*$xhr,domain=~a.*\n*$script,3p,domain=~b.example|~c.*\n$image,domain=shop.example"
        compiled, _ = compile_text(text)
        for rule in compiled["block"]:
            trigger = rule["trigger"]
            if trigger["url-filter"] == ".*" and not trigger.get("if-domain"):
                self.assertTrue(set(trigger.get("resource-type", cr.ALL_TYPES)) <= {"ping"}, trigger)

    def test_negated_types_cover_everything_else(self):
        compiled, _ = compile_text("/banner/$~script,~image")
        types = compiled["block"][0]["trigger"]["resource-type"]
        self.assertNotIn("script", types)
        self.assertNotIn("image", types)
        self.assertIn("style-sheet", types)

    def test_exceptions_cancel_rules_and_come_last(self):
        compiled, _ = compile_text("||ads.example.com^\n@@||ads.example.com/ok.js$script")
        [exception] = compiled["exception"]
        self.assertEqual(exception["action"], {"type": "ignore-previous-rules"})
        lists = cr.split_lists("ads", compiled)
        network = dict(lists)["ads-network-1"]
        self.assertEqual(network[-1]["action"]["type"], "ignore-previous-rules")

    def test_document_exception_leaves_the_whole_site_alone(self):
        compiled, _ = compile_text("@@||bank.example^$document")
        [site] = compiled["site"]
        self.assertEqual(site["trigger"], {"url-filter": ".*", "if-domain": ["*bank.example"]})

    def test_what_webkit_cant_do_is_skipped(self):
        compiled, stats = compile_text(
            "||ads.com^$redirect=noop.js\n||x.com^$removeparam=utm\n/ad[0-9]{3}/\n||y.com^$csp=script-src 'none'\n"
            "example.com##+js(set, a, b)\nexample.com##.ad:has-text(Sponsored)\ngoogle.*##.ad")
        self.assertEqual(compiled["block"], [])
        self.assertEqual(compiled["cosmetic"], [])
        self.assertGreaterEqual(sum(stats.skipped.values()), 7)

    def test_badfilter_removes_its_filter(self):
        compiled, _ = compile_text("||good.example^\n||good.example^$badfilter")
        self.assertEqual(compiled["block"], [])

    def test_hosts_files_and_bare_hosts(self):
        compiled, _ = compile_text("# comment\n127.0.0.1 tracker.example\n0.0.0.0 ads.example\nplain.example")
        self.assertEqual(len(compiled["block"]), 3)

    def test_plus_and_special_characters_are_escaped(self):
        regex = cr.pattern_to_regex("/ad+banner?.js|")
        self.assertEqual(regex, "/ad\\+banner\\?\\.js$")
        self.assertTrue(webkit_regex_ok(regex))


class Preprocessor(unittest.TestCase):
    def test_if_blocks_follow_safari_on_a_phone(self):
        text = "!#if env_firefox\n||firefox.example^\n!#else\n||other.example^\n!#endif\n" \
               "!#if env_mobile && !cap_html_filtering\n||mobile.example^\n!#endif"
        lines = list(cr.preprocess(text))
        self.assertEqual(lines, ["||other.example^", "||mobile.example^"])


class Cosmetic(unittest.TestCase):
    def test_generic_selectors_share_rules(self):
        compiled, _ = compile_text("##.ad-banner\n##.sponsored-box\n###top-ad")
        [rule] = compiled["cosmetic"]
        self.assertEqual(rule["action"]["type"], "css-display-none")
        self.assertEqual(rule["action"]["selector"], ".ad-banner, .sponsored-box, #top-ad")
        self.assertEqual(rule["trigger"], {"url-filter": ".*"})

    def test_site_exceptions_become_unless_domain(self):
        compiled, _ = compile_text("##.ad-banner\nshop.example#@#.ad-banner")
        [rule] = compiled["cosmetic"]
        self.assertEqual(rule["trigger"]["unless-domain"], ["*shop.example"])

    def test_site_rules(self):
        compiled, _ = compile_text("news.example,blog.example##.promo")
        [rule] = compiled["cosmetic"]
        self.assertEqual(rule["trigger"]["if-domain"], ["*blog.example", "*news.example"])

    def test_generic_exception_removes_the_selector(self):
        compiled, _ = compile_text("##.ad-banner\n#@#.ad-banner")
        self.assertEqual(compiled["cosmetic"], [])


class Output(unittest.TestCase):
    def test_lists_stay_under_webkits_limit(self):
        lines = [f"||host{i}.example^" for i in range(cr.MAX_RULES + 500)]
        compiled = cr.compile_lines(lines, cr.Stats())
        lists = cr.split_lists("ads", compiled)
        self.assertEqual(len(lists), 2)
        self.assertTrue(all(len(rules) <= 150_000 for _, rules in lists))

    def test_starter_set_builds(self):
        with tempfile.TemporaryDirectory() as folder:
            starter = Path(__file__).parent / "starter_filters.txt"
            manifest = cr.build({"ads": list(cr.preprocess(starter.read_text()))}, Path(folder), "starter")
            self.assertTrue(manifest["lists"])
            for entry in manifest["lists"]:
                rules = json.loads((Path(folder) / entry["file"]).read_text())
                self.assertEqual(len(rules), entry["rules"])
                for rule in rules:
                    self.assertTrue(webkit_regex_ok(rule["trigger"]["url-filter"]), rule)
            self.assertIn("doubleclick.net", (Path(folder) / "hosts.txt").read_text())


if __name__ == "__main__":
    unittest.main()
