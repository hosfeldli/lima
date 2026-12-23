// Tabs in use on another Mac, and Take Over: the rules.
import assert from "node:assert/strict";
import test from "node:test";
import { answerTakeOver, holdsOver, IN_USE_MS, inUseElsewhere, presenceKey, presenceTabs, SETTLE_MS, takeableTabs, viewOnlyBlocks, viewOnlyWords } from "../overlay/lima/ui/tab-elsewhere.sys.mjs";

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

test("a tab is in use elsewhere when another Mac has it in front recently, and not when this Mac had it in front first", () => {
  const local = presenceTabs([{ url: "https://doc.example/", selected: false, used: now - 60_000 }, { url: "https://mail.example/", selected: true, used: now, since: now - 20_000 }]);
  const macs = [{ device: "d1", name: "Studio", at: now - 1000, connected: true, tabs: [
    { key: "https://doc.example/", selected: true, used: now - 5000 },
    { key: "https://mail.example/", selected: true, used: now - 9000, since: now - 9000 },
    { key: "https://other.example/", selected: true, used: now } ] }];
  const found = inUseElsewhere(local, macs, { now });
  assert.deepEqual([...found.keys()], ["https://doc.example/"], "mail was in front here first; other isn't open here");
  assert.equal(found.get("https://doc.example/").name, "Studio");
  assert.equal(found.get("https://doc.example/").taken, false);
  assert.equal(inUseElsewhere(local, [{ ...macs[0], at: now - IN_USE_MS - 1 }], { now }).size, 0, "stale");
  assert.equal(inUseElsewhere(local, [{ ...macs[0], connected: false }], { now }).size, 0, "that Mac went away");
  assert.equal(inUseElsewhere(local, macs, { now, settled: new Map([["https://doc.example/", now - SETTLE_MS / 2]]) }).size, 0, "just taken over");
});

test("opening a page another Mac is using doesn't take it: this Mac is view only until it takes over", () => {
  // Studio has had the plan in front for a minute; this Mac opens it now.
  const studio = { device: "d1", name: "Studio", at: now - 500, tabs: [{ key: "https://plan.example/", selected: true, used: now - 60_000, since: now - 60_000 }] };
  const here = presenceTabs([{ url: "https://plan.example/", selected: true, used: now, since: now }]);
  assert.equal(inUseElsewhere(here, [studio], { now, device: "d2" }).get("https://plan.example/")?.name, "Studio");
  // Studio sees this Mac's later claim and keeps the page.
  const studioHere = presenceTabs([{ url: "https://plan.example/", selected: true, used: now - 60_000, since: now - 60_000 }]);
  const air = { device: "d2", name: "Air", at: now, tabs: here };
  assert.equal(inUseElsewhere(studioHere, [air], { now, device: "d1" }).size, 0);
  // This Mac takes it over: it holds the page even before Studio's next word.
  const took = presenceTabs([{ url: "https://plan.example/", selected: true, used: now, since: now, took: now + 1000 }]);
  assert.equal(inUseElsewhere(took, [studio], { now: now + 1200, device: "d2" }).size, 0);
  // Studio handed it over: it stops claiming the page and shows who took it, at once.
  const handedOff = new Map([["https://plan.example/", { at: now + 1000, device: "d2", name: "Air" }]]);
  const studioGave = presenceTabs([{ url: "https://plan.example/", selected: true, used: now - 60_000, since: now - 60_000 }], { handedOff });
  assert.equal(studioGave[0].selected, false);
  const shown = inUseElsewhere(studioGave, [air], { now: now + 1100, device: "d1", handedOff });
  assert.equal(shown.get("https://plan.example/")?.taken, true, "Taken over by Air");
  assert.equal(inUseElsewhere(studioGave, [], { now: now + 1100, device: "d1", handedOff }).get("https://plan.example/")?.name, "Air", "before Air says so");
  assert.equal(inUseElsewhere(studioGave, [], { now: now + 1000 + SETTLE_MS, device: "d1", handedOff }).size, 0, "and not for ever");
  // Coming back to it on Studio later claims it again, but Air took it over, so it's still Air's.
  const studioBack = presenceTabs([{ url: "https://plan.example/", selected: true, used: now + 5000, since: now + 5000 }], { handedOff });
  assert.equal(studioBack[0].selected, true);
  const airTook = { ...air, tabs: took };
  assert.equal(inUseElsewhere(studioBack, [airTook], { now: now + 5000, device: "d1", handedOff }).get("https://plan.example/")?.taken, false, "in use, not just taken");
  // Take Back: Studio's later Take Over wins.
  assert.ok(holdsOver({ took: now + 9000, since: now + 5000 }, { took: now + 1000, since: now }));
  assert.ok(holdsOver({ since: now - 5 }, { since: now }), "first in front");
  assert.ok(holdsOver({ since: now, device: "a" }, { since: now, device: "b" }), "ties: the lower id");
});

test("older Macs that don't say since: their last use counts as when it came to front", () => {
  const here = presenceTabs([{ url: "https://plan.example/", selected: true, used: now }]);
  assert.equal(here[0].since, now);
  const old = { device: "d1", name: "Old", at: now, tabs: [{ key: "https://plan.example/", selected: true, used: now - 100 }] };
  assert.equal(inUseElsewhere(here, [old], { now }).size, 1);
});

test("the view-only bar says who has it and what each step is", () => {
  assert.deepEqual(viewOnlyWords("held", "Studio"), { title: "In use on Studio", detail: "View only here", action: "Take Over" });
  assert.equal(viewOnlyWords("taken", "Air").action, "Take Back");
  assert.equal(viewOnlyWords("taken", "Air").title, "Taken over by Air");
  assert.ok(viewOnlyWords("taking", "Studio").busy);
  assert.equal(viewOnlyWords("taking", "Studio").action, "");
  assert.deepEqual([viewOnlyWords("refused", "Studio", "It's in a call there.").detail, viewOnlyWords("refused", "Studio").action], ["It's in a call there.", "Try Again"]);
  assert.match(viewOnlyWords("silent", "Studio").title, /didn't answer/);
});

test("a view-only page keeps out clicks, typing and forms, and still scrolls", () => {
  for (const type of ["click", "mousedown", "pointerdown", "submit", "beforeinput", "paste", "drop", "auxclick", "touchstart"]) assert.ok(viewOnlyBlocks({ type }), type);
  for (const type of ["wheel", "scroll", "mousemove", "contextmenu", "copy"]) assert.ok(!viewOnlyBlocks({ type }), type);
  assert.ok(viewOnlyBlocks({ type: "keydown", key: "a" }));
  assert.ok(viewOnlyBlocks({ type: "keydown", key: "Enter" }));
  assert.ok(viewOnlyBlocks({ type: "keydown", key: "Tab" }));
  assert.ok(viewOnlyBlocks({ type: "keydown", key: "v", metaKey: true }), "⌘V");
  for (const key of ["ArrowDown", "PageDown", " ", "End"]) assert.ok(!viewOnlyBlocks({ type: "keydown", key }), key);
  assert.ok(!viewOnlyBlocks({ type: "keydown", key: "f", metaKey: true }), "⌘F");
  assert.ok(!viewOnlyBlocks({ type: "keydown", key: "c", metaKey: true }), "⌘C");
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
