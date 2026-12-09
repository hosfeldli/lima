// Container rules and settings (round 8): site rules and routing, app
// routing, learned suggestions, per-container settings, the setup file for
// sync, passwords per container, ⌃1–⌃5, storage per container, and search
// keeping to your container.
import assert from "node:assert/strict";
import test from "node:test";
import {
  chipText, ctrlDigit, exportSetup, importPlan, isThirdParty, loginsForContainer, matchRule, moveChoice, normalizeAllSettings, normalizeAppRules,
  normalizeLoginTags, normalizeRules, normalizeSettings, parseProxy, parseRuleInput, parseSetup, proxyLabel, removeRule, routeFor, ruleLabel,
  ruleMatches, rulePlacesFor, storageBySite, suggestionFor, tagLogin, upsertRule, ROUTE_CHAIN_LIMIT, TRR_MODE,
} from "../overlay/lima/ui/container-rules.sys.mjs";
import { dedupe, openTabMatch, scoreItem } from "../overlay/lima/ui/search-ranking.sys.mjs";
import { analyze, automaticChanges } from "../overlay/lima/ui/tab-cleanup.sys.mjs";

test("a rule's place: a site, its subdomains or a path", () => {
  assert.deepEqual(parseRuleInput("github.com"), { host: "github.com", kind: "site", path: "" });
  assert.deepEqual(parseRuleInput("https://www.GitHub.com/"), { host: "github.com", kind: "site", path: "" });
  assert.deepEqual(parseRuleInput("*.google.com"), { host: "google.com", kind: "subdomains", path: "" });
  assert.deepEqual(parseRuleInput(".google.com"), { host: "google.com", kind: "subdomains", path: "" });
  assert.deepEqual(parseRuleInput("github.com/acme/"), { host: "github.com", kind: "path", path: "/acme" });
  assert.deepEqual(parseRuleInput("https://github.com/acme/repo?tab=1#x"), { host: "github.com", kind: "path", path: "/acme/repo" });
  assert.deepEqual(parseRuleInput("github.com", "subdomains"), { host: "github.com", kind: "subdomains", path: "" });
  assert.deepEqual(parseRuleInput("github.com", "path"), { host: "github.com", kind: "site", path: "" });
  for (const bad of ["", "   ", "not a site", "ftp://x.com", "javascript:alert(1)", "com", "-bad-.com"]) assert.equal(parseRuleInput(bad), null, bad);
});

test("rules match their place and the most specific one wins", () => {
  const rules = normalizeRules([
    { host: "github.com", kind: "site", container: 1 },
    { host: "github.com", kind: "path", path: "/acme", container: 2 },
    { host: "google.com", kind: "subdomains", container: 3 },
    { host: "mail.google.com", kind: "site", container: 4 },
  ]);
  assert.equal(matchRule(rules, "https://github.com/explore").container, 1);
  assert.equal(matchRule(rules, "https://www.github.com/").container, 1);
  assert.equal(matchRule(rules, "https://github.com/acme").container, 2);
  assert.equal(matchRule(rules, "https://github.com/acme/repo").container, 2);
  assert.equal(matchRule(rules, "https://github.com/acmeco").container, 1, "a path matches whole segments");
  assert.equal(matchRule(rules, "https://gist.github.com/"), null, "a site rule isn't its subdomains");
  assert.equal(matchRule(rules, "https://docs.google.com/x").container, 3);
  assert.equal(matchRule(rules, "https://google.com/").container, 3);
  assert.equal(matchRule(rules, "https://mail.google.com/").container, 4, "a site beats a subdomain rule");
  assert.equal(matchRule(rules, "https://notgoogle.com/"), null);
  assert.equal(matchRule(rules, "about:blank"), null);
  assert.equal(ruleMatches(rules[0], "http://github.com:8080/x"), true);
  assert.equal(ruleLabel(rules[2]), "google.com and its subdomains");
  assert.equal(ruleLabel(rules[1]), "github.com/acme");
});

