import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  completions, delimitedStyle, detectLanguage, indentUnit, lineEnding, markdownTokens, newlineIndent, sameVersion, snapshotHistory,
  toDelimited, toggleComment, withLineEnding, wordBefore,
} from "../overlay/lima/ui/text-editing.sys.mjs";
import { documentKind, editableKind, parseDelimited } from "../overlay/lima/ui/documents.sys.mjs";

test("the language comes from the name, else the #! line, else what the text looks like", () => {
  assert.equal(detectLanguage("main.swift"), "swift");
  assert.equal(detectLanguage("App.TSX"), "ts");
  assert.equal(detectLanguage("Makefile"), "sh");
  assert.equal(detectLanguage("Gemfile"), "rb");
  assert.equal(detectLanguage("notes.txt"), "");
  assert.equal(detectLanguage("deploy", "#!/usr/bin/env python3\nprint('hi')\n"), "py");
  assert.equal(detectLanguage("run", "#!/bin/zsh\necho hi\n"), "sh");
  assert.equal(detectLanguage("tool", "#!/usr/bin/env -S node --experimental\nconsole.log(1)\n"), "js");
  assert.equal(detectLanguage("data", '{"a": [1, 2]}'), "json");
  assert.equal(detectLanguage("snippet", "import os\n\ndef main():\n    return os.getcwd()\n"), "py");
  assert.equal(detectLanguage("snippet", "const a = 1;\nlet b = () => a;\nfunction c() {}\n"), "js");
  assert.equal(detectLanguage("snippet", "import Foundation\n\nfunc greet() -> String {\n  \"hi\"\n}\n"), "swift");
  assert.equal(detectLanguage("snippet", "#include <stdio.h>\nint main(void) { return 0; }\n"), "c");
  assert.equal(detectLanguage("snippet", "Just some words on a line.\nAnd another.\n"), "");
});

test("completion offers the file's own words and symbols, most used and nearest first, then keywords", () => {
  const text = "const totalPrice = 1;\nconst totalCount = 2;\nlet x = totalCount + totalCount;\nto";
  const found = completions(text, text.length, { language: "js" });
  assert.equal(found[0], "totalCount");
  assert.ok(found.includes("totalPrice"));
  // Never the word being typed itself, and nothing for an empty prefix.
  assert.ok(!found.includes("to"));
  assert.deepEqual(completions("abc ", 4), []);
  // Case-insensitive, with an exact-case match first.
  assert.deepEqual(completions("Widget widgetize w", 18, { limit: 2 }), ["widgetize", "Widget"]);
  // The language's keywords come after the file's words.
  const source = "def handle():\n    re";
  const py = completions(source, source.length, { language: "py" });
  assert.deepEqual(py, ["return"]);
  assert.deepEqual(wordBefore("foo.barBaz", 10), { from: 4, prefix: "barBaz" });
});

test("Return keeps the indent, adds a level after an opening bracket, and splits a pair", () => {
  assert.deepEqual(newlineIndent("  a = 1", 7), { insert: "\n  ", cursor: 10 });
  assert.deepEqual(newlineIndent("if (x) {", 8, { unit: "  " }), { insert: "\n  ", cursor: 11 });
  assert.deepEqual(newlineIndent("if (x) {}", 8, { unit: "  " }), { insert: "\n  \n", cursor: 11 });
  assert.deepEqual(newlineIndent("def f():", 8, { language: "py", unit: "    " }), { insert: "\n    ", cursor: 13 });
  assert.deepEqual(newlineIndent("x:", 2, { language: "js" }), { insert: "\n", cursor: 3 });
  assert.equal(indentUnit("a\n    b\n        c\n"), "    ");
  assert.equal(indentUnit("a\n  b\n    c\n  d\n"), "  ");
  assert.equal(indentUnit("a\n\tb\n\tc\n"), "\t");
});

