#!/usr/bin/env python3
"""Sign and verify Lima.app with the hardened runtime.

    lima_codesign.py capture <Zen.app> <entitlements.json>
    lima_codesign.py sign    <Lima.app> <entitlements.json> --identity ID [--keychain PATH] [--secure-timestamp]
    lima_codesign.py verify  <Lima.app> <entitlements.json> [--certificate-sha256 HEX]

`capture` records the entitlements of every Mach-O in the pinned, notarized
Zen release, so a Zen bump carries Zen's own entitlement changes forward
instead of relying on a hand-kept copy. `sign` applies Lima's policy on top
and signs innermost code first (never `--deep`, which gives every binary the
same entitlements). `verify` re-derives the policy and checks every binary.
"""

import argparse
import hashlib
import json
import os
import plistlib
import re
import subprocess
import sys
import tempfile

# Entitlements only Zen's Apple-issued provisioning profile can grant.
RESTRICTED_PREFIXES = ("com.apple.application-identifier", "com.apple.developer.", "keychain-access-groups")
# Granted only through Lima's own provisioning profile (Contents/
# embedded.provisionprofile, from browser/signing/Lima.provisionprofile):
# macOS lets a browser use iCloud Keychain and phone passkeys only with the
# web-browser credential entitlement, which needs the App ID beside it.
PROFILE = "Contents/embedded.provisionprofile"
PROFILE_KEYS = (
    "com.apple.application-identifier",
    "com.apple.developer.team-identifier",
    "com.apple.developer.web-browser.public-key-credential",
)
# Lima's helper app keeps the store's data key and the secrets key in the
# Data Protection keychain under Lima's team group (docs/architecture/
# secrets.md, L-2). That needs an App ID and keychain group, so the helper
# has its own profile (from browser/signing/LimaHelper.provisionprofile).
# Without it the helper is signed with no entitlements and Lima keeps the
# keys in their sealed files.
HELPER = "Contents/MacOS/lima-helper.app"
HELPER_PROFILE = HELPER + "/Contents/embedded.provisionprofile"
HELPER_EXECUTABLE = HELPER + "/Contents/MacOS/lima-host"
KEY_GROUP_SUFFIX = ".dev.lima.keys"
# Never shipped: these let other processes inject into or debug Lima.
FORBIDDEN = (
    "com.apple.security.get-task-allow",
    "com.apple.security.cs.allow-dyld-environment-variables",
    "com.apple.security.cs.disable-executable-page-protection",
)
DISABLE_LIBRARY_VALIDATION = "com.apple.security.cs.disable-library-validation"
# Camera, microphone and location for websites you allow. Without one of
# these on both the launcher and the engine, macOS refuses that device
# silently (no prompt, no error), so `verify` fails the build without them.
MEDIA_ENTITLEMENTS = {
    "com.apple.security.device.camera": True,
    "com.apple.security.device.audio-input": True,
    "com.apple.security.personal-information.location": True,
}
MEDIA_USAGE_KEYS = ("NSCameraUsageDescription", "NSMicrophoneUsageDescription",
                    "NSLocationUsageDescription", "NSLocationWhenInUseUsageDescription")

# Lima's own executables (relative to Lima.app).
LIMA_ENTITLEMENTS = {
    # TCC can hold the bundle launcher responsible for requests from Gecko.
    "Contents/MacOS/lima": MEDIA_ENTITLEMENTS,
    "Contents/MacOS/lima-host": {
        "com.apple.security.automation.apple-events": True,     # music controls
        "com.apple.security.personal-information.calendars": True,  # meetings, reminders
        "com.apple.security.device.audio-input": True,  # the music notes hear the beat (system audio tap)
    },
    # lima-host again, as a background-only app for the hotkey helpers.
    "Contents/MacOS/lima-helper.app/Contents/MacOS/lima-host": {},
    # Harper's language server (Apache-2.0), the grammar engine: no entitlements.
    "Contents/MacOS/lima-helper.app/Contents/Resources/grammar/harper-ls": {},
    # Google's gws (Apache-2.0), which Sign in with Google runs: no entitlements.
    "Contents/Resources/gws/gws": {},
    # "Save to Lima" in other apps' Share menus. macOS loads only sandboxed
    # extensions; this one may write exactly one folder, where Lima's runtime
    # picks up what you shared (native/Sources/LimaShareDrop).
    "Contents/PlugIns/LimaShare.appex/Contents/MacOS/LimaShare": {
        "com.apple.security.app-sandbox": True,
        "com.apple.security.temporary-exception.files.home-relative-path.read-write": [
            "/Library/Application Support/Lima Browser/Shared Items/",
        ],
    },
}
SHARE_EXTENSION = "Contents/PlugIns/LimaShare.appex"
# The engine is the responsible process for permission prompts raised by its children.
ENGINE_EXTRAS = {
    **MEDIA_ENTITLEMENTS,
    "com.apple.security.automation.apple-events": True,
    "com.apple.security.personal-information.calendars": True,
}

