// Tabs in use on another Mac, and Take Over: the rules.
import assert from "node:assert/strict";
import test from "node:test";
import { answerTakeOver, holdsOver, IN_USE_MS, inUseElsewhere, liveFieldAllowed, newerView, presenceKey, presenceTabs, SETTLE_MS, takeableTabs, VIEW_EVERY_MS,
  viewFields, viewOnlyActivates, viewOnlyBlocks, viewOnlyWords, viewWatchers, viewPresence, viewActivity, pageChanged } from "../overlay/lima/ui/tab-elsewhere.sys.mjs";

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
  assert.deepEqual(viewOnlyWords("held", "Studio"), { title: "In use on Studio", detail: "Following it live. Click or type to take over", action: "Take Over" });
  assert.match(viewOnlyWords("taken", "Air").detail, /take it back/);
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

test("the first click or key in a view-only page takes it over; scrolling and shortcuts don't", () => {
  for (const event of [{ type: "pointerdown", button: 0 }, { type: "mousedown", button: 0 }, { type: "touchstart" }, { type: "keydown", key: "a" },
    { type: "keydown", key: "Enter" }, { type: "keydown", key: "v", metaKey: true }]) assert.ok(viewOnlyActivates(event), JSON.stringify(event));
  for (const event of [{ type: "pointerdown", button: 2 }, { type: "pointerdown", button: 1 }, { type: "pointerdown", button: 0, isPrimary: false },
    { type: "click", button: 0 }, { type: "mouseup", button: 0 }, { type: "wheel" }, { type: "keydown", key: "ArrowDown" }, { type: "keydown", key: " " },
    { type: "keydown", key: "f", metaKey: true }, { type: "keydown", key: "Shift" }, { type: "keydown", key: "Meta" }, { type: "keydown", key: "a", repeat: true },
    { type: "keyup", key: "a" }]) assert.ok(!viewOnlyActivates(event), JSON.stringify(event));
});

test("a page's live view never carries a password, a card's details or a one-time code", () => {
  for (const field of [{ tag: "input", type: "text", name: "title" }, { tag: "textarea", id: "notes" }, { tag: "select", name: "size" },
    { tag: "input", type: "checkbox", name: "agree" }, { tag: "input", type: "search", autocomplete: "off" }, { tag: "div", editable: true },
    { tag: "input", type: "text", name: "spinner" }, { tag: "input", type: "email", autocomplete: "email" }, { tag: "input", type: "text", name: "compass" }]) {
    assert.ok(liveFieldAllowed(field), JSON.stringify(field));
  }
  for (const field of [{ tag: "input", type: "password" }, { tag: "input", type: "hidden" }, { tag: "input", type: "file" },
    { tag: "input", type: "text", autocomplete: "cc-number" }, { tag: "input", type: "text", autocomplete: "billing cc-csc" },
    { tag: "input", type: "text", autocomplete: "one-time-code" }, { tag: "input", type: "text", autocomplete: "current-password" },
    { tag: "input", type: "text", autocomplete: "section-pay cc-exp" }, { tag: "input", type: "text", name: "card_number" },
    { tag: "input", type: "tel", name: "cvv" }, { tag: "input", type: "text", id: "otp" }, { tag: "input", type: "text", name: "user_pin" },
    { tag: "input", type: "text", name: "Password2" }, { tag: "input", type: "text", name: "verification-code" }, { tag: "input", type: "number", name: "ssn" },
    { tag: "div" }, { tag: "button" }, null]) {
    assert.equal(liveFieldAllowed(field), false, JSON.stringify(field));
  }
});

