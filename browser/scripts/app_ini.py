#!/usr/bin/env python3
"""Write Lima's identity into a compiled engine's application.ini.

The engine reports what it was compiled with (Services.appinfo): Gecko's
version (162.0, then 163.0...) and the engine's build ID, which is also the
compatibility version profiles record, and Lima's name, remoting name and
profile folder ("Lima Browser") from lima-gecko's configuration. This file
keeps Contents/Resources/application.ini saying the same, for tools that read
it. Lima's own version is in Info.plist and lima.cfg (lima.version). The
[Gecko] section is left alone.

  app_ini.py <Lima.app>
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
    args = parser.parse_args()
    lima = json.loads((ROOT / "browser/lima.lock.json").read_text())["lima"]
    values = {
        "Vendor": lima["displayName"],
        "Name": lima["displayName"],
        "RemotingName": lima["remotingName"],
        "Profile": lima["profileName"],
    }
    ini = Path(args.app) / "Contents/Resources/application.ini"
    ini.write_text(rewrite(ini.read_text(), values))
    print(f"    application.ini: profile {lima['profileName']}")


if __name__ == "__main__":
    main()
