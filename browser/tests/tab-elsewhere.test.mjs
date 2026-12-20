// Tabs in use on another Mac, and Take Over: the rules.
import assert from "node:assert/strict";
import test from "node:test";
import { answerTakeOver, IN_USE_MS, inUseElsewhere, presenceKey, presenceTabs, SETTLE_MS, takeableTabs } from "../overlay/lima/ui/tab-elsewhere.sys.mjs";

const now = 1_800_000_000_000;

test("only plain web pages have a key, without their fragment", () => {
  assert.equal(presenceKey("https://docs.example/plan#part-2"), "https://docs.example/plan");
  assert.equal(presenceKey("about:lima"), null);
  assert.equal(presenceKey("file:///Users/me/secret.pdf"), null);
  assert.equal(presenceKey("https://user:pass@example.com/"), null);
});

test("this Mac tells one entry per page, the one in front first, and a handed-off tab isn't in use", () => {
  const tabs = presenceTabs([
    { url: "https://a.example/", title: "A", selected: false, used: 10 },
    { url: "https://b.example/#x", title: "B", selected: true, used: 20 },
    { url: "https://a.example/#y", title: "A again", selected: false, used: 30 },
    { url: "about:blank", selected: false },
  ]);
  assert.deepEqual(tabs.map(tab => [tab.key, tab.selected]), [["https://b.example/", true], ["https://a.example/", false]]);
  assert.equal(tabs[1].used, 30);
  const handed = presenceTabs([{ url: "https://b.example/", selected: true, used: 20 }], { handedOff: new Map([["https://b.example/", 25]]) });
  assert.equal(handed[0].selected, false);
});

test("a tab is in use elsewhere when another Mac has it in front recently, and not when this Mac used it later", () => {
  const local = presenceTabs([{ url: "https://doc.example/", selected: false, used: now - 60_000 }, { url: "https://mail.example/", selected: true, used: now }]);
  const macs = [{ device: "d1", name: "Studio", at: now - 1000, connected: true, tabs: [
    { key: "https://doc.example/", selected: true, used: now - 5000 },
    { key: "https://mail.example/", selected: true, used: now - 9000 },
    { key: "https://other.example/", selected: true, used: now } ] }];
  const found = inUseElsewhere(local, macs, { now });
  assert.deepEqual([...found.keys()], ["https://doc.example/"], "mail was used here last; other isn't open here");
  assert.equal(found.get("https://doc.example/").name, "Studio");
  assert.equal(inUseElsewhere(local, [{ ...macs[0], at: now - IN_USE_MS - 1 }], { now }).size, 0, "stale");
  assert.equal(inUseElsewhere(local, [{ ...macs[0], connected: false }], { now }).size, 0, "that Mac went away");
  assert.equal(inUseElsewhere(local, macs, { now, settled: new Map([["https://doc.example/", now - SETTLE_MS / 2]]) }).size, 0, "just taken over");
});

test("Take Over answers with the page's state, or says why not", () => {
  const request = { key: "https://doc.example/" };
  assert.equal(answerTakeOver(request, null).type, "takeover-refused");
  assert.match(answerTakeOver(request, { inCall: true, item: {} }).body.reason, /call/);
  const answer = answerTakeOver(request, { item: { url: "https://doc.example/", scroll: "0,1200", formdata: { id: { q: "draft" } } } });
  assert.equal(answer.type, "takeover-state");
  assert.equal(answer.body.item.scroll, "0,1200");
});

test("⌘K lists pages in front on other Macs that aren't open here", () => {
  const macs = [{ device: "d1", name: "Studio", at: now, tabs: [{ key: "https://new.example/", url: "https://new.example/", selected: true }, { key: "https://x.example/", url: "https://x.example/", selected: false }] }];
  assert.deepEqual(takeableTabs([], macs, { now }).map(tab => tab.url), ["https://new.example/"]);
  assert.deepEqual(takeableTabs([{ key: "https://new.example/" }], macs, { now }), []);
});
