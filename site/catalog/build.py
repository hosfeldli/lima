#!/usr/bin/env python3
"""Builds Lima's feature catalog from the help pages and release notes.

  site/help/*.md         ->  site/public/features.html  (/features)
  docs/releases/v*.md

  python3 site/catalog/build.py           write the page
  python3 site/catalog/build.py --check   fail if the page is out of date

Every help page is read (a new site/help/*.md is picked up with no change
here): each ## and ### section becomes an entry linking to its anchor, and
so does each list item that starts in bold ("**Pin it:** right-click...")
and each row of a two-column table with a heading. Release notes for the current major
version add their sections and list items, tagged with the version; Fixed,
Changed, Security and Retired sections aren't features and are left out.
An entry whose title matches one already in the help keeps the help's link
and takes the version as a tag. The output depends only on the sources, so
the same input always gives the same bytes. The search field is
site/public/features.js (the site's CSP allows no inline script).
"""
import html
import importlib.util
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SITE = HERE.parent
HELP = SITE / "help"
RELEASES = SITE.parent / "docs" / "releases"
OUT = SITE / "public" / "features.html"
RELEASE_URL = "https://github.com/hosfeldli/lima/releases/tag/v{version}"
# Release-note sections that describe fixes or removals rather than features.
SKIP_SECTION = re.compile(r"^(fixed|fixes|changed|security|retired|removed)\b", re.I)


