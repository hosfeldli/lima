#!/bin/bash
# Renders phone/branding/lima-phone-icon.svg to the app's 1024 px icon, opaque
# (App Store Connect refuses an icon with an alpha channel).
set -euo pipefail
cd "$(dirname "$0")/.."
out=LimaPhone/Assets.xcassets/AppIcon.appiconset
tmp=$(mktemp -d)
sips -s format png branding/lima-phone-icon.svg --out "$tmp/icon.png" >/dev/null
# Through JPEG and back drops the alpha channel.
sips -s format jpeg -s formatOptions 100 "$tmp/icon.png" --out "$tmp/icon.jpg" >/dev/null
sips -s format png "$tmp/icon.jpg" --out "$out/icon-1024.png" >/dev/null
rm -rf "$tmp"
cat > "$out/Contents.json" <<'JSON'
{"images":[{"filename":"icon-1024.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}
JSON
sips -g pixelWidth -g pixelHeight -g hasAlpha "$out/icon-1024.png"