ENGINE_PATHS = ("Contents/MacOS/zen", "Contents/MacOS/lima")

# Firefox's own hardened-runtime entitlements (security/mac/hardenedruntime/
# v2/production in Gecko), which Mozilla applies when it signs, as Zen's
# notarized release carries them. A compiled engine is only linker-signed, so
# `capture` takes these for its executables: without allow-jit the engine
# crashes at startup under the hardened runtime.
FIREFOX_ENTITLEMENTS = {
    "Contents/MacOS/lima": {
        "com.apple.security.cs.allow-jit": True,
        "com.apple.security.cs.disable-library-validation": True,
        "com.apple.security.device.audio-input": True,
        "com.apple.security.device.camera": True,
        "com.apple.security.device.usb": True,
        "com.apple.security.personal-information.location": True,
        "com.apple.security.smartcard": True,
    },
    "Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container": {"com.apple.security.cs.allow-jit": True},
    "Contents/MacOS/media-plugin-helper.app/Contents/MacOS/Lima Media Plugin Helper": {
        "com.apple.security.cs.disable-library-validation": True,
    },
    "Contents/MacOS/gpu-helper.app/Contents/MacOS/Lima GPU Helper": {},
}

# Zen code Lima does not ship: its updater and privileged install helpers.
REMOVED = (
    "Contents/MacOS/updater.app",
    "Contents/Library/LaunchServices",
)


def run(*args, check=True, capture=True):
    result = subprocess.run(args, check=False, capture_output=capture, text=True)
    if check and result.returncode != 0:
        sys.exit(f"error: {' '.join(args)}\n{result.stderr.strip()}")
    return result


def is_macho(path):
    if os.path.islink(path) or not os.path.isfile(path):
        return False
    with open(path, "rb") as handle:
        magic = handle.read(4)
    return magic in (b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe", b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca")


def is_executable_image(path):
    """True for MH_EXECUTE images; dylibs and bundles carry no entitlements."""
    import struct

    with open(path, "rb") as handle:
        header = handle.read(8)
        offset = 0
        if header[:4] == b"\xca\xfe\xba\xbe":  # fat: use the first slice
            handle.seek(8 + 8)
            offset = struct.unpack(">I", handle.read(4))[0]
        handle.seek(offset + 12)
        return struct.unpack("<I", handle.read(4))[0] == 2


def walk_machos(root):
    for directory, subdirectories, files in os.walk(root):
        subdirectories.sort()
        for name in sorted(files):
            path = os.path.join(directory, name)
            if is_macho(path):
                yield os.path.relpath(path, root)


def nested_bundles(root):
    found = []
    for directory, subdirectories, _ in os.walk(root):
        for name in subdirectories:
            if name.endswith((".app", ".framework", ".bundle", ".appex", ".xpc")):
                found.append(os.path.relpath(os.path.join(directory, name), root))
    return sorted(found, key=lambda path: (-path.count(os.sep), path))


def bundle_executable(root, bundle):
    info = os.path.join(root, bundle, "Contents", "Info.plist")
    if not os.path.exists(info):
        info = os.path.join(root, bundle, "Resources", "Info.plist")  # frameworks
    if not os.path.exists(info):
        return None
    with open(info, "rb") as handle:
        name = plistlib.load(handle).get("CFBundleExecutable")
    if not name:
        return None
    for candidate in (os.path.join(bundle, "Contents", "MacOS", name), os.path.join(bundle, name)):
        if os.path.exists(os.path.join(root, candidate)):
            return os.path.normpath(candidate)
    return None


