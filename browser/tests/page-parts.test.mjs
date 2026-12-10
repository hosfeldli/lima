/* Parts of a page: selectors that survive a reload, finding the part again,
 * the popout's zoom and clip, watch conditions and diffs, and what a tab
 * sends to another Mac.
 *
 *   node --test browser/tests/page-parts.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";

import {
  clampInterval, clipTransform, conditionLabel, diffSummary, dueWatches, evaluateWatch, findPart, fitZoom, handoffWords,
  itemFromTabState, nextCheckAt, parseNumber, partLabel, partSelector, popoutSize, powerAllows, rectMoved, stableName,
  tabStateFromItem, textDiff,
} from "../overlay/lima/ui/page-parts.sys.mjs";

/** A tiny element tree: el("div", { id }, ...children). */
function el(localName, attributes = {}, ...kids) {
  const node = {
    localName, id: attributes.id ?? "", attributes, parentElement: null, children: [],
    textContent: "", previousElementSibling: null,
    getAttribute: name => attributes[name] ?? null,
  };
  for (const kid of kids) {
    if (typeof kid === "string") { node.textContent += kid; continue; }
    kid.parentElement = node;
    kid.previousElementSibling = node.children.at(-1) ?? null;
    node.children.push(kid);
    node.textContent += kid.textContent;
  }
  return node;
}

