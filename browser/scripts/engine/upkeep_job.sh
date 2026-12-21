#!/usr/bin/env bash
# One upkeep resolution: fetch, move lima-gecko onto a Firefox tag, settle
# conflicts, run the gates that need no build, and bundle the result. It holds
# no token and pushes nothing (the fork and Firefox are public); upkeep.yml's
# publish job pushes the bundle. Also the local dry run:
#
#   SOURCE=lima/release BRANCH=lima/release BASE=FIREFOX_162_0_RELEASE \
#   TAG=FIREFOX_162_0_1_RELEASE MERGIRAF=/path/to/mergiraf \
#     browser/scripts/engine/upkeep_job.sh resolve <empty work folder>
#
# `upkeep_job.sh fetch <work folder>` only fetches (publish uses it to have
# the bundle's prerequisites).
#
# SOURCE is the branch rebased, BRANCH where the result belongs (they differ
# only for a beta before lima/next exists). AGENT_CMD turns on rung 4 (see
# upkeep_resolve.py); its result is always tier C and its fixes are never saved
# to lima/rerere. Writes to <work>/out: resolve.json, conflicts (files left for
# the owner, empty when none), report.json, tier.json, range-diff.txt and
# upkeep.bundle (auto/<tag>, plus lima/rerere when the rungs recorded fixes).
set -euo pipefail
: "${SOURCE:?}" "${BRANCH:?}" "${BASE:?}" "${TAG:?}"
FORK_URL="${FORK_URL:-https://github.com/hosfeldli/lima-gecko}"
UPSTREAM="${UPSTREAM:-https://github.com/mozilla-firefox/firefox}"
LIMA="${LIMA:-$(cd "$(dirname "$0")/../../.." && pwd)}"
ENGINE="$LIMA/browser/scripts/engine"
for tag in "$BASE" "$TAG"; do
  [[ "$tag" =~ ^FIREFOX_[0-9A-Za-z_]+$ ]] || { echo "not a Firefox tag: $tag" >&2; exit 1; }
done
command="${1:-}"
[[ "$command" == resolve || "$command" == fetch ]] || { echo "usage: upkeep_job.sh resolve|fetch <work folder>" >&2; exit 64; }
work="$(cd "${2:?usage: upkeep_job.sh resolve|fetch <work folder>}" && pwd)"
out="$work/out" gecko="$work/gecko"
mkdir -p "$out"
: > "$out/conflicts"

git init -q "$gecko"
cd "$gecko"
git remote add origin "$FORK_URL"
git remote add upstream "$UPSTREAM"
git config gc.auto 0
git config maintenance.auto false
git config user.name "lima-upkeep[bot]"
git config user.email "lima-upkeep@users.noreply.github.com"
# Blobless and shallow from the old tag: the full Firefox history isn't needed.
git fetch -q --no-tags --filter=blob:none --depth=1 upstream "refs/tags/$BASE:refs/tags/$BASE"
since="$(git log -1 --format=%cI "$BASE")"
git fetch -q --no-tags --filter=blob:none --shallow-since="$since" upstream \
  "refs/tags/$BASE:refs/tags/$BASE" "refs/tags/$TAG:refs/tags/$TAG"
git fetch -q --no-tags --filter=blob:none --shallow-since="$since" origin "+refs/heads/$SOURCE:refs/remotes/origin/$SOURCE"
# lima/rerere may not exist yet (upkeep creates it on its first recorded fix),
# and its tip can be older than the old tag, so it is fetched apart and whole.
if git ls-remote --exit-code -q origin refs/heads/lima/rerere; then
  git fetch -q --no-tags --depth=1 origin "+refs/heads/lima/rerere:refs/remotes/origin/lima/rerere"
fi
[[ "$command" == fetch ]] && exit 0

# Only Lima's own folder and the files the wrapper check reads are checked
# out; a conflicted file is written out wherever it is.
dirs="$(python3 -c 'import json,os,sys; print("\n".join(sorted({os.path.dirname(e["source"]) for e in json.load(open(sys.argv[1]))["wrapped"]})))' \
  "$LIMA/browser/source/wrapped-functions.json")"