def entitlements_of(path, architecture=None):
    args = ["codesign", "-d", "--entitlements", "-", "--xml"]
    if architecture:
        args += ["--arch", architecture]
    result = run(*args, path, check=False)
    data = result.stdout.encode()
    start = data.find(b"<?xml")
    if result.returncode != 0 or start < 0:
        return {}
    return plistlib.loads(data[start:])


def policy(relative, upstream, executable, compiled=False):
    """The entitlements Lima ships for one binary.

    `compiled` marks a binary that came from the engine bundle. In a source
    build the Gecko executable itself is Contents/MacOS/lima; in a repack it
    is Contents/MacOS/zen and Contents/MacOS/lima is Lima's launcher.
    """
    if relative in LIMA_ENTITLEMENTS and not (compiled and relative in ENGINE_PATHS):
        return dict(LIMA_ENTITLEMENTS[relative])
    granted = {key: value for key, value in upstream.items()
               if not key.startswith(RESTRICTED_PREFIXES) and key not in FORBIDDEN}
    if executable:
        # Self-signed code has no Team ID, so library validation could never
        # match XUL and the other bundled libraries. They are sealed by the
        # app signature instead; DYLD_* injection stays blocked by the runtime.
        granted[DISABLE_LIBRARY_VALIDATION] = True
    if relative in ENGINE_PATHS:
        granted.update(ENGINE_EXTRAS)
    return granted


def browser_info(app):
    with open(os.path.join(app, "Contents", "Info.plist"), "rb") as handle:
        return plistlib.load(handle)


def profile_grants(app):
    """The passkey entitlements Lima's embedded profile allows, or {}."""
    path = os.path.join(app, PROFILE)
    if not os.path.exists(path):
        return {}
    decoded = run("security", "cms", "-D", "-i", path).stdout.encode()
    allowed = plistlib.loads(decoded).get("Entitlements", {})
    if not allowed.get("com.apple.developer.web-browser.public-key-credential"):
        sys.exit("error: the provisioning profile doesn't include Web Browser Public Key Credential Requests")
    bundle_id = browser_info(app)["CFBundleIdentifier"]
    app_id = allowed.get("com.apple.application-identifier", "")
    if not app_id.endswith("." + bundle_id):
        sys.exit(f"error: the provisioning profile is for {app_id}, not {bundle_id}")
    return {key: allowed[key] for key in PROFILE_KEYS if key in allowed}


def decode_profile(path):
    decoded = run("security", "cms", "-D", "-i", path).stdout.encode()
    return plistlib.loads(decoded)


def group_allowed(group, allowed):
    """A profile allows a keychain group by name or by a `TEAM.*` wildcard."""
    return any(group == entry or (entry.endswith("*") and group.startswith(entry[:-1])) for entry in allowed)


def helper_grants_from(profile, helper_id, now=None):
    """The entitlements the helper is signed with, from its profile's
    contents: its App ID, team and Lima's key group. Exits when the profile
    is for another App ID, has expired, or doesn't allow the group."""
    import datetime

    allowed = profile.get("Entitlements", {})
    app_id = allowed.get("com.apple.application-identifier", "")
    team = allowed.get("com.apple.developer.team-identifier", "")
    if not app_id.endswith("." + helper_id) or not re.fullmatch(r"[A-Z0-9]{10}", team or ""):
        sys.exit(f"error: the helper's provisioning profile is for {app_id or 'no App ID'}, not {helper_id}")
    expires = profile.get("ExpirationDate")
    now = now or datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    if expires is not None and expires.replace(tzinfo=None) <= now:
        sys.exit(f"error: the helper's provisioning profile expired on {expires:%Y-%m-%d}")
    group = team + KEY_GROUP_SUFFIX
    if not group_allowed(group, allowed.get("keychain-access-groups", [])):
        sys.exit(f"error: the helper's provisioning profile doesn't allow the keychain group {group}")
    grants = {
        "com.apple.application-identifier": app_id,
        "com.apple.developer.team-identifier": team,
        "keychain-access-groups": [group],
    }
    # Sync pairing checks that two Macs share an iCloud account through
    # CloudKit's user record ID (native/Sources/LimaRuntime/SyncRelay.swift,
    # `lima-helper.app … icloud-account`). Signed in only when the helper's
    # profile has the iCloud capability with Lima's container; without it
    # the helper says "unavailable" and Macs can't pair.
    container = "iCloud." + helper_id.removesuffix(".helper")
    if container in allowed.get("com.apple.developer.icloud-container-identifiers", []) and \
            "CloudKit" in allowed.get("com.apple.developer.icloud-services", []):
        grants["com.apple.developer.icloud-container-identifiers"] = [container]
        grants["com.apple.developer.icloud-services"] = ["CloudKit"]
        grants["com.apple.developer.icloud-container-environment"] = "Production"
    return grants


