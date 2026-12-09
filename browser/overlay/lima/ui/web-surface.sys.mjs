/* The toolbar takes on the colour at the top of the page, like Safari's
 * tinted toolbar (LimaWebSurface.sys.mjs, LimaWebSurfaceChild.sys.mjs).
 * Pure, so `browser/tests` runs it in Node. Colours are { r, g, b, a } with
 * channels 0–255 and alpha 0–1. */

export const DARK_INK = { r: 28, g: 28, b: 30, a: 1 };
export const LIGHT_INK = { r: 245, g: 245, b: 247, a: 1 };
const BLACK = { r: 0, g: 0, b: 0, a: 1 };
const WHITE = { r: 255, g: 255, b: 255, a: 1 };
/** How strongly the address field shows over the tint. */
export const FIELD_ALPHA = 0.1;
export const FIELD_HOVER_ALPHA = 0.15;
/** WCAG AA for text, and for icons and other non-text controls. */
export const TEXT_CONTRAST = 4.5;
export const ICON_CONTRAST = 3;

/** `top` painted over `bottom` (`bottom` opaque). */
export function over(top, bottom) {
  const a = top.a ?? 1;
  const mix = channel => Math.round(top[channel] * a + bottom[channel] * (1 - a));
  return { r: mix("r"), g: mix("g"), b: mix("b"), a: 1 };
}

/** Layers listed top first, as hit testing returns them, flattened onto `canvas`. */
export function flatten(layers, canvas) {
  return layers.reduceRight((below, layer) => over(layer, below), { ...canvas, a: 1 });
}

