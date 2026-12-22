#!/bin/bash
# Downloads the real recipe pages listed in
# browser/tests/fixtures/recipes/real-sites.json into browser/.cache/recipe-corpus
# (gitignored: third-party pages are never committed), for
# browser/tests/recipe-real-sites.test.mjs.
#
# Polite: one request at a time, two seconds apart, a generic browser
# User-Agent, no cookies and nothing about who is asking. Pages already in the
# cache are kept; --force fetches them again.
#
#   browser/scripts/recipe_corpus_fetch.sh [--force]
set -euo pipefail
cd "$(dirname "$0")/../.."
MANIFEST=browser/tests/fixtures/recipes/real-sites.json
CACHE=browser/.cache/recipe-corpus
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15"
FORCE=${1:-}
mkdir -p "$CACHE"
git check-ignore -q "$CACHE/x.html" || { echo "$CACHE is not gitignored; refusing to fetch" >&2; exit 1; }

fetched=0 failed=0
while IFS=$'\t' read -r id url; do
  out="$CACHE/$id.html"
  if [ -s "$out" ] && [ "$FORCE" != "--force" ]; then continue; fi
  code=$(curl -sS -L --compressed --max-time 40 -A "$UA" \
    -H "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" -H "Accept-Language: en-US,en;q=0.9" \
    -o "$out.part" -w "%{http_code}" "$url" || echo 000)
  if [ "$code" = 200 ] && [ -s "$out.part" ]; then mv "$out.part" "$out"; fetched=$((fetched + 1))
  else rm -f "$out.part"; failed=$((failed + 1)); echo "$code $url" >&2; fi
  sleep 2
done < <(node -e 'for (const r of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).recipes) console.log(`${r.id}\t${r.url}`)' "$MANIFEST")
cached=0
for page in "$CACHE"/*.html; do [ -e "$page" ] && cached=$((cached + 1)); done
echo "recipe corpus: $fetched fetched, $failed failed, $cached cached in $CACHE"