def helper_profile_grants(app):
    """The helper's keychain entitlements from its embedded profile, or {}."""
    path = os.path.join(app, HELPER_PROFILE)
    if not os.path.exists(path):
        return {}
    with open(os.path.join(app, HELPER, "Contents", "Info.plist"), "rb") as handle:
        helper_id = plistlib.load(handle)["CFBundleIdentifier"]
    return helper_grants_from(decode_profile(path), helper_id)


def capture(zen_app, output):
    records = {}
    compiled = not os.path.exists(os.path.join(zen_app, "Contents/MacOS/zen"))
    for relative in walk_machos(zen_app):
        path = os.path.join(zen_app, relative)
        executable = is_executable_image(path)
        entitlements = entitlements_of(path)
        if compiled and executable and relative in FIREFOX_ENTITLEMENTS:
            entitlements = {**FIREFOX_ENTITLEMENTS[relative], **entitlements}
        records[relative] = {"executable": executable, "entitlements": entitlements}
    if compiled and (missing := set(FIREFOX_ENTITLEMENTS) - set(records)):
        sys.exit("error: the compiled engine lacks " + ", ".join(sorted(missing)))
    with open(output, "w") as handle:
        json.dump({"schemaVersion": 1, "binaries": records}, handle, indent=2, sort_keys=True, default=bool)
    print(f"captured entitlements for {len(records)} Zen binaries")


def load_capture(path):
    with open(path) as handle:
        data = json.load(handle)
    if data.get("schemaVersion") != 1:
        sys.exit("error: unsupported entitlement capture")
    return data["binaries"]


def expected(app, captured):
    """relative path → entitlements, for every Mach-O now in Lima.app."""
    plan = {}
    for relative in walk_machos(app):
        record = captured.get(relative)
        if record is None and relative not in LIMA_ENTITLEMENTS:
            sys.exit(f"error: {relative} is neither from Zen nor a known Lima binary; add it to LIMA_ENTITLEMENTS")
        upstream = record["entitlements"] if record else {}
        executable = record["executable"] if record else is_executable_image(os.path.join(app, relative))
        plan[relative] = policy(relative, upstream, executable, compiled=record is not None)
    # The engine asks macOS for passkeys; the launcher is the bundle's main
    # executable, which the profile is checked against.
    grants = profile_grants(app)
    for relative in ENGINE_PATHS:
        if grants and relative in plan:
            plan[relative].update(grants)
    if HELPER_EXECUTABLE in plan:
        plan[HELPER_EXECUTABLE].update(helper_profile_grants(app))
    return plan


def codesign(path, identity, keychain, entitlements, secure_timestamp=False, identifier=None):
    # Notarization needs Apple's secure timestamp; self-signed builds skip it.
    timestamp = "--timestamp" if secure_timestamp else "--timestamp=none"
    args = ["codesign", "--force", timestamp, "--options", "runtime", "--sign", identity]
    if identifier:
        args += ["--identifier", identifier]
    if keychain:
        args += ["--keychain", keychain]
    with tempfile.NamedTemporaryFile(suffix=".plist") as handle:
        if entitlements:
            handle.write(plistlib.dumps(entitlements))
            handle.flush()
            args += ["--entitlements", handle.name]
        run(*args, path)


