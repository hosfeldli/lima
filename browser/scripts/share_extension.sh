#!/bin/bash
# Builds Lima's Share extension ("Save to Lima") as an app extension bundle.
#
#   share_extension.sh <native directory> <Lima.app> <bundle identifier> <version> <build number>
#
# Writes <Lima.app>/Contents/PlugIns/LimaShare.appex. Xcode would build it as
# an extension target; swiftc does the same here: the extension's sources
# (native/Extensions/LimaShare) and LimaShareDrop, which imports nothing of
# Lima's, compiled into one executable whose entry point is NSExtensionMain.
# lima_codesign.py signs it (sandboxed, with exactly one folder it may
# write) before it signs Lima.app.
set -euo pipefail

NATIVE="$1"
APP="$2"
BUNDLE_ID="$3"
VERSION="$4"
BUILD_NUMBER="$5"
APPEX="$APP/Contents/PlugIns/LimaShare.appex"
SDK="$(xcrun --show-sdk-path)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

rm -rf "$APPEX"
mkdir -p "$APPEX/Contents/MacOS"
SOURCES=("$NATIVE"/Extensions/LimaShare/*.swift "$NATIVE"/Sources/LimaShareDrop/*.swift)
for arch in arm64 x86_64; do
  xcrun swiftc -O -parse-as-library -application-extension -module-name LimaShare \
    -target "$arch-apple-macos14.0" -sdk "$SDK" -swift-version 6 \
    "${SOURCES[@]}" -o "$WORK/LimaShare-$arch" \
    -Xlinker -e -Xlinker _NSExtensionMain -framework AppKit -framework CryptoKit
done
lipo -create "$WORK/LimaShare-arm64" "$WORK/LimaShare-x86_64" -output "$APPEX/Contents/MacOS/LimaShare"
chmod 0755 "$APPEX/Contents/MacOS/LimaShare"

PLIST="$APPEX/Contents/Info.plist"
plutil -create xml1 "$PLIST"
plutil -insert CFBundleExecutable -string LimaShare "$PLIST"
plutil -insert CFBundleIdentifier -string "$BUNDLE_ID.share" "$PLIST"
plutil -insert CFBundleName -string "Lima" "$PLIST"
plutil -insert CFBundleDisplayName -string "Lima" "$PLIST"
plutil -insert CFBundlePackageType -string XPC! "$PLIST"
plutil -insert CFBundleInfoDictionaryVersion -string 6.0 "$PLIST"
plutil -insert CFBundleShortVersionString -string "$VERSION" "$PLIST"
plutil -insert CFBundleVersion -string "$BUILD_NUMBER" "$PLIST"
plutil -insert LSMinimumSystemVersion -string 14.0 "$PLIST"
plutil -insert NSHumanReadableDescription -string "Save pages, text, images and files to Lima's Notebook." "$PLIST"
plutil -insert NSExtension -dictionary "$PLIST"
plutil -insert NSExtension.NSExtensionPointIdentifier -string com.apple.share-services "$PLIST"
plutil -insert NSExtension.NSExtensionPrincipalClass -string ShareViewController "$PLIST"
plutil -insert NSExtension.NSExtensionAttributes -dictionary "$PLIST"
# Web pages, text, images and files (Finder); the extension keeps images,
# PDFs and text files and says so for anything else.
plutil -insert NSExtension.NSExtensionAttributes.NSExtensionActivationRule -dictionary "$PLIST"
plutil -insert NSExtension.NSExtensionAttributes.NSExtensionActivationRule.NSExtensionActivationSupportsWebURLWithMaxCount -integer 1 "$PLIST"
plutil -insert NSExtension.NSExtensionAttributes.NSExtensionActivationRule.NSExtensionActivationSupportsText -bool true "$PLIST"
plutil -insert NSExtension.NSExtensionAttributes.NSExtensionActivationRule.NSExtensionActivationSupportsImageWithMaxCount -integer 10 "$PLIST"
plutil -insert NSExtension.NSExtensionAttributes.NSExtensionActivationRule.NSExtensionActivationSupportsFileWithMaxCount -integer 10 "$PLIST"
plutil -lint "$PLIST" >/dev/null
echo "    Share extension: $(basename "$APPEX") ($BUNDLE_ID.share)"
