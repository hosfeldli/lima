#!/usr/bin/env python3
"""Write Lima's identity into a compiled engine's application.ini.

Gecko reads the app's version, build ID and profile folder from
Contents/Resources/application.ini. A source-built engine carries Gecko's
version there (162.0), which would trip Firefox's downgrade protection
against profiles Lima 6.x already wrote, so assembly writes Lima's values,
as the repack's own application.ini does. The [Gecko] section (the platform
version add-ons check against) is left alone, which keeps the engine
reusable across Lima releases.

  app_ini.py <Lima.app> --version V --build-id ID --source-stamp SHA
"""
import argparse
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]


def rewrite(text, values):
    """Set keys in the [App] section, adding missing ones; other sections untouched."""
    lines = text.splitlines()
    out, section, seen = [], None, set()
    start = end = None
    for line in lines:
        header = re.match(r"^\s*\[([^\]]+)\]\s*$", line)
        if header:
            if section == "App":
                end = len(out)
            section = header.group(1)
            if section == "App":
                start = len(out)
            out.append(line)
            continue
        key = line.split("=", 1)[0].strip() if "=" in line and not line.lstrip().startswith((";", "#")) else None
        if section == "App" and key in values:
            out.append(f"{key}={values[key]}")
            seen.add(key)
            continue
        out.append(line)
    if start is None:
        raise ValueError("application.ini has no [App] section")
    if end is None:
        end = len(out)
    missing = [f"{key}={value}" for key, value in values.items() if key not in seen]
    # Before any blank lines that end the section.
    while end > start + 1 and not out[end - 1].strip():
        end -= 1
    out[end:end] = missing
    return "\n".join(out) + "\n"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("app")
    parser.add_argument("--version", required=True)
    parser.add_argument("--build-id", required=True)
    parser.add_argument("--source-stamp", required=True)
    args = parser.parse_args()
    lima = json.loads((ROOT / "browser/lima.lock.json").read_text())["lima"]
    if not re.fullmatch(r"\d{14}", args.build_id):
        parser.error("--build-id must be YYYYMMDDhhmmss")
    values = {
        "Vendor": lima["displayName"],
        "Name": lima["displayName"],
        "RemotingName": lima["remotingName"],
        "Version": args.version,
        "BuildID": args.build_id,
        "Profile": lima["profileName"],
        "SourceRepository": "https://github.com/hosfeldli/lima",
        "SourceStamp": args.source_stamp,
    }
    ini = Path(args.app) / "Contents/Resources/application.ini"
    ini.write_text(rewrite(ini.read_text(), values))
    print(f"    application.ini: Lima {args.version}, profile {lima['profileName']}")


if __name__ == "__main__":
    main()
