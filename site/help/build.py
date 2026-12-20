#!/usr/bin/env python3
"""Builds Lima's help pages from the Markdown sources in this folder.

  site/help/<slug>.md  ->  site/public/help/<slug>.html  (one page per topic)
                           site/public/help/index.html   (the index, /help/)

Run after editing a topic. Only a small Markdown subset is understood:
## and ### headings, paragraphs, - and 1. lists, pipe tables, **bold**,
`code` and [label](url) links.
"""
import html
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "public" / "help"
# Reading order: what a new user needs first.
ORDER = ["getting-started", "tabs-and-folders", "mini-lima", "containers", "clear-all-and-cleanup", "command-palette", "notebook", "cookbook",
         "timeline", "today-and-google", "automations", "import-bookmarks", "connect-an-ai-app", "camera-and-microphone", "when-something-goes-wrong", "sync", "data", "privacy"]
# A new topic not placed above still gets built, after the others.
ORDER += sorted(path.stem for path in HERE.glob("*.md") if path.stem not in ORDER)


def inline(text):
    parts = re.split(r"(`[^`]+`)", text)
    out = []
    for part in parts:
        if part.startswith("`") and part.endswith("`") and len(part) > 1:
            out.append(f"<code>{html.escape(part[1:-1], quote=False)}</code>")
            continue
        piece = html.escape(part, quote=False)
        piece = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", piece)
        piece = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", lambda m: f'<a href="{html.escape(m.group(2))}">{m.group(1)}</a>', piece)
        piece = re.sub(r"(?<![\w/:\">])([\w.+-]+@[\w-]+\.[\w.]+)\b", r'<a href="mailto:\1">\1</a>', piece)
        out.append(piece)
    return "".join(out)


def anchor(title):
    return re.sub(r"[^a-z0-9]+", "-", re.sub(r"^\d+\.\s*", "", title.lower())).strip("-")


def render(markdown):
    lines = markdown.strip().split("\n")
    parts, i = [], 0
    block = re.compile(r"^(#{2,3} |\| |- |\d+\. )")
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        heading = re.match(r"^(#{2,3}) (.+)$", line)
        if heading:
            level, title = len(heading.group(1)), heading.group(2).strip()
            parts.append(f'<h{level} id="{anchor(title)}">{inline(title)}</h{level}>')
            i += 1
        elif line.startswith("| "):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                rows.append([cell.strip() for cell in lines[i].strip().strip("|").split("|")])
                i += 1
            head, body = rows[0], [row for row in rows[1:] if not all(set(cell) <= set("-: ") for cell in row)]
            parts.append('<div class="table"><table><thead><tr>' + "".join(f'<th scope="col">{inline(c)}</th>' for c in head) +
                         "</tr></thead><tbody>" + "".join("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in row) + "</tr>" for row in body) +
                         "</tbody></table></div>")
        elif re.match(r"^(- |\d+\. )", line):
            ordered = bool(re.match(r"^\d+\. ", line))
            items = []
            while i < len(lines) and re.match(r"^(- |\d+\. )", lines[i]):
                items.append(re.sub(r"^(- |\d+\. )", "", lines[i]))
                i += 1
            tag = "ol" if ordered else "ul"
            parts.append(f"<{tag}>" + "".join(f"<li>{inline(item)}</li>" for item in items) + f"</{tag}>")
        else:
            para = []
            while i < len(lines) and lines[i].strip() and not block.match(lines[i]):
                para.append(lines[i].strip())
                i += 1
            parts.append(f"<p>{inline(' '.join(para))}</p>")
    return "\n".join(parts)


def load(slug):
    text = (HERE / f"{slug}.md").read_text()
    front, body = text.split("---", 2)[1:]
    meta = dict(line.split(": ", 1) for line in front.strip().split("\n"))
    return meta, body


HEAD = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{title}</title>
  <meta name="description" content="{description}">
  <meta name="color-scheme" content="light dark">
  <link rel="canonical" href="https://lima.liamhosfeld.com{path}">
  <link rel="icon" href="/lima.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">
  <link rel="stylesheet" href="/help.css">
</head>
<body class="help">
  <a class="skip" href="#content">Skip to content</a>
  <header class="topbar">
    <div class="topbar-inner">
      <a class="brand" href="/" aria-label="Lima home"><img src="/lima.svg" alt="" width="26" height="26"><span>Lima</span></a>
      <nav class="topnav" aria-label="Site"><a href="/">Try it</a><a href="/#more">Features</a><a href="/#privacy">Privacy</a><a href="/#faq">Questions</a><a href="/help/" aria-current="page">Help</a></nav>
      <a class="button primary small" href="/download">Download</a>
    </div>
  </header>
"""
FOOT = """  <footer class="foot">
    <p>Can't find it? Email <a href="mailto:lima.issues@gmail.com">lima.issues@gmail.com</a> or open an <a href="https://github.com/hosfeldli/lima/issues">issue on GitHub</a>.</p>
    <p><a href="/">Lima</a> · <a href="/help/">Help</a> · <a href="/features">All features</a> · <a href="/legal/privacy">Privacy</a> · <a href="/legal">Legal</a></p>
  </footer>
</body>
</html>
"""


def nav(docs, current):
    mark = ' aria-current="page"'
    items = "".join(
        f'<li><a href="/help/{slug}"{mark if slug == current else ""}>{html.escape(docs[slug]["title"])}</a></li>'
        for slug in ORDER)
    return f'<nav class="help-nav" aria-label="Help topics"><p><a href="/help/">Help</a></p><ol>{items}</ol></nav>'


def page(slug, docs, body):
    meta = docs[slug]
    position = ORDER.index(slug)
    following = ORDER[position + 1] if position + 1 < len(ORDER) else None
    nxt = f'<p class="help-next">Next: <a href="/help/{following}">{html.escape(docs[following]["title"])}</a></p>' if following else ""
    return HEAD.format(title=f'{html.escape(meta["title"])} · Lima Help', description=html.escape(meta["summary"]), path=f"/help/{slug}") + f"""  <main class="help-layout" id="content">
    {nav(docs, slug)}
    <article class="help-body">
      <h1>{html.escape(meta["title"])}</h1>
      <p class="help-summary">{html.escape(meta["summary"])}</p>
{body}
      {nxt}
    </article>
  </main>
""" + FOOT


def index(docs):
    rows = "".join(f"""
        <li><a href="/help/{slug}"><strong>{html.escape(docs[slug]["title"])}</strong><span>{html.escape(docs[slug]["summary"])}</span></a></li>""" for slug in ORDER)
    return HEAD.format(title="Lima Help", description="Short, task-based help for Lima: tabs and folders, Clear All and Cleanup, ⌘K, the Notebook, the timeline, MCP, and camera and microphone.",
                       path="/help/") + f"""  <main class="help-index" id="content">
    <h1>Lima Help</h1>
    <p class="help-summary">Short answers for getting things done. Press ⌘K in Lima and type what you're after; most of these are one command away.</p>
    <p class="help-all">Looking for something specific? <a href="/features">See every feature in one list</a>.</p>
    <ol class="help-topics">{rows}
    </ol>
  </main>
""" + FOOT


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    docs, bodies = {}, {}
    for slug in ORDER:
        docs[slug], body = load(slug)
        bodies[slug] = render(body)
    for slug in ORDER:
        (OUT / f"{slug}.html").write_text(page(slug, docs, bodies[slug]))
    (OUT / "index.html").write_text(index(docs))
    print(f"built {len(ORDER)} help pages and the index")


if __name__ == "__main__":
    main()
