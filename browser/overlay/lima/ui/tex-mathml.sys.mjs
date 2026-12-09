/* TeX to MathML, for math in notes. Gecko draws MathML itself, so math
 * renders offline with no fonts or scripts to load. This reads the TeX people
 * write in notes (fractions, roots, scripts, Greek, operators, big operators
 * with limits, accents, fonts, matrices, cases, \left…\right, text and
 * spacing); anything it doesn't know shows as an error in place, never as a
 * blank. Pure: no DOM, so `browser/tests` runs it in Node. */

const GREEK = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ",
  iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", omicron: "ο", pi: "π", varpi: "ϖ", rho: "ρ", varrho: "ϱ",
  sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ", phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};
const OPERATORS = {
  cdot: "⋅", times: "×", div: "÷", pm: "±", mp: "∓", ast: "∗", star: "⋆", circ: "∘", bullet: "∙",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", equiv: "≡", sim: "∼", simeq: "≃", cong: "≅", propto: "∝",
  ll: "≪", gg: "≫", prec: "≺", succ: "≻", mid: "∣", parallel: "∥", perp: "⊥",
  in: "∈", notin: "∉", ni: "∋", subset: "⊂", supset: "⊃", subseteq: "⊆", supseteq: "⊇", cup: "∪", cap: "∩", setminus: "∖",
  wedge: "∧", land: "∧", vee: "∨", lor: "∨", neg: "¬", lnot: "¬", forall: "∀", exists: "∃", nexists: "∄",
  to: "→", rightarrow: "→", leftarrow: "←", gets: "←", leftrightarrow: "↔", Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔",
  implies: "⟹", iff: "⟺", mapsto: "↦", uparrow: "↑", downarrow: "↓", longrightarrow: "⟶", longleftarrow: "⟵",
  ldots: "…", cdots: "⋯", vdots: "⋮", ddots: "⋱", dots: "…", colon: ":", vert: "|", Vert: "‖",
  langle: "⟨", rangle: "⟩", lfloor: "⌊", rfloor: "⌋", lceil: "⌈", rceil: "⌉", lbrace: "{", rbrace: "}",
};
const IDENTIFIERS = { infty: "∞", partial: "∂", nabla: "∇", emptyset: "∅", varnothing: "∅", hbar: "ℏ", ell: "ℓ", Re: "ℜ", Im: "ℑ",
  aleph: "ℵ", angle: "∠", triangle: "△", prime: "′", degree: "°" };
const BIG = { sum: "∑", prod: "∏", coprod: "∐", int: "∫", iint: "∬", iiint: "∭", oint: "∮", bigcup: "⋃", bigcap: "⋂", bigvee: "⋁", bigwedge: "⋀", bigoplus: "⨁", bigotimes: "⨂" };
const INTEGRALS = new Set(["int", "iint", "iiint", "oint"]);
const FUNCTIONS = ["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "lg", "exp",
  "det", "dim", "ker", "deg", "gcd", "arg", "Pr", "hom", "mod"];
const LIMITS = ["lim", "max", "min", "sup", "inf", "limsup", "liminf", "argmax", "argmin"];
const ACCENTS = { hat: "^", widehat: "^", bar: "¯", overline: "¯", vec: "→", dot: "˙", ddot: "¨", tilde: "~", widetilde: "~", check: "ˇ", breve: "˘", acute: "´", grave: "`", overrightarrow: "→" };
const UNDER = { underline: "_", underbrace: "⏟" };
const FONTS = { mathbb: "double-struck", mathbf: "bold", mathit: "italic", mathrm: "normal", mathcal: "script", mathscr: "script", mathfrak: "fraktur", mathsf: "sans-serif", mathtt: "monospace", boldsymbol: "bold-italic", operatorname: "normal" };
const SPACES = { ",": "0.1667em", ":": "0.2222em", ";": "0.2778em", "!": "-0.1667em", " ": "0.25em", quad: "1em", qquad: "2em", enspace: "0.5em" };
const ENVIRONMENTS = { matrix: ["", ""], pmatrix: ["(", ")"], bmatrix: ["[", "]"], Bmatrix: ["{", "}"], vmatrix: ["|", "|"], Vmatrix: ["‖", "‖"],
  cases: ["{", ""], aligned: ["", ""], align: ["", ""], "align*": ["", ""], gathered: ["", ""], array: ["", ""], smallmatrix: ["", ""] };