printf '%s\n' browser/lima $dirs | git sparse-checkout set --cone --stdin
git checkout -q -b "auto/$TAG" "origin/$SOURCE"
git rev-parse HEAD > "$out/before"

python3 "$ENGINE/upkeep_resolve.py" rerere-load . --ref origin/lima/rerere
mode="$(python3 "$ENGINE/upkeep_resolve.py" mode "$BRANCH" "$BASE" "$TAG")"
echo "$mode" > "$out/mode"
resolver=(python3 "$ENGINE/upkeep_resolve.py" run . --tag "$TAG" --base "$BASE" --mode "$mode" --report "$out/resolve.json")
[[ -n "${MERGIRAF:-}" ]] && resolver+=(--mergiraf "$MERGIRAF")
[[ -n "${AGENT_CMD:-}" ]] && resolver+=(--agent-cmd "$AGENT_CMD")
status=0
"${resolver[@]}" || status=$?
if (( status == 2 )); then
  python3 -c 'import json,sys; print("\n".join(json.load(open(sys.argv[1]))["left"]))' "$out/resolve.json" > "$out/conflicts"
  echo "$(wc -l < "$out/conflicts") files still conflict; they go to the owner"
  git rebase --abort 2>/dev/null || git merge --abort 2>/dev/null || true
  exit 0
fi
(( status == 0 )) || exit "$status"

printf '%s\n' "$TAG" > browser/lima/firefox-tag
git add browser/lima/firefox-tag
# No Intent-Test: intent_check.py and tier.py accept this commit only while it
# changes exactly browser/lima/firefox-tag (the draft named a test the fork
# doesn't have, so every result failed the gates).
git commit -qm "Record Firefox tag $TAG"

# Gates that need no build. A failed comparison must never read as "nothing
# rewritten": tier.py turns --failed into tier C.
cmp=()
git range-diff "$BASE..$(cat "$out/before")" "$TAG..HEAD" > "$out/range-diff.txt" || cmp=(--failed)
python3 "$ENGINE/tier.py" range-diff "$out/range-diff.txt" ${cmp[@]+"${cmp[@]}"} > "$out/rewritten.json"
python3 "$ENGINE/tier.py" report "$out/rewritten.json" "$out/report.json" --resolution "$out/resolve.json"
gates=0
python3 "$ENGINE/intent_check.py" . "$TAG" HEAD || gates=1
python3 "$ENGINE/patch_budget.py" . "$TAG" HEAD || gates=1
python3 "$ENGINE/wrapper_check.py" verify . || gates=1
if (( gates )); then
  python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); r["gatesPassed"]=False; json.dump(r, open(sys.argv[1],"w"), indent=2)' "$out/report.json"
fi
agent=()
[[ -n "${AGENT_CMD:-}" ]] && agent=(--agent)
python3 "$ENGINE/tier.py" decide "$out/report.json" ${agent[@]+"${agent[@]}"} | tee "$out/tier.json"

# Recorded fixes go to lima/rerere so the release-day rebase replays a beta's
# fixes, but never an agent's: those wait for the owner like everything else
# it writes, and a recorded fix replays as rung 2 without any review.
refs=("auto/$TAG")
if [[ -z "${AGENT_CMD:-}" ]]; then
  python3 "$ENGINE/upkeep_resolve.py" rerere-save . --ref origin/lima/rerere -m "Record conflict fixes for $TAG"
  if [[ "$(git rev-parse lima/rerere)" != "$(git rev-parse -q --verify origin/lima/rerere || true)" ]]; then
    refs+=(lima/rerere)
  fi
fi
not=("^$TAG" "^origin/$SOURCE")
git rev-parse -q --verify origin/lima/rerere >/dev/null && not+=(^origin/lima/rerere)
git bundle create -q "$out/upkeep.bundle" "${refs[@]}" "${not[@]}"
echo "bundled ${refs[*]}"
