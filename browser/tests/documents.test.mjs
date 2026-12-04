import assert from "node:assert/strict";
import test from "node:test";
import {
  chapterTitle, codeLanguage, columnIndex, documentKind, epubPackagePath, formatBytes, parseDelimited, parsePackage, parseSharedStrings,
  parseSheet, parseWorkbook, safeEntryName, sortRows, tableMarkdown, viewerURL, xmlText, zipListing, zipResolve,
} from "../overlay/lima/ui/documents.sys.mjs";

test("each file goes to its viewer, and Gecko keeps what it shows itself", () => {
  const kinds = { "Report.DOCX": "word", "a.rtf": "word", "notes.odt": "word", "b.xlsx": "sheet", "c.csv": "sheet", "deck.pptx": "preview",
    "talk.key": "preview", "plan.pages": "preview", "money.numbers": "preview", "README.md": "markdown", "book.epub": "epub",
    "IMG_1.HEIC": "image", "main.swift": "code", "Makefile": "code", ".zshrc": "code", "bundle.zip": "zip", "doc.pdf": "pdf", "thing.xyz": "unknown" };
  for (const [name, kind] of Object.entries(kinds)) assert.equal(documentKind(name), kind, name);
  for (const name of ["page.html", "notes.txt", "data.json", "photo.jpg", "clip.mp4", "logo.svg"]) assert.equal(documentKind(name), null, name);
});

test("the viewer's address carries the path", () => {
  assert.equal(viewerURL("/Users/me/My File.docx"), "about:lima?view=document&path=%2FUsers%2Fme%2FMy%20File.docx");
});

test("CSV keeps quoted commas, quotes and line breaks, and guesses the delimiter", () => {
  assert.deepEqual(parseDelimited('a,b\n"x, y","say ""hi"""\n"two\nlines",3\n'), [["a", "b"], ["x, y", 'say "hi"'], ["two\nlines", "3"]]);
  assert.deepEqual(parseDelimited("a\tb\n1\t2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseDelimited("a;b\r\n1;2"), [["a", "b"], ["1", "2"]]);
});

test("Excel: shared and inline strings, gaps, booleans and sheet names", () => {
  assert.equal(columnIndex("A"), 0);
  assert.equal(columnIndex("AB"), 27);
  const shared = parseSharedStrings("<sst><si><t>Item</t></si><si><r><t>Rich </t></r><r><t xml:space=\"preserve\">text</t></r></si></sst>");
  assert.deepEqual(shared, ["Item", "Rich text"]);
  const rows = parseSheet('<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>&amp; more</t></is></c></row>' +
    '<row r="3"><c r="B3" t="b"><v>1</v></c><c r="C3"><v>4.5</v></c></row></sheetData>', shared);
  assert.deepEqual(rows, [["Item", "", "& more"], [], ["", "TRUE", "4.5"]]);
  const sheets = parseWorkbook('<sheets><sheet name="One &amp; Two" r:id="rId1"/><sheet name="Gone" r:id="rId9"/></sheets>',
    '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
  assert.deepEqual(sheets, [{ name: "One & Two", target: "xl/worksheets/sheet1.xml" }]);
});

test("sorting keeps the header, compares numbers as numbers and puts blanks last", () => {
  const rows = [["Name", "Cost"], ["b", "1,200"], ["a", "45"], ["c", ""], ["d", "300"]];
  assert.deepEqual(sortRows(rows, 1).map(row => row[1]), ["Cost", "45", "300", "1,200", ""]);
  assert.deepEqual(sortRows(rows, 1, false).map(row => row[1]), ["Cost", "1,200", "300", "45", ""]);
  assert.deepEqual(sortRows(rows, 0).map(row => row[0]), ["Name", "a", "b", "c", "d"]);
});

test("a table becomes Markdown for the Notebook", () => {
  assert.equal(tableMarkdown([["A", "B"], ["1", "x|y"]]), "| A | B |\n| --- | --- |\n| 1 | x\\|y |");
});

test("EPUB: the package, chapters in spine order and their titles", () => {
  assert.equal(epubPackagePath('<container><rootfile full-path="OEBPS/content.opf"/></container>'), "OEBPS/content.opf");
  const book = parsePackage('<package><metadata><dc:title>Book &amp; Co</dc:title><dc:creator>Pip</dc:creator></metadata><manifest>' +
    '<item id="b" href="text/b.xhtml" media-type="application/xhtml+xml"/><item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/>' +
    '<item id="n" href="nav.xhtml" media-type="application/xhtml+xml"/><item id="css" href="s.css" media-type="text/css"/></manifest>' +
    '<spine><itemref idref="a"/><itemref idref="b"/><itemref idref="n" linear="no"/></spine></package>', "OEBPS/content.opf");
  assert.deepEqual(book, { title: "Book & Co", author: "Pip", chapters: ["OEBPS/text/a.xhtml", "OEBPS/text/b.xhtml"] });
  assert.equal(chapterTitle("<title>T</title><h2>Chapter <em>One</em></h2>", "x"), "Chapter One");
  assert.equal(chapterTitle("<p>none</p>", "Chapter 3"), "Chapter 3");
  assert.equal(zipResolve("OEBPS/text/a.xhtml", "../images/p%20q.png#x"), "OEBPS/images/p q.png");
  assert.equal(zipResolve("a/b.xhtml", "https://example.com/x.png"), null);
});

test("ZIP: files only, sorted, and nothing that climbs out of its folder", () => {
  const listing = zipListing([{ name: "b/", size: 0 }, { name: "b/c.txt", size: 3 }, { name: "a.txt", size: 1 },
    { name: "__MACOSX/._a.txt", size: 1 }, { name: ".DS_Store", size: 1 }]);
  assert.deepEqual(listing.map(entry => entry.name), ["a.txt", "b/c.txt"]);
  assert.equal(listing[1].folder, "b");
  for (const bad of ["../x", "/abs/path", "a/../../b", ""]) assert.equal(safeEntryName(bad), false, bad);
  assert.equal(safeEntryName("notes/b.md"), true);
});

test("small helpers", () => {
  assert.equal(codeLanguage("a.mjs"), "js");
  assert.equal(codeLanguage("Makefile"), "sh");
  assert.equal(formatBytes(512), "512 bytes");
  assert.equal(formatBytes(1_500_000), "1.5 MB");
  assert.equal(xmlText("&lt;&#65;&#x42;&quot;"), '<AB"');
});
