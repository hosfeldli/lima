#!/bin/bash
# Writes Metadata.appintents for Lima's Apple Shortcuts actions.
#
#   app_intents.sh <LimaShortcuts sources> <binary> <Resources directory>
#
# Xcode extracts App Intents metadata when it builds an app; SwiftPM
# doesn't. The LimaShortcuts module imports nothing of Lima's, so its
# sources compile on their own: swiftc gathers the constant values of the
# App Intents types and appintentsmetadataprocessor turns them into the
# metadata Shortcuts reads from the bundle. The module name must match the
# one linked into lima-host so the mangled type names agree.
set -euo pipefail

SOURCES="$1"
BINARY="$2"
RESOURCES="$3"
PROCESSOR="$(xcrun --find appintentsmetadataprocessor 2>/dev/null)" || { echo "app_intents: Xcode's appintentsmetadataprocessor is missing" >&2; exit 1; }
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

ARCH="$(uname -m)"
TRIPLE="$ARCH-apple-macos14.0"
SDK="$(xcrun --show-sdk-path)"
find "$SOURCES" -name '*.swift' | sort > "$WORK/sources.txt"
cat > "$WORK/protocols.json" <<'JSON'
["AppIntent", "EntityQuery", "AppEntity", "TransientEntity", "AppEnum", "AppShortcutProviding", "AppShortcutsProvider",
 "AnyResolverProviding", "AppIntentsPackage", "DynamicOptionsProvider", "_IntentValueRepresentable", "_AssistantIntentsProvider",
 "IntentValueQuery", "Resolver", "AppExtension"]
JSON
# shellcheck disable=SC2046
xcrun swiftc -parse-as-library -wmo -c -module-name LimaShortcuts -target "$TRIPLE" -sdk "$SDK" -swift-version 6 \
  $(cat "$WORK/sources.txt") -o "$WORK/LimaShortcuts.o" \
  -emit-const-values-path "$WORK/LimaShortcuts.swiftconstvalues" \
  -Xfrontend -const-gather-protocols-file -Xfrontend "$WORK/protocols.json"
echo "$WORK/LimaShortcuts.swiftconstvalues" > "$WORK/consts.txt"
XCODE_BUILD="$(xcodebuild -version 2>/dev/null | awk '/Build version/ {print $3}')"
"$PROCESSOR" --output "$WORK/out" \
  --toolchain-dir "$(dirname "$(dirname "$(dirname "$(xcrun --find swiftc)")")")" \
  --module-name LimaShortcuts --sdk-root "$SDK" --xcode-version "${XCODE_BUILD:-17A1}" \
  --platform-family macOS --deployment-target 14.0 --target-triple "$TRIPLE" \
  --source-file-list "$WORK/sources.txt" --swift-const-vals-list "$WORK/consts.txt" \
  --binary-file "$BINARY" --force >/dev/null 2>"$WORK/processor.log" || { cat "$WORK/processor.log" >&2; exit 1; }
[[ -f "$WORK/out/Metadata.appintents/extract.actionsdata" ]] || { cat "$WORK/processor.log" >&2; exit 1; }
rm -rf "$RESOURCES/Metadata.appintents"
cp -R "$WORK/out/Metadata.appintents" "$RESOURCES/"
ACTIONS="$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["actions"]))' "$RESOURCES/Metadata.appintents/extract.actionsdata")"
echo "    Shortcuts: $ACTIONS actions"
