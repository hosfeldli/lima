#!/usr/bin/env python3
"""Register the files Lima's document viewers show, so Finder's Open With
lists Lima for them. Lima is a Viewer and an Alternate handler: it's offered,
never made the default app for a kind of file.

    document_types.py Lima.app/Contents/Info.plist

The kinds match ui/documents.sys.mjs; documents.py checks the packaged
Info.plist.
"""
import plistlib
import sys

NAME = "Lima document viewer"

# Well-known kinds by Uniform Type Identifier.
TYPES = [
    ("Word document", ["org.openxmlformats.wordprocessingml.document", "com.microsoft.word.doc", "public.rtf",
                       "com.apple.rtfd", "org.oasis-open.opendocument.text", "com.apple.webarchive"]),
    ("Spreadsheet", ["org.openxmlformats.spreadsheetml.sheet", "com.microsoft.excel.sheet.macroenabled.12", "com.microsoft.excel.xls",
                     "public.comma-separated-values-text", "public.tab-separated-values-text", "org.oasis-open.opendocument.spreadsheet",
                     "com.apple.iwork.numbers.sffnumbers", "com.apple.iwork.numbers.numbers"]),
    ("Presentation", ["org.openxmlformats.presentationml.presentation", "com.microsoft.powerpoint.ppt",
                      "org.oasis-open.opendocument.presentation", "com.apple.iwork.keynote.sffkey", "com.apple.iwork.keynote.key"]),
    ("Pages document", ["com.apple.iwork.pages.sffpages", "com.apple.iwork.pages.pages"]),
    ("Markdown", ["net.daringfireball.markdown"]),
    ("EPUB book", ["org.idpf.epub-container"]),
    ("Picture", ["public.heic", "public.heif", "public.tiff", "com.adobe.photoshop-image", "com.adobe.raw-image", "public.camera-raw-image"]),
    ("Source code", ["public.source-code", "public.script", "public.shell-script", "public.python-script", "public.ruby-script",
                     "com.netscape.javascript-source", "public.swift-source", "public.c-source", "public.c-header", "public.c-plus-plus-source",
                     "public.objective-c-source", "public.yaml", "public.css", "com.apple.property-list"]),
    ("ZIP archive", ["public.zip-archive"]),
]

# Kinds macOS may not have a type for, by extension.
EXTENSIONS = ["md", "markdown", "mdown", "mkd", "ts", "tsx", "jsx", "mjs", "cjs", "go", "rs", "kt", "toml", "ini", "cfg", "conf",
              "env", "gradle", "properties", "lock", "vue", "svelte", "dart", "ex", "exs", "zig", "tf", "proto", "graphql", "log"]


def entries():
    rows = [{"CFBundleTypeName": f"{NAME}: {label}", "CFBundleTypeRole": "Viewer", "LSHandlerRank": "Alternate",
             "LSItemContentTypes": utis} for label, utis in TYPES]
    rows.append({"CFBundleTypeName": f"{NAME}: other text", "CFBundleTypeRole": "Viewer", "LSHandlerRank": "Alternate",
                 "CFBundleTypeExtensions": EXTENSIONS})
    return rows


def main(path):
    with open(path, "rb") as handle:
        info = plistlib.load(handle)
    kept = [row for row in info.get("CFBundleDocumentTypes", []) if not str(row.get("CFBundleTypeName", "")).startswith(NAME)]
    info["CFBundleDocumentTypes"] = kept + entries()
    with open(path, "wb") as handle:
        plistlib.dump(info, handle)
    print(f"    document viewers: {len(entries())} kinds registered for Open With")


if __name__ == "__main__":
    main(sys.argv[1])