def sign(app, capture_path, identity, keychain, secure_timestamp=False):
    import shutil

    for relative in REMOVED:
        target = os.path.join(app, relative)
        if os.path.lexists(target):
            shutil.rmtree(target) if os.path.isdir(target) else os.remove(target)
    run("xattr", "-cr", app)
    captured = load_capture(capture_path)
    plan = expected(app, captured)
    browser_id = browser_info(app)["CFBundleIdentifier"]
    bundles = nested_bundles(app)
    main_executables = {bundle_executable(app, bundle) for bundle in bundles}

    # 1. Loose code, deepest first.
    loose = [path for path in plan if path not in main_executables and path != bundle_executable(app, ".")]
    for relative in sorted(loose, key=lambda path: (-path.count(os.sep), path)):
        codesign(os.path.join(app, relative), identity, keychain, plan[relative], secure_timestamp,
                 identifier=browser_id if relative in ENGINE_PATHS else None)
    # 2. Nested bundles, deepest first, with their main executable's entitlements.
    for bundle in bundles:
        executable = bundle_executable(app, bundle)
        codesign(os.path.join(app, bundle), identity, keychain, plan.get(executable, {}), secure_timestamp)
    # 3. The app itself (its main executable is the Lima launcher).
    codesign(app, identity, keychain, plan.get(bundle_executable(app, "."), {}), secure_timestamp,
             identifier=browser_id)
    print(f"signed {len(plan)} binaries in {len(bundles)} nested bundles with {identity if identity != '-' else 'an ad-hoc signature'}")


def leaf_sha256(path):
    with tempfile.TemporaryDirectory() as directory:
        prefix = os.path.join(directory, "cert")
        run("codesign", "-d", f"--extract-certificates={prefix}", path)
        leaf = prefix + "0"
        if not os.path.exists(leaf):
            return None
        with open(leaf, "rb") as handle:
            return hashlib.sha256(handle.read()).hexdigest()


def verify_media_usage(app, info):
    for key in MEDIA_USAGE_KEYS:
        purpose = info.get(key)
        if not isinstance(purpose, str) or not purpose.strip() or "dictation" in purpose.casefold():
            yield f"{key} must explain website access to this device"
    resources = os.path.join(app, "Contents", "Resources")
    for locale in sorted(os.listdir(resources)):
        path = os.path.join(resources, locale, "InfoPlist.strings")
        if not locale.endswith(".lproj") or not os.path.isfile(path):
            continue
        with open(path, "rb") as handle:
            localized = plistlib.load(handle)
        for key in MEDIA_USAGE_KEYS:
            if key in localized:
                yield f"{locale}/InfoPlist.strings: {key} overrides the browser usage description"


def verify_browser_executable(path, relative, browser_id):
    for architecture in run("lipo", "-archs", path).stdout.split():
        details = run("codesign", "-dvvv", "--arch", architecture, path, check=False).stderr
        identifier = re.search(r"^Identifier=(.+)$", details, re.MULTILINE)
        if not identifier or identifier.group(1) != browser_id:
            yield f"{relative} ({architecture}): signature identifier must match {browser_id}"
        actual = entitlements_of(path, architecture)
        for key in MEDIA_ENTITLEMENTS:
            if actual.get(key) is not True:
                yield f"{relative} ({architecture}): missing enabled {key} entitlement"


def verify_share_extension(app, browser_id):
    """The Share extension is present, signed on its own, and says what it is."""
    appex = os.path.join(app, SHARE_EXTENSION)
    info_path = os.path.join(appex, "Contents", "Info.plist")
    if not os.path.isfile(info_path):
        yield f"{SHARE_EXTENSION} is missing (browser/scripts/share_extension.sh)"
        return
    with open(info_path, "rb") as handle:
        info = plistlib.load(handle)
    wanted = {"CFBundleIdentifier": browser_id + ".share", "CFBundlePackageType": "XPC!", "CFBundleExecutable": "LimaShare"}
    for key, value in wanted.items():
        if info.get(key) != value:
            yield f"{SHARE_EXTENSION}: {key} is {info.get(key)!r}, expected {value!r}"
    extension = info.get("NSExtension", {})
    if extension.get("NSExtensionPointIdentifier") != "com.apple.share-services":
        yield f"{SHARE_EXTENSION}: NSExtensionPointIdentifier must be com.apple.share-services"
    if extension.get("NSExtensionPrincipalClass") != "ShareViewController":
        yield f"{SHARE_EXTENSION}: NSExtensionPrincipalClass must be ShareViewController"
    rule = extension.get("NSExtensionAttributes", {}).get("NSExtensionActivationRule", {})
    if not isinstance(rule, dict) or not rule.get("NSExtensionActivationSupportsWebURLWithMaxCount"):
        yield f"{SHARE_EXTENSION}: the activation rule must accept web pages"
    result = run("codesign", "--verify", "--strict", appex, check=False)
    if result.returncode != 0:
        yield f"{SHARE_EXTENSION}: signature doesn't verify ({result.stderr.strip()})"
    details = run("codesign", "-dvvv", appex, check=False).stderr
    identifier = re.search(r"^Identifier=(.+)$", details, re.MULTILINE)
    if not identifier or identifier.group(1) != browser_id + ".share":
        yield f"{SHARE_EXTENSION}: signature identifier must be {browser_id}.share"


