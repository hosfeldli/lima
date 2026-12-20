/* Lima's text and code editor, for the document viewer: a plain <textarea>
 * (so typing, ⌘Z, spelling, selection and accessibility are the system's
 * own) over a highlighted copy of the same text. For code: line numbers,
 * the language it detected (you can change it), completion of words and
 * symbols from the file, Tab to indent, Return keeps the indent, ⌘/
 * comments lines. Markdown and plain text wrap like prose. The editing
 * rules are in text-editing.sys.mjs; nothing leaves the page but the text
 * you save. */
import { el } from "./lib.js";
import { codeTokens } from "./note-extras.js";
import { completions, EDITOR_LANGUAGES, indentUnit, markdownTokens, newlineIndent, toggleComment, wordBefore } from "./text-editing.sys.mjs";

const PROSE = new Set(["", "md"]);

/** Fills `code` with `text`, its tokens wrapped in .tok-* spans. */
function paintTokens(code, text, language) {
  const tokens = language === "md" ? markdownTokens(text) : language ? codeTokens(text, language) : [];
  const parts = [];
  let at = 0;
  for (const token of tokens) {
    if (token.from < at) continue;
    if (token.from > at) parts.push(text.slice(at, token.from));
    parts.push(el("span", { class: `tok-${token.kind}`, text: text.slice(token.from, token.to) }));
    at = token.to;
  }
  parts.push(text.slice(at));
  // A trailing line break needs something after it to take up its line.
  parts.push("\n");
  code.replaceChildren(...parts);
}

/**
 * An editor for `text`. `onChange(text)` runs after each edit; the caller
 * owns saving. Returns { node, value, setValue, language, setLanguage, focus }.
 */