test("⌘/ comments and uncomments the lines, at the shallowest indent", () => {
  const code = "  let a = 1;\n    let b = 2;\nlet c;";
  const on = toggleComment(code, 0, 27, "js");
  assert.equal(on.text, "  // let a = 1;\n  //   let b = 2;\nlet c;");
  const off = toggleComment(on.text, 0, on.to, "js");
  assert.equal(off.text, code);
  assert.equal(toggleComment("x = 1", 0, 0, "py").text, "# x = 1");
  assert.equal(toggleComment("a { color: red }", 0, 3, "css").text, "/* a { color: red } */");
  assert.equal(toggleComment("plain", 0, 0, "").text, "plain");
});

test("saving keeps the file's line endings, byte-order mark and quoting", () => {
  assert.equal(lineEnding("a\r\nb\r\n"), "\r\n");
  assert.equal(lineEnding("a\nb\n"), "\n");
  assert.equal(withLineEnding("a\nb\n", "\r\n"), "a\r\nb\r\n");
  const source = '﻿Name,Note\r\nbanana,"ripe, yellow"\r\napple,"say ""hi"""\r\n';
  const style = delimitedStyle(source, "fruit.csv");
  assert.deepEqual(style, { delimiter: ",", eol: "\r\n", trailing: true, bom: true });
  assert.equal(toDelimited(parseDelimited(source), style), source);
  const tsv = "a\tb\nx y\t\n";
  assert.equal(toDelimited(parseDelimited(tsv, "\t"), delimitedStyle(tsv, "t.tsv")), tsv);
  assert.equal(toDelimited([["two\nlines", " padded"]], { trailing: false }), '"two\nlines"," padded"');
});

test("structural edits undo and redo; a file is the same version only with the same time and size", () => {
  const history = snapshotHistory();
  let rows = [["a"], ["b"]];
  history.push(rows);
  rows = [...rows, ["c"]];
  const back = history.undo(rows);
  assert.deepEqual(back, [["a"], ["b"]]);
  assert.deepEqual(history.redo(back), [["a"], ["b"], ["c"]]);
  assert.equal(history.undo(back) !== null, true);
  assert.equal(sameVersion({ modified: 5, size: 10 }, { modified: 5, size: 10 }), true);
  assert.equal(sameVersion({ modified: 5, size: 10 }, { modified: 6, size: 10 }), false);
  assert.equal(sameVersion(null, { modified: 5, size: 10 }), false);
});

test("Markdown highlights headings, code, emphasis, links and list marks", () => {
  const text = "# Title\n\nSome **bold** and `code` and [a link](https://x.y).\n\n- [ ] task\n";
  const kinds = markdownTokens(text).map(token => [text.slice(token.from, token.to), token.kind]);
  assert.deepEqual(kinds, [["# Title", "keyword"], ["**bold**", "keyword"], ["`code`", "string"], ["[a link](https://x.y)", "number"], ["- [ ] ", "comment"]]);
});

test("Markdown, plain text, code and CSV are editable; Word, Excel and archives aren't", () => {
  for (const name of ["README.md", "notes.txt", "server.log", "main.go", "Makefile", "data.csv", "data.tsv"]) assert.equal(editableKind(name), true, name);
  for (const name of ["a.docx", "b.xlsx", "c.zip", "d.pdf", "e.html", "f.json", "g.xyz"]) assert.equal(editableKind(name), false, name);
  assert.equal(documentKind("notes.txt"), "text");
});

test("the editor modules are in the page bundle, before the viewer", () => {
  const order = JSON.parse(/ORDER = (\[[^\]]+\])/.exec(readFileSync(new URL("../scripts/bundle_ui.py", import.meta.url), "utf8"))[1]);
  assert.ok(order.indexOf("text-editing.sys.mjs") < order.indexOf("text-editor.js"));
  assert.ok(order.indexOf("text-editor.js") < order.indexOf("viewer.js"));
  assert.ok(order.indexOf("note-extras.js") < order.indexOf("text-editor.js"));
});
