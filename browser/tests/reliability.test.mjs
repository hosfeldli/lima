/* Round 8 reliability: feature flags and the remote switch, safe start,
 * error boundaries, slow-down traces, the shared site-fix list and the
 * action-replay recordings. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { FLAGS, applies, enabledSelectors, isMacCode, listFlags, newMacCode, parseSwitches, readOverrides, resolveFlag, ruleDisabled } from "../overlay/lima/ui/flags.sys.mjs";
import { FAILED_STARTS, beginLaunch, emptyRecord, finishLaunch, markFrozen, parseRecord, quitCleanly, runsInSafeStart, turnBackOn } from "../overlay/lima/ui/safe-start.sys.mjs";
import { FAILURES, NEVER_OFF, WINDOW_MS, describeError, noteFailure, noteLaunch, readTripped } from "../overlay/lima/ui/boundary.sys.mjs";
import { BUDGETS, brokeBudget, redactFrame, summarizeProfile, traceLines, withTrace } from "../overlay/lima/ui/traces.sys.mjs";
import { fixName, isSiteName, knownFixFor, parseSiteFixes, publishable, sharePayload } from "../overlay/lima/ui/site-fixes.sys.mjs";
import { compareSnapshots, emptySnapshot, expectedStates, inferAction, model, nameOf, normalizeSnapshot, urlFor, validateRecording } from "../overlay/lima/ui/action-replay.sys.mjs";

// MARK: Feature flags (E8) and the remote switch (E4)

test("a flag follows its default, then the beta channel, then this Mac's override", () => {
  assert.equal(resolveFlag("slow-traces").enabled, true);
  assert.deepEqual(resolveFlag("beta-preview"), { enabled: false, source: "default" });
  assert.deepEqual(resolveFlag("beta-preview", { channel: "beta" }), { enabled: true, source: "beta" });
  assert.deepEqual(resolveFlag("beta-preview", { channel: "beta", overrides: { "beta-preview": false } }), { enabled: false, source: "override" });
  assert.deepEqual(resolveFlag("slow-traces", { overrides: { "slow-traces": false } }), { enabled: false, source: "override" });
  assert.equal(resolveFlag("a-newer-feature").enabled, true, "a flag this version doesn't define is on unless something says otherwise");
});

test("the remote switch turns a feature off for everyone, ahead of any override", () => {
  const remote = parseSwitches({ schemaVersion: 1, serial: 4, features: { "slow-traces": "off" } });
  assert.deepEqual(resolveFlag("slow-traces", { remote, overrides: { "slow-traces": true } }), { enabled: false, source: "remote" });
});

test("the remote switch can turn a feature on for particular Macs, a channel or a range of builds", () => {
  const remote = parseSwitches({ schemaVersion: 1, serial: 5, features: {
    "beta-preview": { state: "on", macs: ["0a1b2c3d", "not-a-code"] },
    "known-site-fixes": { state: "off", builds: [6003000, 6003002] },
    "site-fix-sharing": { state: "off", channels: ["beta"] },
  } });
  assert.deepEqual(remote.features["beta-preview"].macs, ["0a1b2c3d"], "codes that aren't codes are dropped");
  assert.equal(resolveFlag("beta-preview", { remote, macCode: "0a1b2c3d" }).enabled, true);
  assert.equal(resolveFlag("beta-preview", { remote, macCode: "ffffffff" }).enabled, false);
  assert.equal(resolveFlag("known-site-fixes", { remote, build: 6003001 }).enabled, false);
  assert.equal(resolveFlag("known-site-fixes", { remote, build: 6003003 }).enabled, true);
  assert.equal(resolveFlag("site-fix-sharing", { remote, channel: "stable" }).enabled, true);
  assert.equal(resolveFlag("site-fix-sharing", { remote, channel: "beta" }).enabled, false);
  assert.equal(applies(null), false);
});

test("a switch file that isn't one is ignored, and its unknown parts dropped", () => {
  assert.equal(parseSwitches(null), null);
  assert.equal(parseSwitches({ schemaVersion: 2, serial: 1 }), null);
  assert.equal(parseSwitches({ schemaVersion: 1 }), null, "a serial is required, so an old file can't be replayed");
  const parsed = parseSwitches({ schemaVersion: 1, serial: 1, features: { "Bad Name": "off", ok: "maybe", fine: "off" },
    rules: ["search-clean/google/ads", "search-clean/bing/ai/#b_sydConvCont", "nope", 7] });
  assert.deepEqual(Object.keys(parsed.features), ["fine"]);
  assert.deepEqual(parsed.rules, ["search-clean/google/ads", "search-clean/bing/ai/#b_sydConvCont"]);
});

test("a named filter rule, or the group it's in, is switched off", () => {
  const off = ["search-clean/google/ads", "search-clean/bing/ai/#b_sydConvCont"];
  assert.equal(ruleDisabled("search-clean/google/ads/#tads", off), true);
  assert.equal(ruleDisabled("search-clean/google/ai/[data-subtree='aimc']", off), false);
  assert.deepEqual(enabledSelectors("search-clean/google/ads", ["#tads", "#tadsb"], off), []);
  assert.deepEqual(enabledSelectors("search-clean/bing/ai", ["#b_sydConvCont", ".b_genserp"], off), [".b_genserp"]);
  assert.deepEqual(enabledSelectors("search-clean/bing/ai", ["a"], []), ["a"]);
  assert.equal(ruleDisabled("search-clean/google/ads-extra/x", off), false, "a prefix only counts at a / boundary");
});

test("Diagnostics lists every flag with where its state came from", () => {
  const remote = parseSwitches({ schemaVersion: 1, serial: 1, features: { "from-the-future": "off" } });
  const rows = listFlags({ remote, overrides: readOverrides('{"slow-traces": false, "BAD": true, "x": "yes"}') });
  assert.equal(rows.length, FLAGS.length + 1);
  assert.deepEqual(rows.find(row => row.name === "slow-traces"), { name: "slow-traces", title: FLAGS.find(f => f.name === "slow-traces").title,
    default: true, beta: false, enabled: false, source: "override" });
  assert.equal(rows.find(row => row.name === "from-the-future").source, "remote");
  assert.deepEqual(readOverrides("not json"), {});
});

test("a Mac's code is eight random hex digits", () => {
  let n = 0;
  const code = newMacCode(() => (n++ % 16) / 16);
  assert.equal(code, "01234567");
  assert.equal(isMacCode(newMacCode()), true);
  assert.equal(isMacCode("0123456z"), false);
});

// MARK: Safe start (E1)

test("two launches in a row that never finish starting make the next one safe", () => {
  let { record, safe } = beginLaunch(emptyRecord(), { build: 6003002 });
  assert.equal(safe, false);
  ({ record, safe } = beginLaunch(record, { build: 6003002 })); // the first crashed
  assert.equal(safe, false);
  const third = beginLaunch(record, { build: 6003002 }); // the second crashed too
  assert.equal(third.safe, true);
  assert.equal(third.failures, FAILED_STARTS);
  assert.deepEqual(third.record.history.map(item => item.outcome), ["crashed", "crashed"]);
});

test("a launch that finishes resets the count, and quitting while starting isn't a failure", () => {
  let { record } = beginLaunch(emptyRecord(), { build: 1 });
  ({ record } = beginLaunch(record, { build: 1 }));
  assert.equal(record.failures, 1);
  record = finishLaunch(record);
  assert.equal(record.failures, 0);
  ({ record } = beginLaunch(record, { build: 1 }));
  record = quitCleanly(record);
  const next = beginLaunch(record, { build: 1 });
  assert.equal(next.failures, 0);
  assert.equal(next.safe, false);
});

test("freezing before startup finished counts as a failed start", () => {
  let { record } = beginLaunch(emptyRecord(), { build: 1 });
  record = finishLaunch(markFrozen(record));
  assert.equal(record.failures, 1);
  ({ record } = beginLaunch(record, { build: 1 }));
  record = markFrozen(record);
  const next = beginLaunch(record, { build: 1 });
  assert.equal(next.safe, true, "a frozen launch force-quit is the second failure");
  assert.equal(markFrozen(finishLaunch(next.record)).froze, false, "a freeze after startup finished doesn't count");
});

test("safe start stays until Turn Back On, or until a different build starts", () => {
  let state = { record: emptyRecord() };
  for (let i = 0; i < 3; i++) state = beginLaunch(state.record, { build: 7 });
  assert.equal(state.safe, true);
  const finished = finishLaunch(state.record);
  assert.equal(beginLaunch(finished, { build: 7 }).safe, true, "a safe launch that finishes is still safe next time");
  assert.equal(beginLaunch(turnBackOn(finished), { build: 7 }).safe, false);
  assert.equal(beginLaunch(finished, { build: 8 }).safe, false, "an update gets its own chance");
  assert.equal(parseRecord("garbage").failures, 0);
});

test("a safe start keeps only the steps that keep Lima locked, keyless and reportable", () => {
  for (const step of ["app lock", "key store", "vault", "about:lima", "hang watch", "operations journal"]) assert.equal(runsInSafeStart(step), true, step);
  for (const step of ["ad blocking", "site health", "notebook history", "first rows", "document viewers"]) assert.equal(runsInSafeStart(step), false, step);
});

// MARK: Error boundaries (E14)

test("a feature is switched off after repeated errors close together, not after a few spread out", () => {
  let state = {};
  let trip = false;
  for (let i = 0; i < FAILURES - 1; i++) ({ state, trip } = noteFailure(state, "tab switcher", { now: 1000 + i }));
  assert.equal(trip, false);
  ({ trip } = noteFailure(state, "tab switcher", { now: 2000 }));
  assert.equal(trip, true);
  let spread = {};
  for (let i = 0; i < FAILURES * 2; i++) ({ state: spread, trip } = noteFailure(spread, "emoji", { now: i * (WINDOW_MS / 2) }));
  assert.equal(trip, false);
});

test("the sidebar and call protection are never switched off", () => {
  let state = {};
  let trip = false;
  for (let i = 0; i < 20; i++) ({ state, trip } = noteFailure(state, "sidebar", { now: i }));
  assert.equal(trip, false);
  assert.equal(NEVER_OFF.has("call protection"), true);
});

test("a startup step failing two launches in a row is switched off; one that recovers starts over", () => {
  let { streaks, trip } = noteLaunch({}, ["handoff", "app lock"]);
  assert.deepEqual(trip, []);
  ({ streaks, trip } = noteLaunch(streaks, ["handoff", "app lock"]));
  assert.deepEqual(trip, ["handoff"], "app lock is never switched off");
  ({ streaks } = noteLaunch(streaks, []));
  assert.deepEqual(streaks, {});
});

test("switched-off features are forgotten when a new build starts", () => {
  const text = JSON.stringify({ emoji: { build: 5, at: 1, error: "x" }, old: { build: 4, at: 1, error: "y" } });
  assert.deepEqual(Object.keys(readTripped(text, 5)), ["emoji"]);
  assert.deepEqual(readTripped("[1]", 5), {});
  const error = new Error("boom\nsecond line");
  error.stack = "install@resource://lima/LimaEmoji.sys.mjs:41:7\n";
  assert.equal(describeError(error), "boom second line (LimaEmoji.sys.mjs:41)");
});

// MARK: Slow-down traces (E7)

function profile(samples) {
  const strings = [];
  const frames = [], stacks = [];
  const frameOf = text => { strings.push(text); frames.push([strings.length - 1]); return frames.length - 1; };
  const data = samples.map(([time, chain]) => {
    let prefix = null;
    for (const location of chain) { stacks.push([prefix, frameOf(location)]); prefix = stacks.length - 1; }
    return [prefix, time];
  });
  return { meta: { startTime: 1000 }, threads: [{ name: "GeckoMain", stringTable: strings,
    samples: { schema: { stack: 0, time: 1 }, data },
    stackTable: { schema: { prefix: 0, frame: 1 }, data: stacks },
    frameTable: { schema: { location: 0 }, data: frames } }] };
}

test("a trace keeps Lima's frames and Gecko's names, never a page's address", () => {
  assert.equal(redactFrame("relayout (resource://lima/LimaWindow.sys.mjs:120:5)"), "relayout (LimaWindow.sys.mjs:120)");
  assert.equal(redactFrame("onClick (https://mail.example.com/app.js?token=abc:1:2)"), "(page script)");
  assert.equal(redactFrame("select (chrome://browser/content/tabbrowser/tabbrowser.js:900:3)"), "select (tabbrowser.js:900)");
  assert.equal(redactFrame("nsRefreshDriver::Tick"), "nsRefreshDriver::Tick");
  assert.equal(redactFrame("0x1a2b3c"), null);
  assert.equal(redactFrame("/Users/me/secret file.txt"), null);
  const summary = summarizeProfile(profile([
    [10, ["nsRefreshDriver::Tick", "relayout (resource://lima/LimaWindow.sys.mjs:120:5)"]],
    [20, ["nsRefreshDriver::Tick", "relayout (resource://lima/LimaWindow.sys.mjs:120:5)"]],
    [30, ["handler (https://example.com/a.js:1:1)"]],
    [5000, ["outside the window"]],
  ]), { from: 1000, to: 2000 });
  assert.equal(summary.samples, 3);
  assert.deepEqual(summary.stacks[0], { samples: 2, frames: ["relayout (LimaWindow.sys.mjs:120)", "nsRefreshDriver::Tick"] });
  assert.deepEqual(summary.stacks[1].frames, ["(page script)"]);
  const text = traceLines({ kind: "tabSwitch", ms: 612.4, budget: BUDGETS.tabSwitch, ...summary }).join("\n");
  assert.match(text, /^Tab switch took 612 ms \(budget 250 ms\), 3 samples/);
  assert.doesNotMatch(text, /example\.com|token/);
});

test("a budget is broken only by a measured time over it", () => {
  assert.equal(brokeBudget("launch", BUDGETS.launch + 1), true);
  assert.equal(brokeBudget("launch", BUDGETS.launch), false);
  assert.equal(brokeBudget("tabSwitch", NaN), false);
  assert.equal(brokeBudget("unknown", 1e9), false);
});

test("the trace goes after This Mac and the page in Report Issue's preview, only when there is one", () => {
  const sections = [{ id: "summary", lines: [] }, { id: "system", lines: [] }, { id: "page", lines: [] }, { id: "operations", lines: [] }];
  assert.deepEqual(withTrace(sections, null).map(s => s.id), ["summary", "system", "page", "operations"]);
  const trace = { kind: "launch", ms: 5100, budget: 4000, samples: 1, stacks: [{ samples: 1, frames: ["a"] }] };
  assert.deepEqual(withTrace(sections, trace).map(s => s.id), ["summary", "system", "page", "trace", "operations"]);
});

// MARK: Shared site fixes (E6)

test("sharing a fix sends only the site's name and which changes worked", () => {
  assert.deepEqual(sharePayload("www.Example.com", ["tracking", "dns", "connections"]), { site: "example.com", fix: "connections+dns+tracking" });
  assert.equal(sharePayload("localhost", ["dns"]), null);
  assert.equal(sharePayload("192.168.1.4", ["dns"]), null);
  assert.equal(sharePayload("example.com", ["connections"]), null, "fresh connections alone isn't a fix worth sharing");
  assert.equal(fixName(["dns", "bogus", "dns"]), "dns");
  assert.equal(isSiteName("a.b.example.co.uk"), true);
});

test("the published list applies to a site and its subdomains, and only known changes", () => {
  const list = parseSiteFixes({ schemaVersion: 1, serial: 3, sites: { "example.com": { fix: "dns+tracking" }, "bad host": { fix: "dns" }, "x.org": { fix: "nothing" } } });
  assert.deepEqual(Object.keys(list.sites), ["example.com"]);
  assert.deepEqual(knownFixFor(list, "shop.example.com").changes, ["dns", "tracking"]);
  assert.equal(knownFixFor(list, "example.org"), null);
  assert.equal(parseSiteFixes({ schemaVersion: 1, sites: {} }), null);
});

test("a site is published with the fix most people shared, once enough did", () => {
  const list = publishable({ "example.com|dns": 2, "example.com|dns+tracking": 5, "rare.com|dns": 1, "bad|dns": 9 }, { minimum: 3, serial: 7 });
  assert.deepEqual(list, { schemaVersion: 1, serial: 7, sites: { "example.com": { fix: "dns+tracking" } } });
});

// MARK: Action replay (E11)

const RECORDINGS = new URL("./fixtures/action-replay/", import.meta.url);
const recordings = readdirSync(RECORDINGS).filter(name => name.endsWith(".json")).map(name => [name, JSON.parse(readFileSync(new URL(name, RECORDINGS), "utf8"))]);

test("every recorded sequence is playable and covers group, Clear All, Undo, folders, pin and split", () => {
  assert.ok(recordings.length >= 4);
  const actions = new Set();
  for (const [name, recording] of recordings) {
    assert.deepEqual(validateRecording(recording), [], name);
    for (const step of recording.steps) actions.add(step.action);
    const states = expectedStates(recording);
    if (recording.expect) recording.expect.forEach((snapshot, index) => assert.deepEqual(compareSnapshots(states[index], snapshot), [], `${name} step ${index + 1}`));
  }
  for (const action of ["group", "clearAll", "undo", "moveToFolder", "pin", "split"]) assert.ok(actions.has(action), action);
});

test("the model: Clear All keeps the tab you're on, its split, pinned tabs and folders; Undo brings the rest back", () => {
  const start = { ...emptySnapshot(["a", "b", "c", "d"], "a"), pinned: [] };
  let { state, history } = model(start, { action: "pin", tab: "d" });
  ({ state, history } = model(state, { action: "split", tabs: ["a", "b"] }, history));
  const beforeClear = state;
  ({ state, history } = model(state, { action: "clearAll" }, history));
  assert.deepEqual(state, normalizeSnapshot({ temporary: [], pinned: ["d"], splits: [["a", "b"]], selected: "a" }));
  ({ state, history } = model(state, { action: "undo" }, history));
  assert.deepEqual(state, beforeClear);
  assert.equal(history.length, 0);
});

test("the recorder names each action from the change it made", () => {
  const a = emptySnapshot(["a", "b", "c"], "a");
  const steps = [{ action: "pin", tab: "b" }, { action: "group", tabs: ["c"], name: "G" }, { action: "clearAll" }];
  let state = a, history = [], lastClear = null;
  for (const step of steps) {
    const before = state;
    ({ state, history } = model(state, step, history));
    if (step.action === "clearAll") lastClear = before;
    assert.deepEqual(inferAction(before, state, { lastClear }), step);
  }
  const undone = model(state, { action: "undo" }, history).state;
  assert.deepEqual(inferAction(state, undone, { lastClear }), { action: "undo" });
  assert.deepEqual(inferAction(a, model(a, { action: "folder", tabs: ["b"], name: "F" }).state), { action: "folder", tabs: ["b"], name: "F" });
  assert.equal(inferAction(a, a), null);
  assert.equal(nameOf(urlFor("docs")), "docs");
  assert.equal(nameOf("https://example.com/other"), null);
});

test("a broken recording says what's wrong", () => {
  assert.deepEqual(validateRecording({ schema: 1, name: "x", tabs: ["a"], steps: [{ action: "fly" }, { action: "pin" }, { action: "pin", tab: "zz" }] }),
    ["step 1: unknown action fly", "step 2: tab is required", "step 3: unknown tab zz"]);
  assert.deepEqual(compareSnapshots({ temporary: ["a"] }, { temporary: ["b"], groups: { G: ["c"] } }),
    ["temporary: expected [a], got [b]", 'groups "G": expected [], got [c]']);
});
