import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { findInlineMath, texToMathML } from "../overlay/lima/ui/tex-mathml.sys.mjs";
import { blockAnchors, findAnchoredLine, newBlockId, replaceAnchoredBlock, splitAnchor, splitMath } from "../overlay/lima/ui/note-nodes.sys.mjs";
import { parseNote, serializeNote } from "../overlay/lima/ui/note-format.sys.mjs";
import { boardLanes, calendarMonth, columnsOf, csvToTypedTable, dateOf, freshColumnName, guessType, moveIndex, numberOf, parseCSV, passesFilter, readMeta, renameColumn, sortOrder, toCSV, writeMeta } from "../overlay/lima/ui/table-data.sys.mjs";
import { fuzzyMatch, rankNotes, rememberNote } from "../overlay/lima/ui/fuzzy.sys.mjs";
import { changeRatio, hunkLabel, wordDiff } from "../overlay/lima/ui/note-diff.sys.mjs";
import { fillTemplateVariables, templateVariables } from "../overlay/lima/ui/note-templates.sys.mjs";
import { dueLabel, dueState, taskDue, tasksIn, withDue } from "../overlay/lima/ui/note-tasks.sys.mjs";

const json = markdown => parseNote(markdown).blocks.map(block => block.json);

// MARK: TeX

test("TeX becomes MathML Gecko draws without fonts or the network", () => {
  const { mathml, error } = texToMathML("\\frac{a+b}{2}", { display: true });
  assert.equal(error, null);
  assert.match(mathml, /^<math xmlns="http:\/\/www.w3.org\/1998\/Math\/MathML" display="block">/);
  assert.match(mathml, /<mfrac><mrow><mi>a<\/mi><mo>\+<\/mo><mi>b<\/mi><\/mrow><mn>2<\/mn><\/mfrac>/);
  assert.match(mathml, /<annotation encoding="application\/x-tex">\\frac\{a\+b\}\{2\}<\/annotation>/);
  assert.match(texToMathML("x^2_i").mathml, /<msubsup><mi>x<\/mi><mi>i<\/mi><mn>2<\/mn><\/msubsup>/);
  assert.match(texToMathML("\\sqrt[3]{8}").mathml, /<mroot><mn>8<\/mn><mn>3<\/mn><\/mroot>/);
  assert.match(texToMathML("\\alpha + \\Omega").mathml, /<mi>α<\/mi><mo>\+<\/mo><mi mathvariant="normal">Ω<\/mi>/);
  assert.match(texToMathML("\\frac12").mathml, /<mfrac><mn>1<\/mn><mn>2<\/mn><\/mfrac>/, "\\frac12 is one over two");
});

test("big operators take limits above and below only in display math", () => {
  assert.match(texToMathML("\\sum_{i=1}^{n} i", { display: true }).mathml, /<munderover><mo largeop="true">∑<\/mo>/);
  assert.match(texToMathML("\\sum_{i=1}^{n} i").mathml, /<msubsup><mo largeop="false">∑<\/mo>/);
  assert.match(texToMathML("\\int_0^1 f", { display: true }).mathml, /<msubsup>/, "integrals keep their limits at the side");
  assert.match(texToMathML("\\lim_{x \\to 0} f", { display: true }).mathml, /<munder><mo movablelimits="true" form="prefix">lim<\/mo>/);
});

