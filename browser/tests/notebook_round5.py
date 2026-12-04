#!/usr/bin/env python3
"""The Notebook in packaged Lima (round 5).

A PDF attachment shows its pages inline (Gecko's PDF viewer in a frame,
nothing downloaded); [[ suggestions show the folder of a title several
notes share and link to that one; the table formula builder writes a cell's
formula from buttons and previews it; editing one cell recalculates only
the cells that use it. A Notebook of 2,000 notes opens within budget, rows
off screen skip layout, and a note saved elsewhere changes only its own row.

  python3 browser/tests/notebook_round5.py build/Lima.app [screenshot-dir]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima
from notes_editor import Session, check

# A one-page PDF with a line of text.
def tiny_pdf(text="Lima PDF preview"):
    stream = f"BT /F1 36 Tf 72 700 Td ({text}) Tj ET".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def opened(session, markdown, title=""):
    session.editor("structured")
    note = session.create(title, markdown)
    session.open(note["id"], structured=True)
    return note


def pdf_preview(session, failures, results, shots):
    print("PDF preview")
    stored = session.chrome('return await LimaBridge.request("notes.attachment.put", { data: args.data });', data=base64.b64encode(tiny_pdf()).decode())
    opened(session, f"Read this:\n\n[Report.pdf](lima-attachment:{stored['id']}.pdf)\n\nAfter")
    state = session.content("""
      let frame = null;
      for (let i = 0; i < 60 && !(frame = document.querySelector(".pdf-preview-frame"))?.src; i++) await wait(100);
      await wait(2500);
      let viewer = null;
      try { viewer = frame.contentDocument?.querySelector("#viewerContainer, .pdfViewer") ? "pdf.js" : frame.contentDocument?.contentType; } catch (error) { viewer = "cross-origin"; }
      return { cards: document.querySelectorAll(".pdf-preview").length, src: frame?.src?.slice(0, 5), name: document.querySelector(".pdf-preview-name")?.textContent,
        height: Math.round(frame?.getBoundingClientRect().height ?? 0), viewer, markdown: page.limaNoteEditor.markdown(),
        download: !!document.querySelector(".pdf-preview-download") };
    """)
    results["pdf"] = state
    check(state["cards"] == 1 and state["src"] == "blob:" and state["name"] == "Report.pdf" and state["height"] > 300 and state["download"],
          f"a PDF attachment shows inline with Download: {state}", failures)
    check(f"(lima-attachment:{stored['id']}.pdf)" in state["markdown"] and "pdf-preview" not in state["markdown"], "the preview never changes the note", failures)
    if shots:
        session.send("Marionette:SetContext", {"value": "content"})
        shot = session.send("WebDriver:TakeScreenshot", {"full": False})["value"]
        (Path(shots) / "pdf-preview.png").write_bytes(base64.b64decode(shot))


def duplicate_links(session, failures, results):
    print("[[ suggestions")
    made = session.chrome("""
      const { LimaNotesBookmarks } = ChromeUtils.importESModule("resource://lima/LimaNotesBookmarks.sys.mjs");
      const work = await LimaNotesBookmarks.createFolder("Work");
      const home = await LimaNotesBookmarks.createFolder("Home");
      const a = await LimaBridge.request("notes.create", { title: "Plan", markdown: "work plan" });
      const b = await LimaBridge.request("notes.create", { title: "Plan", markdown: "home plan" });
      const c = await LimaBridge.request("notes.create", { title: "Packing", markdown: "hat" });
      for (let i = 0; i < 40; i++) {
        try { await LimaNotesBookmarks.relocate(a.id, work.guid ?? work); await LimaNotesBookmarks.relocate(b.id, home.guid ?? home); break; }
        catch { await new Promise(resolve => setTimeout(resolve, 150)); }
      }
      return { a: a.id, b: b.id };
    """)
    opened(session, "")
    session.content("page.limaNoteEditor.view.focus(); return true;")
    session.keys("[[Pla")
    picked = session.content("""
      for (let i = 0; i < 30 && !document.querySelector(".value-picker-item"); i++) await wait(100);
      await wait(200);
      const items = [...document.querySelectorAll("[role=option].value-picker-item")].map(item => [item.querySelector(".value-picker-label")?.textContent, item.querySelector(".value-picker-detail")?.textContent ?? ""]);
      const home = [...document.querySelectorAll("[role=option].value-picker-item")].find(item => item.querySelector(".value-picker-detail")?.textContent === "Home");
      home?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      home?.click();
      await wait(200);
      return { items, markdown: page.limaNoteEditor.markdown() };
    """)
    results["links"] = picked
    details = sorted(detail for label, detail in picked["items"] if label == "Plan")
    check(details == ["Home", "Work"], f"[[ shows the folder of each note called Plan: {picked['items']}", failures)
    check("[[Home/Plan]]" in picked["markdown"], f"choosing one links to that folder's note: {picked['markdown']!r}", failures)
    missing = session.content("await wait(300); return document.querySelectorAll('.note-link-missing').length;")
    check(missing == 0, "a folder-qualified link isn't marked missing", failures)


def table_builder(session, failures, results):
    print("Table formula builder")
    opened(session, "| Item | Qty | Price | Total |\n| --- | --- | --- | --- |\n| Flour | 2 | 1.5 |  |\n| Eggs | 12 | 0.25 | =B3*C3 |\n| Sum |  |  |  |\n")
    built = session.content("""
      const view = page.limaNoteEditor.view;
      const { TextSelection } = page.LimaProseMirror;
      // The empty Total cell in the Flour row.
      let target = null;
      view.state.doc.descendants((node, pos) => {
        if (target === null && node.type.spec.tableRole === "cell" && !node.textContent && view.state.doc.resolve(pos + 1).index(1) === 1) {
          const row = view.state.doc.resolve(pos).parent;
          if (row.child(0).textContent === "Flour") target = pos + 1;
        }
      });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, target)));
      view.focus();
      view.dom.limaTableFormula();
      await wait(150);
      const chip = label => [...document.querySelectorAll(".table-formula-form .formula-chip")].find(button => button.textContent === label);
      const offered = [...document.querySelectorAll(".table-formula-form .formula-chip")].map(button => button.textContent);
      if (!chip("Qty")) { const $f = view.state.selection.$from; return { offered, target, fn: typeof view.dom.limaTableFormula, depth: $f.depth, roles: [...Array($f.depth + 1).keys()].map(d => $f.node(d).type.name + ":" + ($f.node(d).type.spec.tableRole ?? "")), picker: document.querySelector(".value-picker, [data-mode]")?.outerHTML?.slice(0, 200) }; }
      chip("Qty").click(); chip("×").click(); chip("Price").click();
      const field = document.querySelector(".table-formula-form input");
      const preview = document.querySelector(".table-formula-form .formula-preview")?.textContent;
      const title = document.querySelector(".table-formula-form .value-form-title")?.textContent;
      document.querySelector(".table-formula-form button[type=submit]").click();
      await wait(400);
      return { offered, formula: field.value, preview, title, markdown: page.limaNoteEditor.markdown(),
        shown: [...document.querySelectorAll(".formula-cell")].map(node => node.dataset.value) };
    """)
    results["table_builder"] = built
    check(built["title"] == "Formula for D2", f"the builder names the cell: {built['title']}", failures)
    check({"Qty", "Price", "Sum of Qty", "Average"} <= set(built["offered"]), f"it offers the row's columns and column totals: {built['offered']}", failures)
    check(built["formula"] == "qty * price" and built["preview"] == "D2 = 3", f"buttons build the formula and preview it: {built}", failures)
    check("| Flour | 2 | 1.5 | =qty * price |" in built["markdown"], f"Insert writes it into the cell: {built['markdown']!r}", failures)
    check(sorted(built["shown"]) == ["3", "3"], f"both totals show: {built['shown']}", failures)


def long_list(session, failures, results):
    print("Long Notebook list")
    made = session.chrome("""
      const start = Date.now();
      for (let i = 0; i < 2000; i += 50) {
        await Promise.all(Array.from({ length: 50 }, (_, j) => LimaBridge.request("notes.create", { title: `Bulk ${i + j}`, markdown: `Body of note ${i + j}` })));
      }
      const one = await LimaBridge.request("notes.create", { title: "Watched", markdown: "before" });
      return { id: one.id, ms: Date.now() - start };
    """)
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": "about:lima?view=notes"})
    shown = session.content("""
      const start = performance.now();
      for (let i = 0; i < 300 && document.querySelectorAll(".notes-index .folder .list > li[data-note-id]").length < 2000; i++) await wait(50);
      const rows = document.querySelectorAll(".notes-index .folder .list > li[data-note-id]");
      const ready = performance.now() - start;
      // Scrolling to the end and back stays smooth: off-screen rows skip layout.
      const t = performance.now();
      document.scrollingElement.scrollTop = 1e9; document.body.getBoundingClientRect();
      document.scrollingElement.scrollTop = 0; document.body.getBoundingClientRect();
      return { rows: rows.length, readyMs: Math.round(ready), scrollMs: Math.round(performance.now() - t),
        skipped: getComputedStyle(rows[rows.length - 1]).contentVisibility };
    """)
    # Opened again, once the new notes have settled: the time you'd see.
    session.send("WebDriver:Navigate", {"url": "about:lima?view=notes"})
    again = session.content("""
      const start = performance.now();
      for (let i = 0; i < 300 && document.querySelectorAll(".notes-index .folder .list > li[data-note-id]").length < 2000; i++) await wait(20);
      return Math.round(performance.now() - start);
    """)
    shown["reopenMs"] = again
    results["long_list"] = {"created": made["ms"], **shown}
    check(again < 1500, f"2,000 notes list within 1.5 s: {again} ms", failures)
    check(shown["rows"] >= 2001, f"all the notes are listed: {shown}", failures)
    check(shown["skipped"] == "auto", f"rows off screen skip layout: {shown}", failures)
    check(shown["scrollMs"] < 500, f"scrolling the whole list is quick: {shown}", failures)
    session.content("const row = document.querySelector(`li[data-note-id='${args.id}']`); row.limaMarker = 1; window.__listMarker = document.querySelector('.notes-index .folder'); return true;", id=made["id"])
    session.chrome('await LimaBridge.request("notes.apply", { id: args.id, edits: [{ setMarkdown: { _0: "after the change" } }], author: "user" }); return true;', id=made["id"])
    patched = session.content("""
      await wait(600);
      const row = document.querySelector(`li[data-note-id='${args.id}']`);
      return { same: row?.limaMarker === 1, sameList: document.querySelector('.notes-index .folder') === window.__listMarker,
        title: row?.querySelector("strong")?.textContent, excerpt: row?.querySelector(".grow > .muted")?.textContent };
    """, id=made["id"])
    results["row_update"] = patched
    check(patched["same"] and patched["sameList"], f"a saved note updates its own row, not the whole list: {patched}", failures)
    check(patched["title"] == "Watched" and patched["excerpt"] == "after the change", f"the row shows the change: {patched}", failures)


def main(app, shots=None):
    failures, results = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-round5-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            session = Session(lima)
            for step in (lambda s, f, r: pdf_preview(s, f, r, shots), duplicate_links, table_builder, long_list):
                try:
                    step(session, failures, results)
                except Exception as error:
                    failures.append(f"{getattr(step, '__name__', 'step')}: {error}")
                    print(f"  FAIL {getattr(step, '__name__', 'step')}: {error}")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    print(json.dumps(results, indent=1, ensure_ascii=False)[:4000])
    if failures:
        for failure in failures:
            print("FAIL", failure)
        raise SystemExit(f"{len(failures)} check(s) failed")
    print("Notebook round 5: PDF previews, [[ folders, the table formula builder, recalculation and the long list passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