const DELIMITERS = { "(": "(", ")": ")", "[": "[", "]": "]", "|": "|", ".": "", "\\{": "{", "\\}": "}", "\\langle": "⟨", "\\rangle": "⟩",
  "\\|": "‖", "\\lfloor": "⌊", "\\rfloor": "⌋", "\\lceil": "⌈", "\\rceil": "⌉", "\\vert": "|", "\\Vert": "‖", "/": "/" };

const escape = text => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const tag = (name, inner, attrs = "") => `<${name}${attrs}>${inner}</${name}>`;
const row = parts => parts.length === 1 ? parts[0] : tag("mrow", parts.join(""));

/** Splits TeX into tokens: commands (\frac, \{, \,), single characters,
 * runs of digits, and whitespace (which TeX ignores in math). */
export function tokenize(tex) {
  const tokens = [];
  const source = String(tex ?? "");
  for (let i = 0; i < source.length;) {
    const char = source[i];
    if (char === "\\") {
      const word = /^\\([A-Za-z]+\*?)/.exec(source.slice(i));
      if (word) { tokens.push({ type: "command", value: word[1] }); i += word[0].length; continue; }
      tokens.push({ type: "command", value: source[i + 1] ?? "\\" });
      i += 2;
      continue;
    }
    if (/\s/.test(char)) { tokens.push({ type: "space", value: " " }); while (/\s/.test(source[i] ?? "")) i++; continue; }
    const number = /^\d+(?:\.\d+)?/.exec(source.slice(i));
    if (number) { tokens.push({ type: "number", value: number[0] }); i += number[0].length; continue; }
    tokens.push({ type: "char", value: char });
    i++;
  }
  return tokens;
}

class Parser {
  constructor(tex, display) {
    this.tokens = tokenize(tex);
    this.at = 0;
    this.display = display;
  }
  // Spaces count only inside \text{…}.
  peek() { while (this.tokens[this.at]?.type === "space") this.at++; return this.tokens[this.at]; }
  next() { this.peek(); return this.tokens[this.at++]; }
  fail(message) { throw new Error(message); }

  /** A sequence up to `}`, `&`, `\\`, `\right`, `\end` or the end. */
  list(stops = []) {
    const parts = [];
    for (;;) {
      const token = this.peek();
      if (!token) break;
      if (token.type === "char" && (token.value === "}" || stops.includes(token.value))) break;
      if (token.type === "command" && (["right", "end", "\\"].includes(token.value) || stops.includes(`\\${token.value}`))) break;
      parts.push(this.scripted());
    }
    return parts;
  }

  /** One atom with any ^ and _ after it. */
  scripted() {
    const start = this.peek();
    let base = this.atom();
    let sub = null, sup = null;
    for (;;) {
      const token = this.peek();
      if (token?.type === "char" && token.value === "'") {
        // f' is f with a prime as a superscript.
        let primes = "";
        while (this.peek()?.type === "char" && this.peek().value === "'") { this.next(); primes += "′"; }
        sup = sup ? row([sup, tag("mo", primes)]) : tag("mo", primes);
        continue;
      }
      if (token?.type !== "char" || (token.value !== "^" && token.value !== "_")) break;
      this.next();
      const script = this.argument();
      if (token.value === "^") sup = sup ? this.fail("Two superscripts in a row: use braces, like x^{ab}.") : script;
      else sub = sub ? this.fail("Two subscripts in a row: use braces, like x_{ab}.") : script;
    }
    if (!sub && !sup) return base;
    const big = start?.type === "command" && (BIG[start.value] || LIMITS.includes(start.value));
    const limits = big && this.display && !INTEGRALS.has(start.value);
    if (limits) {
      if (sub && sup) return tag("munderover", base + sub + sup);
      return sub ? tag("munder", base + sub) : tag("mover", base + sup);
    }
    if (sub && sup) return tag("msubsup", base + sub + sup);
    return sub ? tag("msub", base + sub) : tag("msup", base + sup);
  }