def _help_build():
    spec = importlib.util.spec_from_file_location("lima_help_build", HELP / "build.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


helpbuild = _help_build()


class CatalogError(Exception):
    pass


def rel(path):
    return path.relative_to(SITE.parent).as_posix()


# Markdown, the same subset site/help/build.py renders.

def plain(text):
    text = re.sub(r"\[([^\]]+)\]\([^)\s]+\)", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = text.replace("**", "")
    return re.sub(r"\s+", " ", text).strip()


def sentences(text):
    return [s for s in re.split(r"(?<=[.!?])\s+(?=[^a-z\s])", text) if s]


def lead(text):
    """The first sentence, or the first two when the first is a question."""
    parts = sentences(text)
    if not parts:
        return ""
    if parts[0].endswith("?") and len(parts) > 1:
        return f"{parts[0]} {parts[1]}"
    return parts[0]


def upper_first(raw):
    """Capitalises a description, unless it starts with code (`gh`) or a name
    such as macOS or iPhone."""
    text = plain(raw)
    word = text.split(" ", 1)[0]
    if raw.lstrip().startswith("`") or not word[:1].islower() or re.search(r"[A-Z]", word):
        return text
    return text[:1].upper() + text[1:]


def blocks(markdown):
    """Yields ("heading", level, text), ("para", text), ("list", [items]) and
    ("table", [rows]) the way site/help/build.py's render() splits them."""
    lines = markdown.strip().split("\n")
    i, out = 0, []
    block = re.compile(r"^(#{2,3} |\| |- |\d+\. )")
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        heading = re.match(r"^(#{2,3}) (.+)$", line)
        if heading:
            out.append(("heading", len(heading.group(1)), heading.group(2).strip()))
            i += 1
        elif line.startswith("| "):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                rows.append([cell.strip() for cell in lines[i].strip().strip("|").split("|")])
                i += 1
            out.append(("table", [row for row in rows if not all(set(cell) <= set("-: ") for cell in row)]))
        elif re.match(r"^(- |\d+\. )", line):
            items = []
            while i < len(lines) and re.match(r"^(- |\d+\. )", lines[i]):
                items.append(re.sub(r"^(- |\d+\. )", "", lines[i]))
                i += 1
            out.append(("list", items))
        else:
            para = []
            while i < len(lines) and lines[i].strip() and not block.match(lines[i]):
                para.append(lines[i].strip())
                i += 1
            out.append(("para", " ".join(para)))
    return out


def sections(markdown):
    """Splits a page into (heading or None, level, [blocks]) by ## and ###."""
    current = [None, 0, []]
    found = [current]
    for item in blocks(markdown):
        if item[0] == "heading":
            current = [item[2], item[1], []]
            found.append(current)
        else:
            current[2].append(item)
    return [tuple(section) for section in found if section[0] or section[2]]


def first_sentence(section_blocks):
    for kind, *rest in section_blocks:
        if kind == "para":
            text = plain(rest[0])
        elif kind == "list" and rest[0]:
            text = plain(rest[0][0])
        else:
            continue
        if text:
            return lead(text).rstrip(":;")
    return ""


def split_item(raw):
    """A list item as (title, description), or None when it's only part of a
    sentence. "**Pin it:** right-click..." splits at the colon; "**Reader**
    shows just the article" is titled by its bold words; an item without bold
    ("Pop out any part of a page...") by its first sentence."""
    raw = raw.strip()
    if raw.endswith(";") or plain(raw)[:1].islower():
        return None
    bold = re.match(r"\*\*(.+?)\*\*(.*)$", raw)
    if bold:
        name, rest = plain(bold.group(1)), bold.group(2)
        if name.endswith((":", ".")):
            # "**Calculations:** `12% of 340`" or "**Four dots.** The PIN shows as..."
            return name.rstrip(":.").strip(), upper_first(lead(rest.strip())) if plain(rest) else ""
        if name.endswith("?"):
            return name, upper_first(lead(rest.strip())) if plain(rest) else ""
        if rest.lstrip().startswith(":"):
            return name.strip(), upper_first(lead(rest.lstrip()[1:].strip()))
        leftover = re.findall(r"[^\W\d_]+", plain(re.sub(r"\*\*.+?\*\*", "", rest)))
        if not [word for word in leftover if word not in ("and", "or")]:
            # Only bold names ("**Rename**, **Change Icon…** and **Folder Color**").
            return (plain(raw).rstrip("."), "") if "**" in rest else None
        return name.rstrip(",.").strip(), lead(plain(raw))
    text = plain(raw)
    colon = text.find(": ")
    if 0 < colon <= (60 if len(sentences(text)[0]) <= 90 else 110):
        return text[:colon], upper_first(lead(text[colon + 2:]))
    parts = sentences(text)
    return parts[0].rstrip("."), (parts[1] if len(parts) > 1 else "")


def key(title):
    return re.sub(r"[^a-z0-9⌘⌥⇧⌃]+", "", re.sub(r"^\d+\.\s*", "", title.lower()))


# Sources.

def help_slugs():
    found = sorted(path.stem for path in HELP.glob("*.md"))
    return [slug for slug in helpbuild.ORDER if slug in found] + [slug for slug in found if slug not in helpbuild.ORDER]


def load_help(slug):
    path = HELP / f"{slug}.md"
    try:
        meta, body = helpbuild.load(slug)
    except (ValueError, OSError) as error:
        raise CatalogError(f"{rel(path)}: can't read its front matter (--- title: / summary: ---): {error}")
    for field in ("title", "summary"):
        if not meta.get(field, "").strip():
            raise CatalogError(f"{rel(path)}: front matter has no {field}")
    if not body.strip():
        raise CatalogError(f"{rel(path)}: the page is empty")
    return meta, body


def help_group(slug):
    meta, body = load_help(slug)
    entries, seen = [], set()

    def add(title, description, anchor, section):
        title = title.strip()
        if not title or key(title) in seen:
            return
        seen.add(key(title))
        href = f"/help/{slug}" + (f"#{anchor}" if anchor else "")
        entries.append({"title": title, "description": description, "href": href,
                        "context": section or "", "versions": []})

    for heading, _level, section_blocks in sections(body):
        anchor = helpbuild.anchor(heading) if heading else ""
        label = re.sub(r"^\d+\.\s*", "", plain(heading)) if heading else ""
        if heading:
            add(label, first_sentence(section_blocks), anchor, "")
        for kind, *rest in section_blocks:
            if kind == "list":
                for item in rest[0]:
                    found = split_item(item) if item.startswith("**") else None
                    if found:
                        add(found[0], found[1], anchor, label)
            elif kind == "table":
                rows = rest[0]
                if len(rows) > 1 and len(rows[0]) == 2 and rows[0][0] and all(len(row) == 2 for row in rows[1:]):
                    for row in rows[1:]:
                        add(plain(row[0]), upper_first(row[1]), anchor, label)
    if not entries:
        raise CatalogError(f"{rel(HELP / (slug + '.md'))}: found no ## sections or bold list items to list")
    return {"id": f"help-{slug}", "title": meta["title"], "summary": meta["summary"], "href": f"/help/{slug}", "entries": entries}


def version_of(path):
    match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", path.stem)
    if not match:
        raise CatalogError(f"{rel(path)}: release notes are named v<major>.<minor>.<patch>.md")
    return tuple(int(part) for part in match.groups())


def release_groups():
    paths = sorted(RELEASES.glob("v*.md"), key=version_of, reverse=True)
    if not paths:
        return []
    major = version_of(paths[0])[0]
    groups = []
    for path in paths:
        version = version_of(path)
        if version[0] != major:
            continue
        name = ".".join(map(str, version))
        body = path.read_text()
        found = sections(body)
        if not any(heading for heading, _, _ in found):
            raise CatalogError(f"{rel(path)}: found no ## sections")
        entries = []
        for heading, _level, section_blocks in found:
            if heading and SKIP_SECTION.match(heading):
                continue
            if heading and any(kind == "para" for kind, *_ in section_blocks):
                entries.append((plain(heading).rstrip("."), first_sentence(section_blocks)))
            for kind, *rest in section_blocks:
                if kind != "list":
                    continue
                for item in rest[0]:
                    # Pieces of a sentence ("read text in pictures;") belong to the section above.
                    found = split_item(item)
                    if found:
                        entries.append(found)
        groups.append({"id": "v" + name.replace(".", "-"), "title": f"New in Lima {name}", "version": name,
                       "summary": "From the release notes.", "href": RELEASE_URL.format(version=name),
                       "entries": [{"title": t, "description": d, "href": RELEASE_URL.format(version=name), "context": "",
                                    "versions": [name], "external": True} for t, d in entries if t]})
    return groups


def collect():
    groups = [help_group(slug) for slug in help_slugs()]
    by_key = {}
    for group in groups:
        for entry in group["entries"]:
            by_key.setdefault(key(entry["title"]), entry)
    releases = release_groups()
    # Oldest first, so a help entry is tagged with the release that introduced it.
    for group in reversed(releases):
        kept = []
        for entry in group["entries"]:
            match = by_key.get(key(entry["title"]))
            if match is None:
                by_key[key(entry["title"])] = entry
                kept.append(entry)
            elif not match.get("external"):
                if not match["versions"]:
                    match["versions"].append(group["version"])
            # A later release repeating an earlier release's title adds nothing new.
        group["entries"] = kept
    return groups + [group for group in releases if group["entries"]]


# The page.

def entry_html(entry, group):
    title = html.escape(entry["title"])
    attrs = ' rel="noopener"' if entry.get("external") else ""
    meta = []
    if entry["context"]:
        meta.append(html.escape(entry["context"]))
    tags = "".join(f'<span class="catalog-tag">{html.escape(v)}</span>' for v in entry["versions"] if not entry.get("external"))
    description = f'<span class="catalog-desc">{html.escape(entry["description"])}</span>' if entry["description"] else ""
    context = f'<span class="catalog-context">{" · ".join(meta)}</span>' if meta else ""
    search = " ".join(filter(None, [entry["title"], entry["description"], entry["context"], group["title"]] + entry["versions"])).lower()
    return (f'\n        <li data-search="{html.escape(search)}"><a href="{html.escape(entry["href"])}"{attrs}>'
            f'<strong>{title}</strong>{tags}</a>{description}{context}</li>')


def page(groups):
    total = sum(len(group["entries"]) for group in groups)
    head = helpbuild.HEAD.format(
        title="Every Lima feature · Lima Help",
        description=f"A searchable list of everything Lima does: {total} features from the help pages and release notes.",
        path="/features").replace(' aria-current="page"', "").replace(
        '<link rel="stylesheet" href="/help.css">', '<link rel="stylesheet" href="/help.css">\n  <script src="/features.js" defer></script>')
    contents = "".join(
        f'<li><a href="#{group["id"]}">{html.escape(group["title"])}</a> <span class="catalog-count">{len(group["entries"])}</span></li>'
        for group in groups)
    sections_html = []
    for group in groups:
        link_attrs = ' rel="noopener"' if group.get("version") else ""
        items = "".join(entry_html(entry, group) for entry in group["entries"])
        sections_html.append(f"""
    <section class="catalog-group" id="{group["id"]}" aria-labelledby="{group["id"]}-title">
      <h2 id="{group["id"]}-title"><a href="{html.escape(group["href"])}"{link_attrs}>{html.escape(group["title"])}</a> <span class="catalog-count" data-count>{len(group["entries"])}</span></h2>
      <p class="catalog-summary">{html.escape(group["summary"])}</p>
      <ul class="catalog-list">{items}
      </ul>
    </section>""")
    return head + f"""  <main class="help-index catalog" id="content">
    <h1>Every Lima feature</h1>
    <p class="help-summary">{total} things Lima does, gathered from the help pages and the release notes. Each one links to where it's explained.</p>
    <div class="catalog-search" data-catalog-search hidden>
      <label for="catalog-filter">Search the list</label>
      <input id="catalog-filter" type="search" autocomplete="off" spellcheck="false" placeholder="Try “folder”, “⌘K” or “Touch ID”">
      <p class="catalog-status" role="status" aria-live="polite" data-status></p>
    </div>
    <nav class="catalog-contents" aria-label="Areas"><ol>{contents}</ol></nav>{"".join(sections_html)}
    <p class="catalog-empty" data-empty hidden>Nothing matches. Try fewer words, or search the <a href="/help/">help pages</a>.</p>
  </main>
""" + helpbuild.FOOT


def render_page():
    return page(collect())


def main(argv):
    try:
        text = render_page()
    except CatalogError as error:
        print(f"catalog: {error}", file=sys.stderr)
        return 1
    if "--check" in argv:
        if not OUT.is_file() or OUT.read_text() != text:
            print("catalog: site/public/features.html is out of date with the help pages or release notes; "
                  "run python3 site/catalog/build.py", file=sys.stderr)
            return 1
        print("catalog: features.html is up to date")
        return 0
    OUT.write_text(text)
    count = text.count("<li data-search=")
    print(f"built the feature catalog: {count} features")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