test("rules are cleaned, deduplicated and replaced by place", () => {
  const list = normalizeRules([{ host: "GitHub.com", kind: "site", container: "2" }, { host: "github.com", kind: "site", container: 3 },
    { host: "x.com", container: 0 }, { host: "bad host", container: 1 }, null, "junk"]);
  assert.deepEqual(list, [{ host: "github.com", kind: "site", path: "", container: 2 }]);
  const next = upsertRule(list, { host: "github.com", kind: "site", path: "", container: 5 });
  assert.deepEqual(next, [{ host: "github.com", kind: "site", path: "", container: 5 }]);
  assert.deepEqual(removeRule(next, { host: "github.com", kind: "site", path: "" }), []);
  assert.deepEqual(normalizeRules("nope"), []);
});

test("the site panel offers the site and its parent's subdomains", () => {
  assert.deepEqual(rulePlacesFor("https://docs.github.com/en", "github.com"),
    [{ host: "docs.github.com", kind: "site", path: "" }, { host: "github.com", kind: "subdomains", path: "" }]);
  assert.deepEqual(rulePlacesFor("https://github.com/x", "github.com"),
    [{ host: "github.com", kind: "site", path: "" }, { host: "github.com", kind: "subdomains", path: "" }]);
  assert.deepEqual(rulePlacesFor("about:blank"), []);
});

test("routing: page loads in another container reopen once, never in a loop", () => {
  const rules = normalizeRules([{ host: "github.com", kind: "site", container: 2 }, { host: "gitlab.com", kind: "site", container: 3 }]);
  const now = 1_000_000;
  assert.deepEqual(routeFor({ url: "https://github.com/", method: "GET", from: 0 }, rules, now),
    { container: 2, by: "site", rule: rules[0], host: "github.com", chain: { count: 1, at: now } });
  assert.equal(routeFor({ url: "https://github.com/", from: 2 }, rules, now), null, "already there: loads where it is");
  assert.equal(routeFor({ url: "https://github.com/", method: "POST", from: 0 }, rules, now), null, "a form post isn't replayed");
  assert.equal(routeFor({ url: "https://github.com/", from: 0, glance: true }, rules, now), null);
  assert.equal(routeFor({ url: "https://github.com/", from: 0, inCall: true }, rules, now), null, "a tab in a call stays");
  assert.equal(routeFor({ url: "https://github.com/", from: 0, privateWindow: true }, rules, now), null);
  assert.equal(routeFor({ url: "https://example.com/", from: 0 }, rules, now), null);
  // A sign-in bouncing between two ruled sites: each route's tab carries
  // the chain, which stops at the limit.
  let chain = null, hops = 0;
  for (let at = now, from = 0, url = "https://github.com/login"; hops < 10; hops++, at += 200) {
    const next = routeFor({ url, from, chain }, rules, at);
    if (!next) break;
    chain = next.chain;
    from = next.container;
    url = url.includes("github") ? "https://gitlab.com/sso" : "https://github.com/login";
  }
  assert.equal(hops, ROUTE_CHAIN_LIMIT);
  assert.ok(routeFor({ url: "https://gitlab.com/", from: 2, chain: { count: ROUTE_CHAIN_LIMIT, at: now - 60_000 } }, rules, now), "an old chain doesn't count");
  // Unrelated loads to the same site keep routing.
  assert.ok(routeFor({ url: "https://github.com/x", from: 0 }, rules, now));
  assert.ok(routeFor({ url: "https://github.com/y", from: 0 }, rules, now + 1));
});

test("routing by source app: the app's container unless a site rule says otherwise", () => {
  const rules = normalizeRules([{ host: "github.com", kind: "site", container: 2 }]);
  assert.equal(routeFor({ url: "https://example.com/", from: 0, appContainer: 5 }, rules).container, 5);
  assert.equal(routeFor({ url: "https://example.com/", from: 0, appContainer: 5 }, rules).by, "app");
  assert.equal(routeFor({ url: "https://github.com/", from: 0, appContainer: 5 }, rules).container, 2);
  assert.equal(routeFor({ url: "https://example.com/", from: 5, appContainer: 5 }, rules), null);
  assert.deepEqual(normalizeAppRules({ "com.tinyspeck.slackmacgap": { name: "Slack", container: 2 }, bad: { container: 0 }, "": { container: 1 } }),
    { "com.tinyspeck.slackmacgap": { name: "Slack", container: 2 } });
});