  /** A command's argument: a {group} or a single token. */
  argument() {
    const token = this.peek();
    if (!token) this.fail("Something is missing at the end.");
    if (token.type === "char" && token.value === "{") return this.group();
    // \frac12 is 1 over 2: an argument is one digit.
    if (token.type === "number" && token.value.length > 1) {
      this.tokens.splice(this.at, 1, { type: "number", value: token.value[0] }, { type: "number", value: token.value.slice(1) });
    }
    return this.atom();
  }

  group() {
    this.next();
    const parts = this.list();
    if (this.peek()?.type !== "char" || this.peek().value !== "}") this.fail("A { has no matching }.");
    this.next();
    return parts.length ? row(parts) : tag("mrow", "");
  }

  /** The raw text inside {…} (for \text and \begin{…}). */
  rawGroup() {
    if (this.peek()?.type !== "char" || this.peek().value !== "{") this.fail("Expected { here.");
    this.next();
    let depth = 0, text = "";
    for (;;) {
      const token = this.tokens[this.at++];
      if (!token) this.fail("A { has no matching }.");
      if (token.type === "char" && token.value === "{") depth++;
      if (token.type === "char" && token.value === "}") { if (!depth) break; depth--; }
      text += token.type === "command" ? (/^[A-Za-z]/.test(token.value) ? `\\${token.value} ` : token.value) : token.value;
    }
    return text;
  }

  optional() {
    if (this.peek()?.type !== "char" || this.peek().value !== "[") return null;
    this.next();
    const parts = this.list(["]"]);
    if (this.peek()?.value !== "]") this.fail("A [ has no matching ].");
    this.next();
    return row(parts);
  }

  delimiter() {
    const token = this.next();
    if (!token) this.fail("\\left and \\right need a bracket after them.");
    const key = token.type === "command" ? `\\${token.value}` : token.value;
    if (!(key in DELIMITERS)) this.fail(`“${key}” can't follow \\left or \\right.`);
    return DELIMITERS[key];
  }