test("matrices, cases, fences, text, accents and fonts", () => {
  const matrix = texToMathML("\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}").mathml;
  assert.match(matrix, /<mo fence="true" stretchy="true">\(<\/mo><mtable><mtr><mtd><mn>1<\/mn><\/mtd><mtd><mn>2<\/mn><\/mtd><\/mtr><mtr>/);
  assert.match(texToMathML("f(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}").mathml, /<mtext>otherwise<\/mtext>/);
  assert.match(texToMathML("\\left[ \\frac{1}{x} \\right]").mathml, /<mo fence="true" stretchy="true">\[<\/mo><mfrac>/);
  assert.match(texToMathML("\\text{if } x < 1").mathml, /<mtext>if <\/mtext><mi>x<\/mi><mo>&lt;<\/mo>/, "text keeps its spaces; < is escaped");
  assert.match(texToMathML("\\vec{v}").mathml, /<mover accent="true"><mi>v<\/mi><mo stretchy="false">→<\/mo><\/mover>/);
  assert.match(texToMathML("\\mathbb{R}").mathml, /<mi mathvariant="double-struck">R<\/mi>/);
  assert.match(texToMathML("\\sin x").mathml, /<mi mathvariant="normal">sin<\/mi><mo>&#x2061;<\/mo>/);
});

test("broken TeX shows as an error in place and says what's wrong", () => {
  for (const [tex, message] of [["\\frac{1}{", /no matching \}/], ["\\nosuchthing", /doesn't know \\nosuchthing/], ["x^", /missing at the end/],
    ["\\left( x", /\\left has no matching \\right/], ["a }", /\} has no matching \{/], ["x^1^2", /Two superscripts/]]) {
    const result = texToMathML(tex);
    assert.match(result.error, message, tex);
    assert.match(result.mathml, /<merror><mtext>/, tex);
  }
  assert.ok(!texToMathML("<script>").mathml.includes("<script>"), "text is escaped");
});

test("inline math follows Pandoc's rule, so prices stay text", () => {
  assert.deepEqual(findInlineMath("Energy $E=mc^2$ here"), [{ from: 7, to: 15, tex: "E=mc^2" }]);
  assert.deepEqual(findInlineMath("It costs $5 and $10."), []);
  assert.deepEqual(findInlineMath("$ x$ and $x $ are text"), []);
  assert.deepEqual(findInlineMath("Two: $a$ and $b$"), [{ from: 5, to: 8, tex: "a" }, { from: 13, to: 16, tex: "b" }]);
  assert.deepEqual(splitMath("`$x$` and $y$"), [{ text: "`$x$` and " }, { tex: "y" }], "code spans are left alone");
});

// MARK: The format

test("math, anchors, embeds and mentions read as their own nodes", () => {
  assert.deepEqual(json("$$\n\\frac{1}{2}\n$$"), [{ type: "math_block", attrs: { tex: "\\frac{1}{2}" } }]);
  assert.deepEqual(json("$$ a^2 + b^2 $$"), [{ type: "math_block", attrs: { tex: "a^2 + b^2" } }]);
  assert.deepEqual(json("![[Weekly plan#^goals1]]"), [{ type: "transclusion", attrs: { note: "Weekly plan", block: "goals1" } }]);
  assert.deepEqual(json("![[Weekly plan]]"), [{ type: "transclusion", attrs: { note: "Weekly plan", block: null } }]);
  assert.deepEqual(json("Ship it ^ab12cd"), [{ type: "paragraph", content: [{ type: "text", text: "Ship it" }, { type: "block_anchor", attrs: { id: "ab12cd" } }] }]);
  assert.deepEqual(json("Ask [@Docs](lima-tab:t1)"), [{ type: "paragraph", content: [{ type: "text", text: "Ask " }, { type: "mention", attrs: { kind: "tab", id: "t1", label: "Docs" } }] }]);
  assert.deepEqual(json("[Docs](lima-tab:t1)")[0].content[0].marks[0].type, "link", "without @ it's an ordinary link");
  assert.deepEqual(json("Area $\\pi r^2$")[0].content, [{ type: "text", text: "Area " }, { type: "math_inline", attrs: { tex: "\\pi r^2" } }]);
});

test("a typed table keeps its columns and view on the line above it", () => {
  const source = '<!-- lima:table {"columns":{"Done":{"type":"checkbox"}}} -->\n| Task | Done |\n| --- | --- |\n| A | [x] |';
  const [table] = json(source);
  assert.equal(table.type, "table");
  assert.equal(table.attrs.meta, '{"columns":{"Done":{"type":"checkbox"}}}');
  assert.equal(json("| a | b |\n| --- | --- |\n| 1 | 2 |")[0].attrs.meta, null);
  assert.equal(json("<!-- lima:table {broken -->\n| a | b |\n| --- | --- |")[0].type, "paragraph", "a broken line stays as written");
  const parsed = parseNote(source);
  assert.equal(serializeNote({ content: parsed.blocks.map(block => block.json) }), `${source}\n`);
});

test("notes written before round 8 open and save exactly as before", () => {
  // Prices, a lone $$, carets and wiki links: none of it changes.
  for (const old of ["Coffee is $4 and tea $3.", "Total: $$ cash only", "2^10 is 1024 and x ^ y", "See [[Plan#Goals]] and ![alt](x.png)",
    "- [ ] Pay $20 by Friday\n- [x] Done", "> Quote with $ sign", "| Price | Qty |\n| --- | --- |\n| $5 | 2 |"]) {
    const parsed = parseNote(old);
    const nodes = parsed.blocks.map(block => block.json);
    assert.equal(serializeNote({ content: nodes }, parsed, nodes), old, old);
    // A fresh save (no original text kept) also means the same thing.
    assert.deepEqual(json(serializeNote({ content: nodes })), json(old), old);
  }
  assert.ok(!JSON.stringify(json("Coffee is $4 and tea $3.")).includes("math"));
});

test("block anchors find and replace one block's words", () => {
  assert.deepEqual(splitAnchor("Goals for the week ^goals1"), { text: "Goals for the week", id: "goals1" });
  assert.deepEqual(splitAnchor("x ^ y"), { text: "x ^ y", id: null });
  const markdown = "# Plan\n\n- [ ] Ship it ^ship12\n\n```\nnot ^code12\n```\n\n## Goals ^goals1";
  assert.deepEqual(blockAnchors(markdown).map(entry => [entry.id, entry.text]), [["ship12", "Ship it"], ["goals1", "Goals"]]);
  assert.equal(findAnchoredLine(markdown, "ship12").prefix, "- [ ] ");
  assert.equal(replaceAnchoredBlock(markdown, "ship12", "Ship it today"), markdown.replace("Ship it ^ship12", "Ship it today ^ship12"));
  assert.equal(replaceAnchoredBlock(markdown, "goals1", "Aims"), markdown.replace("## Goals ^goals1", "## Aims ^goals1"));
  assert.equal(replaceAnchoredBlock(markdown, "missing", "x"), null);
  assert.equal(replaceAnchoredBlock(markdown, "code12", "x"), null, "code isn't a block");
  const id = newBlockId(new Set(["aaaaaa"]), () => 0.5);
  assert.match(id, /^[a-z2-9]{6}$/);
});

// MARK: Tables

test("table cells read as numbers, dates and checkboxes", () => {
  assert.equal(numberOf("$1,200.50"), 1200.5);
  assert.equal(numberOf("−3"), -3);
  assert.equal(numberOf("15%"), 15);
  assert.ok(Number.isNaN(numberOf("abc")));
  assert.equal(dateOf("2026-12-09"), "2026-12-09");
  assert.equal(dateOf("12/31/2026"), "2026-12-31");
  assert.equal(dateOf("2026-02-30"), null);
  assert.equal(guessType(["[x]", "[ ]"]), "checkbox");
  assert.equal(guessType(["2026-01-02", "2026-03-04"]), "date");
  assert.equal(guessType(["1", "2.5", "$3"]), "number");
  assert.equal(guessType(["Todo", "Done", "Todo", "Done"]), "choice");
  assert.equal(guessType(["a long sentence", "another one", "and a third"]), "text");
});

test("sorting is by type, stable, with empty cells last", () => {
  const rows = [["b", "10", "2026-01-03"], ["a", "9", ""], ["c", "", "2026-01-01"], ["d", "9", "2026-01-02"]];
  assert.deepEqual(sortOrder(rows, 1, "number"), [1, 3, 0, 2]);
  assert.deepEqual(sortOrder(rows, 1, "number", "desc"), [0, 1, 3, 2]);
  assert.deepEqual(sortOrder(rows, 1, "text"), [1, 3, 0, 2], "as text, 9 sorts before 10 too (numeric collation)");
  assert.deepEqual(sortOrder(rows, 2, "date"), [2, 3, 0, 1]);
  assert.deepEqual(sortOrder(rows, 0, "text", "desc"), [3, 2, 0, 1]);
});

test("filters hide rows by value, number, date or checkbox", () => {
  const columns = columnsOf(["Task", "Status", "Hours", "Due", "Done"], readMeta({ columns: { Hours: { type: "number" }, Due: { type: "date" }, Done: { type: "checkbox" } } }));
  const row = ["Draft", "Doing", "3", "2026-12-10", "[x]"];
  assert.ok(passesFilter(row, columns, { column: "Status", op: "is", value: "doing" }));
  assert.ok(!passesFilter(row, columns, { column: "Status", op: "is not", value: "Doing" }));
  assert.ok(passesFilter(row, columns, { column: "Task", op: "contains", value: "raf" }));
  assert.ok(passesFilter(row, columns, { column: "Hours", op: ">", value: "2" }));
  assert.ok(!passesFilter(row, columns, { column: "Hours", op: "<", value: "2" }));
  assert.ok(passesFilter(row, columns, { column: "Due", op: "before", value: "2026-12-11" }));
  assert.ok(passesFilter(row, columns, { column: "Done", op: "checked" }));
  assert.ok(passesFilter(row, columns, null));
  assert.ok(passesFilter(row, columns, { column: "Gone", op: "is", value: "x" }), "a filter on a missing column hides nothing");
});

test("table meta is tidied, written only when it says something, and follows renames", () => {
  const meta = readMeta('{"columns":{"S":{"type":"choice","options":["A","A","B"]},"X":{"type":"weird"}},"view":{"kind":"board","by":"S"},"filter":{"column":"S","op":"is","value":"A"}}');
  assert.deepEqual(meta.columns, { S: { type: "choice", options: ["A", "B"] } });
  assert.equal(writeMeta(readMeta(null)), null);
  const renamed = renameColumn(meta, "S", "State");
  assert.deepEqual([Object.keys(renamed.columns), renamed.view.by, renamed.filter.column], [["State"], "State", "State"]);
  assert.equal(JSON.parse(writeMeta(renamed)).view.kind, "board");
});

test("board lanes and calendar months come from the rows", () => {
  const columns = columnsOf(["Task", "Status", "Due"], readMeta({ columns: { Status: { type: "choice", options: ["Todo", "Doing", "Done"] }, Due: { type: "date" } } }));
  const rows = [["A", "Doing", "2026-12-10"], ["B", "", "2026-12-31"], ["C", "todo", ""], ["D", "Blocked", "2027-01-01"]];
  assert.deepEqual(boardLanes(rows, columns, "Status").map(lane => [lane.name, lane.rows]),
    [["Todo", [2]], ["Doing", [0]], ["Done", []], ["Blocked", [3]], ["No Status", [1]]]);
  const month = calendarMonth(rows, columns, "Due", 2026, 12);
  assert.equal(month.weeks[0][0].date, "2026-11-30", "weeks start on Monday");
  assert.deepEqual(month.weeks.flat().find(day => day.date === "2026-12-10").rows, [0]);
  assert.deepEqual(month.undated, [2]);
  assert.ok(month.weeks.flat().some(day => day.date === "2027-01-01" && !day.inMonth));
});

test("CSV import and export round-trip quotes, commas and line breaks", () => {
  const rows = [["Name", "Note", "Amount"], ["Ann", 'Said "hi", left', "1,200"], ["Bo", "two\nlines", "=SUM(A1)"]];
  const csv = toCSV(rows);
  assert.equal(csv, 'Name,Note,Amount\r\nAnn,"Said ""hi"", left","1,200"\r\nBo,"two\nlines",\'=SUM(A1)\r\n', "formulas can't run in a spreadsheet");
  assert.deepEqual(parseCSV(csv), [rows[0], rows[1], ["Bo", "two\nlines", "'=SUM(A1)"]]);
  assert.deepEqual(parseCSV("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseCSV("a\tb\n1\t2\n"), [["a", "b"], ["1", "2"]]);
  const table = csvToTypedTable("Task,Hours,Due,Done\nA,3,2026-12-10,[x]\nB,1.5,2026-12-11,[ ]");
  assert.match(table.markdown, /^<!-- lima:table \{"columns":\{"Hours":\{"type":"number"\},"Due":\{"type":"date"\},"Done":\{"type":"checkbox"\}\}\} -->\n\| Task \| Hours \| Due \| Done \|\n\| --- \| ---: \| --- \| --- \|/);
  assert.equal(json(table.markdown)[0].type, "table");
  assert.equal(csvToTypedTable("just one line"), null);
});

// MARK: Switcher

test("the switcher matches letters in order, word starts first, recent notes first", () => {
  assert.equal(fuzzyMatch("wkp", "Weekly plan").positions.length, 3);
  assert.equal(fuzzyMatch("xyz", "Weekly plan"), null);
  assert.ok(fuzzyMatch("plan", "Weekly plan").score > fuzzyMatch("plan", "Explanation").score);
  assert.ok(fuzzyMatch("wp", "Weekly plan").score > fuzzyMatch("wp", "Swamp").score, "word starts beat letters mid-word");
  assert.ok(fuzzyMatch("cafe", "Café notes"), "accents fold");
  const notes = [{ id: "a", title: "Plan B", modifiedAt: 3 }, { id: "b", title: "Weekly plan", modifiedAt: 1 }, { id: "c", title: "Recipes", modifiedAt: 2 }, { id: "d", title: "Gone", trashed: true }];
  assert.deepEqual(rankNotes(notes, "", { recent: ["b"] }).map(entry => entry.note.id), ["b", "a", "c"]);
  assert.deepEqual(rankNotes(notes, "plan").map(entry => entry.note.id), ["a", "b"]);
  assert.deepEqual(rankNotes(notes, "pln", { recent: ["b"] }).map(entry => entry.note.id)[0], "b");
  assert.deepEqual(rememberNote(["a", "b"], "b"), ["b", "a"]);
});

// MARK: Diff

test("the revision diff marks the words that changed", () => {
  assert.deepEqual(wordDiff("The launch is on Friday.", "The launch is on Monday."),
    [{ kind: "same", text: "The launch is on " }, { kind: "removed", text: "Friday" }, { kind: "added", text: "Monday" }, { kind: "same", text: "." }]);
  assert.deepEqual(wordDiff("same", "same"), [{ kind: "same", text: "same" }]);
  assert.deepEqual(wordDiff("", "new words"), [{ kind: "added", text: "new words" }]);
  assert.ok(changeRatio("a b c d e f", "a b c d e g") < 0.3);
  assert.ok(changeRatio("one thing", "something else entirely") > 0.5);
  assert.equal(hunkLabel({ kind: "removed", before: "Old line" }), "Removed: Old line");
});

// MARK: Templates

test("templates ask for their variables once and fill them in", () => {
  const template = "# {ask:Client} kickoff\n\nOwner: {ask:Owner=Me}\nPriority: {ask:Priority|High|Low}\nFor {ask:client} on {date} ({weekday}); due {date+7}";
  assert.deepEqual(templateVariables(template), [
    { name: "Client", default: "", choices: [] }, { name: "Owner", default: "Me", choices: [] }, { name: "Priority", default: "High", choices: ["High", "Low"] }]);
  const now = new Date(2026, 11, 9, 9, 30);
  const filled = fillTemplateVariables(template, { values: { client: "Acme" }, now, locale: "en-US" });
  assert.equal(filled, "# Acme kickoff\n\nOwner: Me\nPriority: High\nFor Acme on December 9, 2026 (Wednesday); due 2026-12-16");
  assert.equal(fillTemplateVariables("{title}: {nope}", { title: "T" }), "T: {nope}", "unknown braces stay");
});

// MARK: Tasks

test("tasks carry due dates as text at their end", () => {
  assert.deepEqual(taskDue("Send the deck 📅 2026-12-12"), { text: "Send the deck", due: "2026-12-12", time: null });
  assert.deepEqual(taskDue("Call 📅 2026-12-12 9:30"), { text: "Call", due: "2026-12-12", time: "09:30" });
  assert.deepEqual(taskDue("Pay due:2026-12-01"), { text: "Pay", due: "2026-12-01", time: null });
  assert.equal(taskDue("Not a date 📅 2026-13-40").due, null);
  assert.equal(withDue("Send 📅 2026-12-12", "2026-12-20"), "Send 📅 2026-12-20");
  assert.equal(withDue("Send 📅 2026-12-12", null), "Send");
  const now = new Date(2026, 11, 9, 10);
  assert.equal(dueState("2026-12-08", now), "overdue");
  assert.equal(dueState("2026-12-09", now), "today");
  assert.equal(dueState("2026-12-10", now), "tomorrow");
  assert.equal(dueLabel("2026-12-09", "14:00", now), "Today 14:00");
  assert.match(dueLabel("2026-12-01", null, now, "en-US"), /^Overdue · Dec 1$/);
  assert.deepEqual(tasksIn("- [ ] A 📅 2026-12-12 ^abc123\n- [x] B\n```\n- [ ] code\n```\n- plain"), [
    { line: 0, text: "A", done: false, due: "2026-12-12", time: null }, { line: 1, text: "B", done: true, due: null, time: null }]);
});

test("every new module is in the page bundle, in an order that loads", () => {
  const order = readFileSync(new URL("../scripts/bundle_ui.py", import.meta.url), "utf8");
  const listed = JSON.parse(/ORDER = (\[[^\]]+\])/.exec(order)[1]);
  for (const name of ["tex-mathml.sys.mjs", "note-nodes.sys.mjs", "table-data.sys.mjs", "fuzzy.sys.mjs", "note-diff.sys.mjs", "note-templates.sys.mjs", "note-tasks.sys.mjs"]) {
    assert.ok(listed.includes(name), name);
  }
  assert.ok(listed.indexOf("note-nodes.sys.mjs") < listed.indexOf("note-format.sys.mjs"));
  assert.ok(listed.indexOf("tex-mathml.sys.mjs") < listed.indexOf("note-nodes.sys.mjs"));
});

test("a table's row or column moves one place, and a new column gets a free name", () => {
  assert.deepEqual(moveIndex(4, 1, 2), [0, 2, 1, 3]);
  assert.deepEqual(moveIndex(4, 3, 0), [3, 0, 1, 2]);
  assert.equal(moveIndex(4, 0, 0), null);
  assert.equal(moveIndex(4, 0, 4), null);
  assert.equal(moveIndex(4, -1, 0), null);
  assert.equal(freshColumnName(["Task", "Status"], 3), "Column 3");
  assert.equal(freshColumnName(["Column 3", "column 3 (2)"], 3), "Column 3 (3)");
});