export function textEditor({ text = "", language = "", readOnly = false, label = "Text", onChange = null } = {}) {
  let lang = language;
  let unit = indentUnit(text);
  const code = el("code");
  const highlight = el("pre", { class: "te-highlight", "aria-hidden": "true" }, code);
  const input = el("textarea", { class: "te-input", "aria-label": label, spellcheck: PROSE.has(lang) ? "true" : "false",
    autocomplete: "off", autocapitalize: "off", readonly: readOnly ? "" : null });
  input.value = text;
  const gutter = el("pre", { class: "doc-gutter te-gutter", "aria-hidden": "true" });
  const list = el("div", { class: "te-complete", role: "listbox", "aria-label": "Completions", hidden: true });
  const stack = el("div", { class: "te-stack" }, highlight, input, list);
  const node = el("div", { class: "doc-code te", "data-language": lang }, gutter, stack);
  let lines = 0;
  let frame = 0;

  function paintGutter() {
    const count = input.value.split("\n").length;
    if (count === lines) return;
    lines = count;
    gutter.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
  }
  function paint() {
    frame = 0;
    node.dataset.language = lang;
    node.classList.toggle("prose", PROSE.has(lang));
    paintTokens(code, input.value, lang);
    paintGutter();
    follow();
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
  /** The highlighted copy and the line numbers scroll with the text. */
  function follow() {
    highlight.style.transform = `translate(${-input.scrollLeft}px, ${-input.scrollTop}px)`;
    gutter.style.transform = `translateY(${-input.scrollTop}px)`;
  }
  input.addEventListener("scroll", () => { follow(); place(); }, { passive: true });

  // MARK: Completion

  let choices = [], chosen = 0, wordFrom = 0;
  const metrics = () => {
    const style = getComputedStyle(input);
    const probe = el("span", { text: "0".repeat(20), style: { fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
      position: "absolute", visibility: "hidden", whiteSpace: "pre" } });
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width / 20;
    probe.remove();
    return { width, line: parseFloat(style.lineHeight) || 20, top: parseFloat(style.paddingTop) || 0, left: parseFloat(style.paddingLeft) || 0 };
  };
  let measured = null;
  /** Puts the list under the word being completed (code doesn't wrap, so
   * the caret's line and column place it). */
  function place() {
    if (list.hidden) return;
    measured ??= metrics();
    const before = input.value.slice(0, wordFrom);
    const lineStart = before.lastIndexOf("\n") + 1;
    const row = before.split("\n").length - 1;
    const column = before.slice(lineStart).replace(/\t/g, " ".repeat(4)).length;
    list.style.left = `${Math.max(0, measured.left + column * measured.width - input.scrollLeft - 6)}px`;
    list.style.top = `${measured.top + (row + 1) * measured.line - input.scrollTop + 2}px`;
  }
  function close() { list.hidden = true; choices = []; input.removeAttribute("aria-activedescendant"); }
  function show(force = false) {
    if (readOnly || PROSE.has(lang) || input.selectionStart !== input.selectionEnd) return close();
    const at = input.selectionStart;
    const found = completions(input.value, at, { language: lang, minPrefix: force ? 1 : 2 });
    if (!found.length) return close();
    choices = found;
    chosen = 0;
    wordFrom = wordBefore(input.value, at).from;
    list.replaceChildren(...choices.map((word, index) => el("div", { class: "te-choice", role: "option", id: `te-choice-${index}`,
      "aria-selected": String(index === chosen), onmousedown: event => { event.preventDefault(); chosen = index; accept(); } }, word)));
    list.hidden = false;
    input.setAttribute("aria-activedescendant", `te-choice-${chosen}`);
    place();
  }
  function move(delta) {
    chosen = (chosen + delta + choices.length) % choices.length;
    [...list.children].forEach((item, index) => item.setAttribute("aria-selected", String(index === chosen)));
    input.setAttribute("aria-activedescendant", `te-choice-${chosen}`);
  }
  function accept() {
    const word = choices[chosen];
    close();
    if (!word) return;
    input.setSelectionRange(wordFrom, input.selectionStart);
    insert(word);
  }

  // MARK: Editing

  /** Typing as the system does it, so ⌘Z undoes it. */
  function insert(textToInsert) {
    input.focus();
    if (!document.execCommand("insertText", false, textToInsert)) input.setRangeText(textToInsert, input.selectionStart, input.selectionEnd, "end");
  }
  function indentLines(outdent) {
    const { selectionStart: from, selectionEnd: to, value } = input;
    const start = value.lastIndexOf("\n", from - 1) + 1;
    const end = to > from && value[to - 1] === "\n" ? to - 1 : to;
    const block = value.slice(start, end);
    const next = block.split("\n").map(line => outdent ? line.replace(unit === "\t" ? /^\t/ : new RegExp(`^ {1,${unit.length}}`), "") : unit + line).join("\n");
    input.setSelectionRange(start, end);
    insert(next);
    input.setSelectionRange(start, start + next.length);
  }

  input.addEventListener("keydown", event => {
    if (!list.hidden) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); move(event.key === "ArrowDown" ? 1 : -1); return; }
      if (event.key === "Tab" || event.key === "Enter") { event.preventDefault(); accept(); return; }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    }
    if (readOnly) return;
    if (event.key === " " && event.ctrlKey) { event.preventDefault(); show(true); return; }
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (PROSE.has(lang) && !event.shiftKey && input.selectionStart === input.selectionEnd) { event.preventDefault(); insert("\t"); return; }
      event.preventDefault();
      if (event.shiftKey || input.value.slice(input.selectionStart, input.selectionEnd).includes("\n")) indentLines(event.shiftKey);
      else insert(unit);
      return;
    }
    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !PROSE.has(lang)) {
      event.preventDefault();
      const at = input.selectionStart;
      const { insert: text, cursor } = newlineIndent(input.value, at, { language: lang, unit });
      insert(text);
      input.setSelectionRange(cursor, cursor);
      return;
    }
    if (event.key === "/" && event.metaKey && !event.shiftKey) {
      event.preventDefault();
      const result = toggleComment(input.value, input.selectionStart, input.selectionEnd, lang);
      const { value } = input;
      const end = result.to + (value.length - result.text.length);
      input.setSelectionRange(result.from, end);
      insert(result.text.slice(result.from, result.to));
      input.setSelectionRange(result.from, result.to);
    }
  });
  input.addEventListener("input", event => {
    schedule();
    onChange?.(input.value);
    if (event.inputType === "insertText" && /[\w$]/.test(event.data ?? "")) show();
    else close();
  });
  input.addEventListener("blur", () => close());
  input.addEventListener("click", () => close());

  paint();
  return {
    node,
    get value() { return input.value; },
    /** Replaces all the text (a reload), keeping the place you were at. */
    setValue(next) {
      const { selectionStart, scrollTop } = input;
      input.value = next;
      unit = indentUnit(next);
      input.setSelectionRange(Math.min(selectionStart, next.length), Math.min(selectionStart, next.length));
      input.scrollTop = scrollTop;
      lines = 0;
      paint();
    },
    get language() { return lang; },
    setLanguage(next) {
      lang = next in EDITOR_LANGUAGES ? next : "";
      input.spellcheck = PROSE.has(lang);
      close();
      paint();
    },
    focus() { input.focus(); },
    input,
  };
}

/** A <select> of the languages the editor knows, for the viewer's bar. */
export function languagePicker(editor) {
  const select = el("select", { class: "doc-language", "aria-label": "Language", title: "Language (Lima detected it from the file)" },
    Object.entries(EDITOR_LANGUAGES).map(([id, spec]) => el("option", { value: id, text: spec.name })));
  select.value = editor.language;
  select.addEventListener("change", () => { editor.setLanguage(select.value); editor.focus(); });
  return select;
}