function documentOf(root) {
  const all = [];
  const walk = node => { all.push(node); node.children.forEach(walk); };
  walk(root);
  // Enough of querySelector for the selectors partSelector writes.
  const matches = (node, stepText) => {
    const id = stepText.match(/^#(.+)$/);
    if (id) return node.id === id[1].replace(/\\(.)/g, "$1");
    const [, tag, rest = ""] = stepText.match(/^([a-z0-9]+)(.*)$/) ?? [];
    if (node.localName !== tag) return false;
    const nth = rest.match(/^:nth-of-type\((\d+)\)$/);
    if (nth) return node.parentElement.children.filter(child => child.localName === tag).indexOf(node) + 1 === Number(nth[1]);
    const attr = rest.match(/^\[([\w-]+)="(.*)"\]$/);
    if (attr) return node.getAttribute(attr[1]) === attr[2];
    return rest === "";
  };
  const select = selector => {
    const steps = selector.split(" > ");
    return all.find(node => {
      let current = node;
      for (let i = steps.length - 1; i >= 0; i--) {
        if (!current || !matches(current, steps[i])) return false;
        if (i > 0 && !steps[i - 1].startsWith("#")) current = current.parentElement;
        else if (i > 0) { current = current.parentElement; while (current && !matches(current, steps[i - 1])) current = current.parentElement; i--; if (!current) return false; }
      }
      return true;
    }) ?? null;
  };
  return { querySelector: select, querySelectorAll: tag => all.filter(node => node.localName === tag) };
}

test("selectors use hand-written ids and attributes, and skip generated ones", () => {
  assert.ok(stableName("price") && stableName("cart-total"));
  assert.ok(!stableName("a1b2c3d4e5") && !stableName("ember1234") && !stableName(":r3:") && !stableName("css-1x2y3z"));
  const price = el("span", { class: "value" }, "42");
  const box = el("div", { id: "product" }, el("h2", {}, "Price"), price);
  const page = el("body", {}, el("header", {}), box);
  assert.equal(partSelector(price), "#product > span");
  const second = el("li", {}, "Two");
  const list = el("ul", { id: "a9f3b2c1d0" }, el("li", {}, "One"), second);
  el("body", {}, list);
  assert.equal(partSelector(second), "body > ul > li:nth-of-type(2)");
  const tested = el("b", { "data-testid": "score" }, "7");
  el("body", {}, el("div", {}, tested));
  assert.equal(partSelector(tested), 'b[data-testid="score"]');
  assert.equal(documentOf(page).querySelector(partSelector(price)), price);
});

test("a part is found again by its selector, or by the words near it", () => {
  const price = el("span", {}, "42");
  const page = el("body", {}, el("div", { id: "product" }, el("h2", {}, "Price"), price));
  assert.equal(partLabel(price), "Price");
  assert.equal(findPart(documentOf(page), { selector: "#product > span", tag: "span", label: "Price" }), price);
  // The page moved things around: the selector misses, the label finds it.
  const moved = el("span", {}, "40");
  const relaid = el("body", {}, el("section", {}, el("h2", {}, "Price"), moved));
  assert.equal(findPart(documentOf(relaid), { selector: "#product > span", tag: "span", label: "Price" }), moved);
  assert.equal(findPart(documentOf(relaid), { selector: "#gone", tag: "span", label: "Shipping" }), null);
  assert.equal(findPart(documentOf(relaid), { selector: "#gone", tag: "span", label: "Price" }), null, "its own id gone: not another element");
  assert.equal(partLabel(el("button", { "aria-label": "Play" })), "Play");
});

test("the popout fits the part and keeps it at the window's corner", () => {
  const rect = { x: 100, y: 300, width: 200, height: 100 };
  assert.equal(fitZoom(rect, { width: 400, height: 400 }), 2);
  assert.equal(fitZoom(rect, { width: 100, height: 100 }), 0.5);
  assert.equal(fitZoom({ width: 0, height: 0 }, { width: 10, height: 10 }), 1);
  assert.equal(clipTransform(rect, 1), "translate(-100px, -300px) scale(1)");
  assert.equal(clipTransform(rect, 2, { width: 400, height: 400 }), "translate(-200px, -500px) scale(2)");
  assert.deepEqual(popoutSize(rect), { width: 200, height: 100, zoom: 1 });
  assert.deepEqual(popoutSize({ x: 0, y: 0, width: 1280, height: 400 }), { width: 640, height: 200, zoom: 0.5 });
  assert.deepEqual(popoutSize({ x: 0, y: 0, width: 40, height: 20 }), { width: 160, height: 90, zoom: 1 });
  assert.ok(rectMoved(rect, { ...rect, y: 320 }) && !rectMoved(rect, { ...rect, y: 300.2 }));
});

test("watch conditions tell you once, when they become true", () => {
  assert.equal(parseNumber("$1,299.50"), 1299.5);
  assert.equal(parseNumber("−3 °C"), -3);
  assert.equal(parseNumber("none"), null);
  const any = { condition: { kind: "any" } };
  assert.deepEqual(evaluateWatch(any, null, "42"), { notify: false, changed: false, reason: "first" });
  assert.equal(evaluateWatch(any, "42", "42").notify, false);
  assert.equal(evaluateWatch(any, "42", "43").notify, true);
  assert.equal(evaluateWatch(any, "42", null).reason, "missing");
  const above = { condition: { kind: "above", value: 50 } };
  assert.equal(evaluateWatch(above, "Price 42", "Price 49").notify, false);
  assert.equal(evaluateWatch(above, "Price 49", "Price 51").notify, true);
  assert.equal(evaluateWatch(above, "Price 51", "Price 60").notify, false, "already above: no repeat");
  const below = { condition: { kind: "below", value: "10" } };
  assert.equal(evaluateWatch(below, "12", "9").notify, true);
  const contains = { condition: { kind: "contains", value: "In stock" } };
  assert.equal(evaluateWatch(contains, "Sold out", "in stock now").notify, true);
  assert.equal(evaluateWatch(contains, "Sold out", "Back soon").notify, false);
  assert.equal(conditionLabel({ kind: "above", value: 50 }), "When a number goes above 50");
});

test("diffs and schedules", () => {
  assert.deepEqual(textDiff("Price 42 today", "Price 37 today"),
    [{ op: "same", text: "Price " }, { op: "remove", text: "42" }, { op: "add", text: "37" }, { op: "same", text: " today" }]);
  assert.equal(diffSummary("Price 42", "Price 37"), "42 → 37");
  assert.equal(diffSummary("A", "A B"), "Added: B");
  assert.equal(clampInterval(1), 15);
  assert.equal(clampInterval(10_000), 1440);
  const now = 10_000_000;
  const watches = [
    { id: "a", interval: 15, lastCheckedAt: now - 16 * 60_000 },
    { id: "b", interval: 60, lastCheckedAt: now - 10 * 60_000 },
    { id: "c", interval: 60 },
    { id: "d", interval: 15, paused: true },
  ];
  assert.deepEqual(dueWatches(watches, now).map(watch => watch.id), ["a", "c"]);
  assert.equal(nextCheckAt(watches[1], now), now + 50 * 60_000);
  assert.ok(powerAllows({ onBattery: true, level: 80 }) && powerAllows(null));
  assert.ok(!powerAllows({ lowPower: true }) && !powerAllows({ onBattery: true, level: 12 }));
});

test("a tab sends its page, scroll, form contents and container", () => {
  const state = {
    entries: [{ url: "https://example.com/a", title: "A" }, { url: "https://example.com/form", title: "Form" }], index: 2,
    scroll: { scroll: "0,1200" }, formdata: { id: { name: "Ada" }, url: "https://example.com/form" }, userContextId: 2,
  };
  const item = itemFromTabState(state, "Work");
  assert.deepEqual(item, { url: "https://example.com/form", title: "Form", scroll: "0,1200",
    formdata: { id: { name: "Ada" }, url: "https://example.com/form" }, container: "Work" });
  assert.equal(itemFromTabState({ entries: [{ url: "about:lima" }], index: 1 }), null);
  const back = tabStateFromItem(item, 3);
  assert.deepEqual(back.scroll, { scroll: "0,1200" });
  assert.equal(back.formdata.id.name, "Ada");
  assert.equal(back.userContextId, 3);
  assert.equal(handoffWords("Liam's MacBook", 3), "Liam's MacBook sent 3 tabs");
  assert.equal(handoffWords("Studio", 1), "Studio sent a tab");
  assert.equal(handoffWords("", 2, "Trip"), "Another Mac sent the folder Trip");
});