  atom() {
    const token = this.next();
    if (!token) this.fail("Something is missing at the end.");
    if (token.type === "number") return tag("mn", escape(token.value));
    if (token.type === "char") {
      const char = token.value;
      if (char === "{") { this.at--; return this.group(); }
      if (char === "}") this.fail("A } has no matching {.");
      if (char === "^" || char === "_") this.fail(`${char === "^" ? "A superscript" : "A subscript"} needs something before it.`);
      if (char === "&") this.fail("& only works inside a matrix or aligned block.");
      if (/[A-Za-z]/.test(char)) return tag("mi", char);
      if (char === "~") return tag("mspace", "", ' width="0.25em"');
      if (/[()[\]]/.test(char)) return tag("mo", escape(char), ' stretchy="false"');
      return tag("mo", escape(char === "-" ? "−" : char === "*" ? "∗" : char));
    }
    const name = token.value;
    if (name in GREEK) return tag("mi", GREEK[name], /^[A-Z]/.test(name) ? ' mathvariant="normal"' : "");
    if (name in IDENTIFIERS) return tag("mi", IDENTIFIERS[name], ' mathvariant="normal"');
    if (name in OPERATORS) return tag("mo", escape(OPERATORS[name]));
    if (name in BIG) return tag("mo", BIG[name], this.display ? ' largeop="true"' : ' largeop="false"');
    if (FUNCTIONS.includes(name)) return tag("mi", name, ' mathvariant="normal"') + tag("mo", "&#x2061;");
    if (LIMITS.includes(name)) return tag("mo", name.replace(/^arg(max|min)$/, "arg $1"), ' movablelimits="true" form="prefix"');
    if (name in SPACES) return tag("mspace", "", ` width="${SPACES[name]}"`);
    if (name === "{" || name === "}" || name === "%" || name === "$" || name === "#" || name === "_" || name === "&") return tag("mo", escape(name));
    if (name === "|") return tag("mo", "‖");
    switch (name) {
      case "frac": case "dfrac": case "tfrac": case "cfrac": {
        const top = this.argument(), bottom = this.argument();
        const frac = tag("mfrac", top + bottom);
        return name === "dfrac" ? tag("mstyle", frac, ' displaystyle="true"') : name === "tfrac" ? tag("mstyle", frac, ' displaystyle="false"') : frac;
      }
      case "binom": case "dbinom": case "tbinom": {
        const top = this.argument(), bottom = this.argument();
        return row([tag("mo", "("), tag("mfrac", top + bottom, ' linethickness="0"'), tag("mo", ")")]);
      }
      case "sqrt": {
        const index = this.optional();
        const body = this.argument();
        return index ? tag("mroot", body + index) : tag("msqrt", body);
      }
      case "text": case "textrm": case "textit": case "textbf": case "mbox": case "textnormal":
        return tag("mtext", escape(this.rawGroup().replace(/\\([{}$%&#_])/g, "$1")));
      case "left": {
        const open = this.delimiter();
        const inner = this.list();
        if (this.peek()?.type !== "command" || this.peek().value !== "right") this.fail("A \\left has no matching \\right.");
        this.next();
        const close = this.delimiter();
        return row([open ? tag("mo", escape(open), ' fence="true" stretchy="true"') : "", ...inner, close ? tag("mo", escape(close), ' fence="true" stretchy="true"') : ""].filter(Boolean));
      }
      case "right": this.fail("A \\right has no matching \\left.");
      // falls through (fail throws)
      case "begin": return this.environment();
      case "end": this.fail("An \\end has no matching \\begin.");
      // falls through
      case "not": {
        const negated = this.atom();
        return tag("mo", escape(negated.replace(/<[^>]+>/g, "")) + "̸");
      }
      case "big": case "Big": case "bigg": case "Bigg": case "bigl": case "bigr": case "Bigl": case "Bigr": {
        const delimiter = this.delimiter();
        return tag("mo", escape(delimiter), ` stretchy="false" minsize="${name.startsWith("bigg") || name.startsWith("Bigg") ? 2.4 : name.startsWith("Big") ? 1.8 : 1.2}em"`);
      }
      case "displaystyle": return tag("mstyle", row(this.list()), ' displaystyle="true"');
      case "limits": case "nolimits": return "";
      default:
    }
    if (name in ACCENTS) {
      const body = this.argument();
      return tag("mover", body + tag("mo", ACCENTS[name], ' stretchy="' + (/^(wide|overline|overrightarrow)/.test(name) ? "true" : "false") + '"'), ' accent="true"');
    }
    if (name in UNDER) {
      const body = this.argument();
      return tag("munder", body + tag("mo", UNDER[name], ' stretchy="true"'), ' accentunder="true"');
    }
    if (name in FONTS) {
      if (name === "operatorname") return tag("mi", escape(this.rawGroup().trim()), ' mathvariant="normal"') + tag("mo", "&#x2061;");
      const body = this.argument();
      return tag("mstyle", body, ` mathvariant="${FONTS[name]}"`).replace(/<mi>([^<]+)<\/mi>/g, (_, text) => `<mi mathvariant="${FONTS[name]}">${text}</mi>`);
    }
    this.fail(`Lima doesn't know \\${name}.`);
  }

  environment() {
    const name = this.rawGroup().trim();
    if (!(name in ENVIRONMENTS)) this.fail(`Lima doesn't know the ${name} environment.`);
    // An array's column spec ({cc|l}) isn't drawn; skip it.
    if (name === "array" && this.peek()?.value === "{") this.rawGroup();
    const rows = [[]];
    for (;;) {
      const cell = this.list(["&"]);
      rows.at(-1).push(cell);
      const token = this.next();
      if (!token) this.fail(`\\begin{${name}} has no matching \\end{${name}}.`);
      if (token.type === "char" && token.value === "&") continue;
      if (token.type === "command" && token.value === "\\") { rows.push([]); continue; }
      if (token.type === "command" && token.value === "end") {
        const closing = this.rawGroup().trim();
        if (closing !== name) this.fail(`\\begin{${name}} ends with \\end{${closing}}.`);
        break;
      }
      this.fail(`Unexpected ${token.value} inside \\begin{${name}}.`);
    }
    // A trailing \\ leaves an empty last row.
    if (rows.length > 1 && rows.at(-1).length === 1 && !rows.at(-1)[0].length) rows.pop();
    const aligned = ["aligned", "align", "align*"].includes(name);
    const cases = name === "cases";
    const table = tag("mtable", rows.map(cells => tag("mtr", cells.map((cell, index) => tag("mtd", row(cell.length ? cell : [""]),
      aligned ? ` columnalign="${index % 2 ? "left" : "right"}"` : cases ? ' columnalign="left"' : "")).join(""))).join(""),
    aligned ? ' displaystyle="true" columnspacing="0em 2em"' : cases ? ' columnalign="left"' : "");
    const [open, close] = ENVIRONMENTS[name];
    return row([open ? tag("mo", escape(open), ' fence="true" stretchy="true"') : "", table, close ? tag("mo", escape(close), ' fence="true" stretchy="true"') : ""].filter(Boolean));
  }
}

/** TeX as a MathML string: `{ mathml, error }`. On an error the MathML is
 * the TeX itself shown as an error, so nothing disappears. */
export function texToMathML(tex, { display = false } = {}) {
  const source = String(tex ?? "").trim();
  const open = `<math xmlns="http://www.w3.org/1998/Math/MathML"${display ? ' display="block"' : ""}>`;
  if (source.length > 4000) return { mathml: `${open}<merror><mtext>${escape(source.slice(0, 60))}…</mtext></merror></math>`, error: "This formula is too long." };
  try {
    const parser = new Parser(source, display);
    const parts = parser.list();
    if (parser.peek()) {
      const left = parser.peek();
      parser.fail(left.value === "}" ? "A } has no matching {." : left.value === "right" ? "A \\right has no matching \\left." :
        left.value === "end" ? "An \\end has no matching \\begin." : "A line break (\\\\) only works inside a matrix or aligned block.");
    }
    const annotation = `<annotation encoding="application/x-tex">${escape(source)}</annotation>`;
    return { mathml: `${open}<semantics>${row(parts.length ? parts : [tag("mrow", "")])}${annotation}</semantics></math>`, error: null };
  } catch (error) {
    return { mathml: `${open}<merror><mtext>${escape(source)}</mtext></merror></math>`, error: error.message };
  }
}

// MARK: Finding math in text

/** Inline math in a line of text, `$…$`, by Pandoc's rule: the opening $
 * has a non-space after it, the closing $ a non-space before it and no
 * digit after it, so "$5 and $10" stays text. Returns [{ from, to, tex }]. */
export function findInlineMath(text) {
  const out = [];
  const value = String(text ?? "");
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== "$" || value[i + 1] === "$" || value[i - 1] === "$" || value[i - 1] === "\\") continue;
    if (!value[i + 1] || /\s/.test(value[i + 1])) continue;
    for (let j = i + 1; j < value.length && j - i <= 1000; j++) {
      if (value[j] === "\n") break;
      if (value[j] !== "$" || value[j - 1] === "\\") continue;
      if (/\s/.test(value[j - 1]) || /\d/.test(value[j + 1] ?? "") || value[j + 1] === "$") break;
      out.push({ from: i, to: j + 1, tex: value.slice(i + 1, j) });
      i = j;
      break;
    }
  }
  return out;
}