function linear(channel) {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance. */
export function luminance({ r, g, b }) {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG contrast ratio, 1–21. */
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** HSL saturation and lightness, 0–1. */
export function saturationLightness({ r, g, b }) {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255;
  const lightness = (max + min) / 2;
  const saturation = max === min ? 0 : (max - min) / (1 - Math.abs(2 * lightness - 1));
  return { saturation, lightness };
}

export const css = ({ r, g, b, a = 1 }) => a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+a.toFixed(3)})`;
export const key = color => color ? `${color.r},${color.g},${color.b}` : "";

/** Colours that differ by less than this read as the same. */
export function sameColor(a, b, tolerance = 6) {
  if (!a || !b) return a === b;
  return Math.abs(a.r - b.r) <= tolerance && Math.abs(a.g - b.g) <= tolerance && Math.abs(a.b - b.b) <= tolerance;
}

/** The first `<meta name="theme-color">` whose `media` matches.
 * `metas` is [{ content, media }]; `matches(media)` evaluates a query;
 * `parse(text)` turns CSS colour text into a colour or null. */
export function themeColor(metas, matches, parse) {
  for (const { content, media } of metas) {
    if (media && !matches(media)) continue;
    const color = content && parse(content.trim());
    if (color && color.a > 0) return color.a >= 1 ? color : null;
  }
  return null;
}

/** The colour most samples agree on, or null when they don't. A sample
 * that hit an image (a photo, a gradient or a video under the toolbar)
 * agrees with nothing. */
export function agree(samples) {
  const colors = samples.filter(sample => sample && sample !== "image");
  for (const color of colors) {
    if (colors.filter(other => sameColor(color, other)).length * 2 > samples.length) return color;
  }
  return null;
}

/** The colour at the top of a CSS gradient (a computed background-image,
 * colours as rgb()), or "image" when the top isn't one colour: a
 * top-to-bottom gradient starts with its first stop, bottom-to-top with its
 * last, and any other gradient counts only when its colours are alike. */
export function gradientTop(text, parse) {
  const value = String(text ?? "").trim();
  const match = /^(?:-moz-)?linear-gradient\((.*)\)$/s.exec(value);
  if (!match || /\)\s*,\s*(?:-moz-)?(?:linear|radial|conic|repeating)-gradient|url\(/.test(value)) return "image";
  const body = match[1];
  const colors = (body.match(/rgba?\([^)]*\)/g) ?? []).map(parse).filter(Boolean);
  if (colors.length < 1) return "image";
  const head = body.split(/,(?![^(]*\))/)[0].trim();
  const direction = /rgba?\(|#|^[a-z]+$/i.test(head) && !/^to\b|deg|turn|rad/.test(head) ? "to bottom" : head;
  const opaque = color => color.a >= 0.99 ? color : null;
  if (direction === "to bottom" || /^180deg$/.test(direction)) return opaque(colors[0]) ?? "image";
  if (direction === "to top" || /^0deg$/.test(direction)) return opaque(colors.at(-1)) ?? "image";
  if (colors.every(color => sameColor(color, colors[0], 18))) {
    const mix = channel => Math.round(colors.reduce((sum, color) => sum + color[channel], 0) / colors.length);
    return opaque({ r: mix("r"), g: mix("g"), b: mix("b"), a: Math.min(...colors.map(color => color.a)) }) ?? "image";
  }
  return "image";
}

/** The colour most of a strip of pixels shares, or null when it's a
 * picture. `pixels` are { r, g, b } read along the top of the page. */
export function dominant(pixels, share = 0.7, tolerance = 10) {
  if (!pixels.length) return null;
  let best = null, most = 0;
  const step = Math.max(1, Math.floor(pixels.length / 24));
  for (let index = 0; index < pixels.length; index += step) {
    const near = pixels.filter(pixel => sameColor(pixel, pixels[index], tolerance));
    if (near.length > most) { most = near.length; best = near; }
  }
  if (most < pixels.length * share) return null;
  const mix = channel => Math.round(best.reduce((sum, pixel) => sum + pixel[channel], 0) / best.length);
  return { r: mix("r"), g: mix("g"), b: mix("b"), a: 1 };
}

/** The colour at the top of the page as it's painted: the rows of pixels
 * just under the top edge (past a hairline) first, then the edge itself,
 * each read left to right. null when neither is mostly one colour (a photo,
 * a sideways gradient, a dialog over a dimmed page): the neutral toolbar. */
export function paintedTop(rows, share = 0.7, tolerance = 10) {
  for (const row of rows ?? []) {
    const color = dominant(row ?? [], share, tolerance);
    if (color) return color;
  }
  return null;
}

/** Whether a page colour tints the toolbar, or the neutral chrome stays.
 * In Lima's light look a white page already matches the neutral (white)
 * chrome (`darkChrome` false), while an off-white one (MDN's #f7f7f8,
 * Notion's #f6f5f4) tints so the two meet; in the dark look every
 * near-white page tints, or it would sit under a dark toolbar. Neon colours
 * would shout above the page. Greys and dark pages tint. */
export function tintable(color, { darkChrome = false } = {}) {
  if (!color) return false;
  const { saturation, lightness } = saturationLightness(color);
  if (!darkChrome && sameColor(color, WHITE, 5)) return false;
  if (saturation > 0.92 && lightness > 0.38 && lightness < 0.62 && luminance(color) > 0.35) return false;
  return true;
}

/** The darkest alpha of `ink` over `bg`, from `start`, that still reaches `ratio`. */
function alphaFor(ink, bg, ratio, start) {
  for (let alpha = start; alpha < 1; alpha += 0.04) {
    if (contrast(over({ ...ink, a: alpha }, bg), bg) >= ratio) return +alpha.toFixed(2);
  }
  return 1;
}

/** Toolbar colours for a tint: text and icons that read on it (WCAG AA,
 * 4.5:1 for text on the toolbar and inside the address field), and the
 * field's own fill. */
export function toolbarColors(bg) {
  // The field is a wash of the ink over the tint, or of its opposite where
  // that's what keeps the text readable (white text on a mid blue).
  const options = [];
  // Whichever of dark and light ink stands out more, then pure black or white.
  const inks = contrast(DARK_INK, bg) >= contrast(LIGHT_INK, bg) ? [DARK_INK, BLACK, LIGHT_INK, WHITE] : [LIGHT_INK, WHITE, DARK_INK, BLACK];
  for (const ink of inks) {
    const opposite = luminance(ink) > 0.5 ? BLACK : WHITE;
    for (const wash of [ink, opposite]) {
      const field = over({ ...wash, a: FIELD_ALPHA }, bg);
      options.push({ ink, wash, field, worst: Math.min(contrast(ink, bg), contrast(ink, field)) });
    }
  }
  const best = options.find(option => option.worst >= TEXT_CONTRAST)
    ?? options.reduce((a, b) => (b.worst > a.worst ? b : a));
  const { ink, wash, field } = best;
  return {
    tone: luminance(ink) > 0.5 ? "dark" : "light",
    background: css(bg),
    ink: css(ink),
    icon: css({ ...ink, a: alphaFor(ink, bg, ICON_CONTRAST, 0.72) }),
    secondary: css({ ...ink, a: alphaFor(ink, field, TEXT_CONTRAST, 0.6) }),
    field: css({ ...wash, a: FIELD_ALPHA }),
    fieldHover: css({ ...wash, a: FIELD_HOVER_ALPHA }),
    contrast: +best.worst.toFixed(2),
  };
}
