import assert from "node:assert/strict";
import test from "node:test";
import { agree, contrast, dominant, flatten, gradientTop, ICON_CONTRAST, paintedTop, sameColor, TEXT_CONTRAST, themeColor, tintable, toolbarColors } from "../overlay/lima/ui/web-surface.sys.mjs";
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

test("in Lima's dark look a near-white page tints, so a white page never sits under a dark toolbar", () => {
  assert.ok(tintable(rgb(255, 255, 255), { darkChrome: true }));
  assert.ok(tintable(rgb(246, 245, 244), { darkChrome: true }));
  // In the light look, white stays neutral; an off-white tints so the toolbar meets it.
  assert.equal(tintable(rgb(252, 252, 252)), false);
  assert.ok(tintable(rgb(247, 247, 248)));
  assert.ok(tintable(rgb(246, 245, 244)));
  assert.equal(tintable(rgb(0, 255, 0), { darkChrome: true }), false);
});

test("the painted top: just under the edge first, then the edge; busy rows give none", () => {
  const row = (color, count = 40) => Array(count).fill(color);
  const navy = { r: 40, g: 53, b: 147 }, red = { r: 255, g: 23, b: 68 };
  // A thin accent line at the very top, the header under it: the header.
  assert.deepEqual(paintedTop([row(navy), row(red)]), rgb(40, 53, 147));
  // Under the edge is busy (a photo), the edge itself one colour: the edge.
  const photo = Array.from({ length: 40 }, (_, index) => ({ r: index * 6, g: 255 - index * 6, b: index * 3 }));
  assert.deepEqual(paintedTop([photo, row(red)]), rgb(255, 23, 68));
  // A dialog over a dimmed page: grey, white, grey.
  const dialog = [...row({ r: 128, g: 128, b: 128 }, 10), ...row({ r: 255, g: 255, b: 255 }, 20), ...row({ r: 128, g: 128, b: 128 }, 10)];
  assert.equal(paintedTop([dialog, dialog]), null);
  assert.equal(paintedTop(null), null);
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

test("a gradient at the top gives its top colour; a busy one gives none", () => {
  assert.deepEqual(gradientTop("linear-gradient(rgb(27, 94, 32), rgb(165, 214, 167))", parseRGBA), rgb(27, 94, 32));
  assert.deepEqual(gradientTop("linear-gradient(180deg, rgb(27, 94, 32) 0%, rgb(0, 0, 0) 100%)", parseRGBA), rgb(27, 94, 32));
  assert.deepEqual(gradientTop("linear-gradient(to top, rgb(1, 2, 3), rgb(27, 94, 32))", parseRGBA), rgb(27, 94, 32));
  assert.deepEqual(gradientTop("linear-gradient(90deg, rgb(20, 20, 20), rgb(24, 24, 24))", parseRGBA), rgb(22, 22, 22));
  assert.equal(gradientTop("linear-gradient(90deg, rgb(255, 81, 47), rgb(221, 36, 118))", parseRGBA), "image");
  assert.equal(gradientTop("linear-gradient(rgba(0, 0, 0, 0.5), rgb(0, 0, 0))", parseRGBA), "image");
  assert.equal(gradientTop('url("hero.jpg")', parseRGBA), "image");
  assert.equal(gradientTop('linear-gradient(rgb(1, 1, 1), rgb(2, 2, 2)), url("hero.jpg")', parseRGBA), "image");
});

test("a strip of pixels tints only when it's one colour", () => {
  const purple = { r: 106, g: 27, b: 154 };
  assert.deepEqual(dominant([...Array(90).fill(purple), ...Array(10).fill({ r: 255, g: 255, b: 255 })]), rgb(106, 27, 154));
  const photo = Array.from({ length: 100 }, (_, index) => ({ r: index * 2, g: 255 - index * 2, b: index }));
  assert.equal(dominant(photo), null);
  assert.equal(dominant([]), null);
});