test("a learned suggestion is offered only when it adds something", () => {
  const placement = { container: 2, confidence: 0.8 };
  assert.deepEqual(suggestionFor({ url: "https://github.com/x", from: 0, placement }), { container: 2, host: "github.com" });
  assert.equal(suggestionFor({ url: "https://github.com/x", from: 2, placement }), null, "already there");
  assert.equal(suggestionFor({ url: "https://github.com/x", from: 0, placement: { container: 2, confidence: 0.3 } }), null);
  assert.equal(suggestionFor({ url: "https://github.com/x", from: 0, placement, dismissed: ["github.com"] }), null);
  assert.equal(suggestionFor({ url: "https://github.com/x", from: 0, placement, rules: normalizeRules([{ host: "github.com", container: 3 }]) }), null);
  assert.equal(suggestionFor({ url: "about:blank", placement }), null);
  assert.equal(suggestionFor({ url: "https://github.com/x", placement: null }), null);
});

test("per-container settings are cleaned with safe defaults", () => {
  assert.deepEqual(normalizeSettings({}), { label: "", tint: false, throwaway: false, adblock: "standard", tracking: "standard", forget: false, dns: "default", proxy: null, key: "" });
  const full = normalizeSettings({ label: "  alice@work.com  ", tint: true, adblock: "strict", tracking: "strict", forget: true, dns: "max",
    proxy: "socks5://127.0.0.1:9050", key: "abcd1234-ef", junk: 1 });
  assert.deepEqual(full, { label: "alice@work.com", tint: true, throwaway: false, adblock: "strict", tracking: "strict", forget: true, dns: "max",
    proxy: { type: "socks", host: "127.0.0.1", port: 9050, remoteDNS: true }, key: "abcd1234-ef" });
  assert.equal(normalizeSettings({ dns: "weird", tracking: "off", adblock: "none" }).dns, "default");
  assert.equal(normalizeSettings({ tracking: "off" }).tracking, "standard", "tracking protection can't be turned off per container");
  assert.deepEqual(Object.keys(normalizeAllSettings({ 1: {}, x: {}, "-2": {}, 3: { tint: true } })), ["1", "3"]);
  assert.equal(TRR_MODE.off, 1);
  assert.equal(TRR_MODE.max, 3);
  assert.equal(TRR_MODE.default, null);
});

test("proxies parse from a typed address", () => {
  assert.deepEqual(parseProxy("http://proxy.example:8080"), { type: "http", host: "proxy.example", port: 8080, remoteDNS: false });
  assert.deepEqual(parseProxy("https://proxy.example:443/"), { type: "https", host: "proxy.example", port: 443, remoteDNS: false });
  assert.deepEqual(parseProxy("socks4://10.0.0.1:1080"), { type: "socks4", host: "10.0.0.1", port: 1080, remoteDNS: false });
  assert.deepEqual(parseProxy({ type: "socks", host: "h.example", port: 1, remoteDNS: false }), { type: "socks", host: "h.example", port: 1, remoteDNS: false });
  for (const bad of ["", "proxy:8080", "ftp://x:1", "http://x:0", "http://x:70000", "http://x"]) assert.equal(parseProxy(bad), null, bad);
  assert.equal(proxyLabel(parseProxy("socks5://127.0.0.1:9050")), "socks5://127.0.0.1:9050");
  assert.equal(proxyLabel(null), "");
});

test("the chip shows the container and an optional label", () => {
  assert.equal(chipText({ name: "Work" }), "Work");
  assert.equal(chipText({ name: "Work", label: " alice@corp " }), "Work · alice@corp");
  assert.equal(isThirdParty("example.com", "cdn.other.com"), true);
  assert.equal(isThirdParty("example.com", "example.com"), false);
  assert.equal(isThirdParty("", "x.com"), false);
});