test("a live view is held to sensible sizes, and an older one never replaces a newer", () => {
  const fields = viewFields([{ f: "#a", v: "x".repeat(30_000) }, { f: "#b", c: true }, { f: "", v: "no id" }, { f: "#c" }, { f: "#d", v: 5 },
    ...Array.from({ length: 300 }, (_, n) => ({ f: `#f${n}`, v: String(n) }))]);
  assert.equal(fields.length, 200);
  assert.equal(fields[0].v.length, 20_000);
  assert.deepEqual(fields[1], { f: "#b", c: true });
  assert.ok(newerView({ at: 2 }, { at: 1 }) && !newerView({ at: 1 }, { at: 2 }) && newerView({ at: 1 }, null) && !newerView(null, null));
  assert.ok(newerView({ at: 1, seq: 3 }, { at: 1, seq: 2 }) && !newerView({ at: 1, seq: 2 }, { at: 1, seq: 2 }));
  assert.ok(VIEW_EVERY_MS >= 250 && VIEW_EVERY_MS <= 300, "a few times a second: quick to follow, and well inside the relay's budget");
});

test("the pointer, the field and the page's turn travel within bounds", () => {
  assert.deepEqual(viewPresence({ pointer: { x: 3, y: -4, t: 2 }, focus: "#a", turn: 5 }), { pointer: { x: 1, y: 0, t: 2 }, focus: "#a", turn: 5 });
  assert.deepEqual(viewPresence({ pointer: { x: "no" }, focus: "x".repeat(301), turn: NaN }), { focus: "", turn: 0 });
});

test("only something new from the page's server loads the other Mac's copy again", () => {
  const before = { text: "One", requests: 1 };
  assert.ok(pageChanged(before, { text: "One Two", requests: 2 }));
  assert.ok(!pageChanged(before, { text: "One menu", requests: 1 }) && !pageChanged(before, { text: "One", requests: 4 }));
});

test("the bar says what the other Mac is doing", () => {
  const was = { scroll: { x: 0, y: 0 }, fields: [], pointer: { x: .1, y: 1, t: 0 }, turn: 1 };
  assert.equal(viewActivity(null, was), "");
  assert.equal(viewActivity(was, was), "");
  assert.equal(viewActivity(was, { ...was, turn: 2, scroll: { x: 0, y: 9 } }), "Updating");
  assert.equal(viewActivity(was, { ...was, fields: [{ f: "#a", v: "x" }] }), "Typing");
  assert.equal(viewActivity(was, { ...was, scroll: { x: 0, y: 9 } }), "Scrolling");
  assert.equal(viewActivity(was, { ...was, pointer: { x: .1, y: 1, t: 1 } }), "Clicking");
  assert.equal(viewActivity(was, { ...was, pointer: { x: .2, y: 1, t: 0 } }), "Pointing");
});

test("a page's live view goes only to the Macs viewing it now", () => {
  const now = 1_000_000;
  const macs = [
    { device: "air", at: now - 1000, tabs: [{ key: "https://plan.example/", selected: true, viewing: true }] },
    { device: "mini", at: now - 1000, tabs: [{ key: "https://plan.example/", selected: true }] },
    { device: "old", at: now - IN_USE_MS - 1, tabs: [{ key: "https://plan.example/", viewing: true }] },
    { device: "gone", at: now, connected: false, tabs: [{ key: "https://plan.example/", viewing: true }] },
    { device: "den", at: now, tabs: [{ key: "https://other.example/", viewing: true }] },
  ];
  assert.deepEqual(viewWatchers(macs, "https://plan.example/", { now }), ["air"]);
  assert.deepEqual(viewWatchers(macs, null, { now }), []);
  // This Mac says it's viewing the page in front when it's view only.
  assert.equal(presenceTabs([{ url: "https://plan.example/#x", selected: true, viewing: true }])[0].viewing, true);
  // Take Over carries the live view when the Mac giving it up was followed.
  const answer = answerTakeOver({ key: "https://plan.example/" }, { item: { url: "https://plan.example/" }, live: { scroll: { x: 0, y: 900 }, fields: [] } });
  assert.deepEqual(answer.body.live, { scroll: { x: 0, y: 900 }, fields: [] });
  assert.equal("live" in answerTakeOver({ key: "k" }, { item: { url: "https://plan.example/" } }).body, false);
});

