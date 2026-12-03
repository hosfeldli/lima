import assert from "node:assert/strict";
import test from "node:test";
import { agree, contrast, flatten, ICON_CONTRAST, sameColor, TEXT_CONTRAST, themeColor, tintable, toolbarColors } from "../overlay/lima/ui/web-surface.sys.mjs";
import { cleanupSummary, linkHeavy, previewClick, withSite } from "../overlay/lima/ui/site-info.sys.mjs";

const rgb = (r, g, b, a = 1) => ({ r, g, b, a });
const parseCSS = text => {
  const match = /^#([0-9a-f]{6})$/i.exec(text);
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return rgb(value >> 16, (value >> 8) & 255, value & 255);
};
const parseRGBA = text => {
  const [r, g, b, a = 1] = text.match(/[\d.]+/g).map(Number);
  return rgb(r, g, b, a);
};

test("theme-color respects its media query and takes the first match", () => {
  const metas = [{ content: "#111111", media: "(prefers-color-scheme: dark)" }, { content: "#1a73e8", media: "" }];
  assert.deepEqual(themeColor(metas, () => false, parseCSS), rgb(26, 115, 232));
  assert.deepEqual(themeColor(metas, media => media.includes("dark"), parseCSS), rgb(17, 17, 17));
  assert.equal(themeColor([{ content: "not a colour" }], () => true, parseCSS), null);
});

test("the top edge's colour is what most of it agrees on", () => {
  const green = rgb(46, 125, 50);
  assert.deepEqual(agree([green, rgb(47, 126, 50), "image"]), green);
  assert.equal(agree([green, "image", rgb(255, 255, 255)]), null);
  assert.equal(agree(["image", "image", green]), null);
  assert.ok(sameColor(green, rgb(50, 128, 54)));
  // A translucent header over a white page.
  assert.deepEqual(flatten([rgb(0, 0, 0, 0.5)], rgb(255, 255, 255)), rgb(128, 128, 128));
  assert.deepEqual(flatten([rgb(255, 0, 0, 0.5), rgb(0, 0, 255)], rgb(255, 255, 255)), rgb(128, 0, 128));
});

test("near-white and neon pages keep the neutral toolbar; colours, greys and dark pages tint", () => {
  assert.equal(tintable(rgb(255, 255, 255)), false);
  assert.equal(tintable(rgb(250, 250, 250)), false);
  assert.equal(tintable(rgb(0, 255, 0)), false);
  assert.equal(tintable(null), false);
  for (const color of [rgb(26, 115, 232), rgb(46, 125, 50), rgb(11, 37, 69), rgb(18, 18, 18), rgb(235, 235, 235), rgb(255, 0, 0)]) {
    assert.ok(tintable(color), JSON.stringify(color));
  }
});

test("toolbar text always reaches 4.5:1, on the toolbar and in the address field", () => {
  for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) {
    const bg = rgb(r, g, b);
    const colors = toolbarColors(bg);
    const ink = parseRGBA(colors.ink);
    const field = flatten([parseRGBA(colors.field)], bg);
    assert.ok(contrast(ink, bg) >= TEXT_CONTRAST, `${colors.ink} on ${colors.background}`);
    assert.ok(contrast(ink, field) >= TEXT_CONTRAST, `${colors.ink} in the field on ${colors.background}`);
    const icon = flatten([parseRGBA(colors.icon)], bg);
    assert.ok(contrast(icon, bg) >= ICON_CONTRAST, `${colors.icon} icons on ${colors.background}`);
    const secondary = flatten([parseRGBA(colors.secondary)], field);
    assert.ok(contrast(secondary, field) >= TEXT_CONTRAST, `${colors.secondary} on ${colors.background}`);
  }
  assert.equal(toolbarColors(rgb(26, 115, 232)).tone, "dark");
  assert.equal(toolbarColors(rgb(255, 214, 0)).tone, "light");
});

test("the site panel says what cleanup hid, in plain words", () => {
  assert.equal(cleanupSummary({ ai: 3, ads: 2 }), "Lima hid 3 AI answers and 2 ads on this page");
  assert.equal(cleanupSummary({ ai: 1 }), "Lima hid 1 AI answer on this page");
  assert.equal(cleanupSummary({ ai: 1, ads: 1, shorts: 4 }), "Lima hid 1 AI answer, 1 ad and 4 Shorts on this page");
  assert.equal(cleanupSummary({}), null);
  assert.equal(withSite("a.com", "www.google.com", true), "a.com,www.google.com");
  assert.equal(withSite("a.com,www.google.com", "www.google.com", false), "a.com");
  assert.equal(withSite("", "x.com", false), "");
});

test("only a plain ⌥-click on a web link previews, and only on lists of links", () => {
  const click = { button: 0, altKey: true, metaKey: false, ctrlKey: false, shiftKey: false };
  assert.ok(previewClick(click, "https://example.com/"));
  assert.equal(previewClick({ ...click, altKey: false }, "https://example.com/"), false);
  assert.equal(previewClick({ ...click, shiftKey: true }, "https://example.com/"), false);
  assert.equal(previewClick({ ...click, metaKey: true }, "https://example.com/"), false);
  assert.equal(previewClick({ ...click, button: 1 }, "https://example.com/"), false);
  assert.equal(previewClick(click, "javascript:alert(1)"), false);
  assert.ok(linkHeavy({ links: 40, linkText: 900, text: 1500 }));
  assert.equal(linkHeavy({ links: 40, linkText: 900, text: 9000 }), false);
  assert.equal(linkHeavy({ links: 10, linkText: 900, text: 1000 }), false);
});