test("⌃1–⌃5 and nothing else", () => {
  assert.equal(ctrlDigit({ ctrlKey: true, code: "Digit1" }), 1);
  assert.equal(ctrlDigit({ ctrlKey: true, code: "Digit5" }), 5);
  assert.equal(ctrlDigit({ ctrlKey: true, code: "Digit6" }), 0);
  assert.equal(ctrlDigit({ ctrlKey: true, metaKey: true, code: "Digit1" }), 0);
  assert.equal(ctrlDigit({ ctrlKey: true, shiftKey: true, code: "Digit1" }), 0);
  assert.equal(ctrlDigit({ metaKey: true, code: "Digit1" }), 0);
  assert.equal(moveChoice({ unsavedInput: true }), "ask");
  assert.equal(moveChoice({}), "move");
});

test("saved passwords: this container's first, never another's filled by itself", () => {
  const logins = [{ guid: "{aaaaaaaa-1}", username: "work" }, { guid: "{bbbbbbbb-2}", username: "home" }, { guid: "{cccccccc-3}", username: "old" }];
  const tags = normalizeLoginTags({ "{aaaaaaaa-1}": [2], "{bbbbbbbb-2}": [0], bad: [1], "{dddddddd-4}": [] });
  assert.deepEqual(Object.keys(tags), ["{aaaaaaaa-1}", "{bbbbbbbb-2}"]);
  const inWork = loginsForContainer(logins, tags, 2);
  assert.deepEqual(inWork.fill.map(item => item.username), ["work"]);
  assert.deepEqual(inWork.suggest.map(item => item.username), ["work", "old", "home"]);
  const outside = loginsForContainer(logins, tags, 0);
  assert.deepEqual(outside.fill.map(item => item.username), ["home"]);
  const elsewhere = loginsForContainer(logins, tags, 7);
  assert.deepEqual(elsewhere.fill.map(item => item.username), ["old"], "only untagged logins fill in a container with none of its own");
  assert.deepEqual(tagLogin(tags, "{cccccccc-3}", 7)["{cccccccc-3}"], [7]);
  assert.deepEqual(tagLogin(tags, "{aaaaaaaa-1}", 3)["{aaaaaaaa-1}"], [2, 3]);
  assert.deepEqual(loginsForContainer(logins, {}, 2).fill.length, 3);
});

test("storage per container totals sites by container", () => {
  const usage = [
    { origin: "https://www.github.com^userContextId=2", usage: 4096 },
    { origin: "https://api.github.com^userContextId=2", usage: 1024 },
    { origin: "https://github.com", usage: 100 },
    { origin: "https://private.example^privateBrowsingId=1", usage: 99 },
    { origin: "junk", usage: 5 },
  ];
  const cookies = [{ host: ".github.com", userContextId: 2 }, { host: "github.com", userContextId: 0 }, { host: "x.example", userContextId: 0, privateBrowsingId: 1 }];
  const siteOf = host => host.split(".").slice(-2).join(".");
  assert.deepEqual(storageBySite(usage, cookies, siteOf), {
    2: [{ site: "github.com", bytes: 5120, cookies: 1 }],
    0: [{ site: "github.com", bytes: 100, cookies: 1 }],
  });
});

test("the setup exports names, colours, settings and rules, never data", () => {
  const containers = [
    { id: 2, name: "Work", color: "blue", settings: normalizeSettings({ label: "alice@corp", key: "work-key-1", tint: true, proxy: "socks5://127.0.0.1:9050" }) },
    { id: 3, name: "Vault", color: "purple", vault: true, settings: normalizeSettings({ key: "vault-key-1" }) },
    { id: 4, name: "Fresh Container", color: "green", settings: normalizeSettings({ throwaway: true, key: "fresh-key-1" }) },
  ];
  const rules = [{ host: "github.com", kind: "site", container: 2 }, { host: "bank.example", kind: "site", container: 3 }, { host: "x.example", kind: "site", container: 4 }];
  const setup = exportSetup({ containers, rules, appRules: { "com.tinyspeck.slackmacgap": { name: "Slack", container: 2 } } });
  assert.equal(setup.format, "lima-container-setup");
  assert.deepEqual(setup.containers.map(item => item.key), ["work-key-1", "vault-key-1"], "throwaway containers don't travel");
  assert.deepEqual(setup.containers[0].settings.proxy, { type: "socks", host: "127.0.0.1", port: 9050, remoteDNS: true });
  assert.equal(setup.containers[1].vault, true);
  assert.deepEqual(setup.rules, [{ host: "github.com", kind: "site", path: "", container: "work-key-1" }, { host: "bank.example", kind: "site", path: "", container: "vault-key-1" }]);
  assert.deepEqual(setup.apps, [{ bundleId: "com.tinyspeck.slackmacgap", name: "Slack", container: "work-key-1" }]);
  const text = JSON.stringify(setup);
  for (const word of ["cookie", "password", "userContextId"]) assert.ok(!text.toLowerCase().includes(word.toLowerCase()), word);
  // Round trip through text.
  assert.deepEqual(parseSetup(text).containers.map(item => item.name), ["Work", "Vault"]);
  assert.equal(parseSetup("{}"), null);
  assert.equal(parseSetup({ format: "lima-container-setup", version: 99 }), null);
});