def verify(app, capture_path, certificate):
    failures = []
    run("codesign", "--verify", "--deep", "--strict", "--verbose=2", app)
    for relative in REMOVED:
        if os.path.lexists(os.path.join(app, relative)):
            failures.append(f"{relative} must not ship")
    plan = expected(app, load_capture(capture_path))
    info = browser_info(app)
    browser_id = info["CFBundleIdentifier"]
    failures.extend(verify_media_usage(app, info))
    failures.extend(verify_share_extension(app, browser_id))
    for relative in ENGINE_PATHS:
        path = os.path.join(app, relative)
        if os.path.lexists(path) and relative not in plan:
            failures.append(f"{relative}: browser executable is not a signed Mach-O")
    for relative, wanted in plan.items():
        path = os.path.join(app, relative)
        details = run("codesign", "-dvvv", path, check=False).stderr
        flags = re.search(r"flags=0x[0-9a-f]+\(([^)]*)\)", details)
        if not flags or "runtime" not in flags.group(1).split(","):
            failures.append(f"{relative}: hardened runtime is off")
        actual = entitlements_of(path)
        if relative in ENGINE_PATHS:
            failures.extend(verify_browser_executable(path, relative, browser_id))
        if actual != wanted:
            failures.append(f"{relative}: entitlements {sorted(actual)} != policy {sorted(wanted)}")
        granted = (profile_grants(app) if relative in ENGINE_PATHS
                   else helper_profile_grants(app) if relative == HELPER_EXECUTABLE else {})
        if any(key in actual for key in FORBIDDEN) or any(key.startswith(RESTRICTED_PREFIXES) and key not in granted for key in actual):
            failures.append(f"{relative}: carries a forbidden entitlement")
        if certificate:
            fingerprint = leaf_sha256(path)
            if fingerprint != certificate.lower():
                failures.append(f"{relative}: signed by {fingerprint}, expected {certificate.lower()}")
    if failures:
        sys.exit("error: Lima.app failed verification:\n  " + "\n  ".join(failures))
    print(f"verified {len(plan)} binaries: hardened runtime, entitlement policy, browser media access, Share extension"
          + (", keys in Lima's keychain group" if helper_profile_grants(app) else ", keys in sealed files (no helper profile)")
          + (", pinned certificate" if certificate else ""))


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    c = commands.add_parser("capture")
    c.add_argument("zen_app")
    c.add_argument("output")
    s = commands.add_parser("sign")
    s.add_argument("app")
    s.add_argument("capture")
    s.add_argument("--identity", default="-")
    s.add_argument("--keychain")
    s.add_argument("--secure-timestamp", action="store_true")
    # repack.sh passes the release policy's signing mode; Developer ID needs the secure timestamp.
    s.add_argument("--mode-developer-id", dest="secure_timestamp", action="store_true")
    s.add_argument("--mode-self-signed", action="store_true")
    v = commands.add_parser("verify")
    v.add_argument("app")
    v.add_argument("capture")
    v.add_argument("--certificate-sha256")
    args = parser.parse_args()
    if args.command == "capture":
        capture(args.zen_app, args.output)
    elif args.command == "sign":
        sign(args.app, args.capture, args.identity, args.keychain, args.secure_timestamp)
    else:
        verify(args.app, args.capture, args.certificate_sha256)


if __name__ == "__main__":
    main()
