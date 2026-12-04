/* Censor Mode's text scrambler, shared by pages (LimaCensorChild) and the
 * browser's own chrome (LimaCensor). Pure, so it's tested in Node.
 *
 * Every letter and digit becomes a random one of about the same width and
 * the same kind (case, script), so lines wrap where they did. Spaces,
 * punctuation and emoji stay, so the page keeps its shape. The result has
 * exactly as many UTF-16 code units as the original, so offsets into it
 * (a selection, a caret) still line up. */

const NARROW_LOWER = "fijlrt";
const WIDE_LOWER = "mw";
const NORMAL_LOWER = "abcdeghknopqsuvxyz";
const NARROW_UPPER = "IJ";
const WIDE_UPPER = "MW";
const NORMAL_UPPER = "ABCDEFGHKLNOPQRSTUVXYZ";
const DIGITS = "0123456789";

const classOf = (narrow, wide, normal) => char => (narrow.includes(char) ? narrow : wide.includes(char) ? wide : normal);
const lowerClass = classOf(NARROW_LOWER, WIDE_LOWER, NORMAL_LOWER);
const upperClass = classOf(NARROW_UPPER, WIDE_UPPER, NORMAL_UPPER);

/** Ranges of other scripts: a letter from one becomes another from it. */
const RANGES = [
  [0x4e00, 0x9fa5], // CJK ideographs
  [0x3041, 0x3096], // Hiragana
  [0x30a1, 0x30fa], // Katakana
  [0xac00, 0xd7a3], // Hangul syllables
  [0x0430, 0x044f], // Cyrillic lower
  [0x0410, 0x042f], // Cyrillic upper
  [0x03b1, 0x03c9], // Greek lower
  [0x0391, 0x03a9], // Greek upper (0x03a2 is unassigned; see below)
  [0x05d0, 0x05ea], // Hebrew
  [0x0627, 0x064a], // Arabic
];

const LETTER = /\p{L}|\p{N}/u;

/** `random()` returns [0, 1); injectable for tests. */
export function scrambleChar(char, random = Math.random) {
  const pick = set => set[Math.floor(random() * set.length)];
  if (char >= "a" && char <= "z") return pick(lowerClass(char));
  if (char >= "A" && char <= "Z") return pick(upperClass(char));
  if (char >= "0" && char <= "9") return pick(DIGITS);
  const code = char.charCodeAt(0);
  for (const [start, end] of RANGES) {
    if (code >= start && code <= end) {
      const next = start + Math.floor(random() * (end - start + 1));
      return String.fromCharCode(next === 0x03a2 ? 0x03a3 : next);
    }
  }
  if (!LETTER.test(char)) return char;
  // Other letters (é, ß, ø, Devanagari…): a Latin letter of the same case.
  return char.toLowerCase() !== char ? pick(NORMAL_UPPER) : pick(NORMAL_LOWER);
}

/** The scrambled text: same length, same spaces and punctuation. */
export function scrambleText(text, random = Math.random) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // A surrogate pair (emoji and other astral characters) stays as it is.
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      out += text[i] + text[i + 1];
      i++;
      continue;
    }
    out += scrambleChar(text[i], random);
  }
  return out;
}

/** Whether there's anything to scramble (skip whitespace-only nodes). */
export const hasLetters = text => LETTER.test(text);

/** Elements whose text isn't shown, or is the value of a form control. */
export const SKIPPED_ELEMENTS = new Set(["script", "style", "noscript", "template", "textarea", "title", "option", "iframe", "object"]);

/** Which check comes first when you turn Censor Mode off, from what's set
 * up and the method you used last (only its name is kept): "mac" for
 * macOS's Touch ID or password prompt, "pin" for the PIN field. */
export function firstCheck({ pinSet = false, biometrics = false, method = "" } = {}) {
  if (!pinSet) return "mac";
  if (method === "touchid") return biometrics ? "mac" : "pin";
  if (method === "password") return "mac";
  return "pin";
}