test("importing merges by key, then by name, and never makes a vault", () => {
  const setup = exportSetup({
    containers: [
      { id: 2, name: "Work", color: "blue", settings: normalizeSettings({ key: "work-key-1", label: "alice" }) },
      { id: 5, name: "Personal", color: "green", settings: normalizeSettings({ key: "home-key-1" }) },
      { id: 3, name: "Vault", color: "purple", vault: true, settings: normalizeSettings({ key: "vault-key-1" }) },
      { id: 6, name: "Shopping", color: "orange", settings: normalizeSettings({ key: "shop-key-1" }) },
    ],
    rules: [{ host: "github.com", container: 2 }],
  });
  const here = [
    { id: 9, name: "Work", color: "red", settings: normalizeSettings({ key: "work-key-1" }) },
    { id: 10, name: "personal", color: "blue", settings: normalizeSettings({}) },
  ];
  const plan = importPlan(setup, here);
  assert.deepEqual(plan.update.map(item => [item.id, item.name, item.color, item.key]), [[9, "Work", "blue", "work-key-1"], [10, "Personal", "green", "home-key-1"]]);
  assert.deepEqual(plan.create.map(item => item.name), ["Shopping"]);
  assert.deepEqual(plan.skipped, ["vault-key-1"], "a vault needs this Mac's Touch ID");
  assert.deepEqual(plan.rules, [{ host: "github.com", kind: "site", path: "", container: "work-key-1" }]);
  // With a local vault, the vault's settings and rules land on it.
  const withVault = importPlan(setup, [...here, { id: 11, name: "My Vault", color: "purple", vault: true, settings: normalizeSettings({}) }]);
  assert.deepEqual(withVault.update.map(item => item.id), [9, 10, 11]);
  assert.equal(importPlan("not json", here), null);
});

test("search keeps to your container: its tabs rank first and win a tie", () => {
  const base = { kind: "tab", title: "GitHub", url: "https://github.com/", lastUsed: 1000 };
  assert.ok(scoreItem("github", { ...base, inCurrentContainer: true }, 2000) > scoreItem("github", base, 2000));
  const mine = { ...base, key: "a", lastUsed: 10, inCurrentContainer: true }, other = { ...base, key: "b", lastUsed: 999 };
  assert.equal(openTabMatch("github.com", [other, mine]).tab.key, "a");
  assert.equal(dedupe([other, mine])[0].key, "a", "the same page in two containers: yours is the row");
});

test("Cleanup never calls two containers' copies duplicates, even by canonical address", () => {
  const now = 10_000_000;
  const tab = (id, containerId, extra = {}) => ({ id, url: "https://github.com/", title: "GitHub", temporary: true, containerId, privateBrowsingId: 0,
    lastAccessed: now - Number(id.slice(1)) * 1000, ...extra });
  const tabs = [tab("t1", 0), tab("t2", 2), tab("t3", 2), tab("t4", 3, { url: "https://github.com/?utm_source=x", canonical: "https://github.com/" })];
  const closing = analyze(tabs, { now }).suggestions.find(entry => entry.id === "duplicates")?.changes.map(change => change.tabId) ?? [];
  assert.deepEqual(closing, ["t3"]);
  assert.deepEqual(automaticChanges(tabs, { now }).filter(change => change.action === "close").map(change => change.tabId), ["t3"]);
});
