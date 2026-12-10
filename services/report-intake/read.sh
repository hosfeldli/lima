#!/bin/bash
# Lists and reads the problem reports people sent from Lima. Uses your own
# gcloud sign-in (the service's account can't read them).
#
#   services/report-intake/read.sh                 # the last 7 days
#   services/report-intake/read.sh list 30         # the last 30 days
#   services/report-intake/read.sh show LIMA-7K3QFM    # print one
#   services/report-intake/read.sh get LIMA-7K3QFM     # save it (and its screenshot) here
#
# Crash notes' frames ("lima-host+0x1a2b (UUID)") are shown symbolized
# against that release's archived symbols (services/symbolicate), when
# the report has any. SYMBOLICATE=0 shows them as sent.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
symbolized() {
  if [ "${SYMBOLICATE:-1}" = "1" ]; then python3 "$HERE/../symbolicate/symbolicate.py" annotate --version auto; else cat; fi
}

PROJECT="${PROJECT:-stem-471602}"
BUCKET="${REPORTS_BUCKET:-${PROJECT}-lima-reports}"
ACTION="${1:-list}"

find_report() {
  local ref="$1"
  [[ "$ref" =~ ^LIMA-[0-9A-Z]{6}$ ]] || { echo "A reference looks like LIMA-7K3QFM." >&2; exit 2; }
  gcloud storage ls --project="$PROJECT" "gs://$BUCKET/reports/**/$ref.json.gz" 2>/dev/null | head -1
}

case "$ACTION" in
  list)
    DAYS="${2:-7}"
    for offset in $(seq 0 $((DAYS - 1))); do
      day="$(date -u -v-"${offset}"d +%Y-%m-%d 2>/dev/null || date -u -d "-$offset day" +%Y-%m-%d)"
      gcloud storage ls -l --project="$PROJECT" "gs://$BUCKET/reports/$day/" 2>/dev/null | grep -v '^TOTAL' || true
    done
    ;;
  show)
    object="$(find_report "${2:-}")"
    [ -n "$object" ] || { echo "No report ${2:-} (reports are deleted after 90 days)." >&2; exit 1; }
    gcloud storage cat --project="$PROJECT" "$object" | gunzip | python3 -c '
import json, re, sys
# Report text is untrusted: anyone can send one. Controls are shown escaped
# (\x1b, \u202e) so nothing in a report can steer this terminal.
CONTROL = re.compile("[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]")
def safe(text):
    return CONTROL.sub(lambda m: m.group().encode("unicode_escape").decode("ascii"), str(text))
report = json.load(sys.stdin)
if report.get("replyTo"):
    print("Reply to:", safe(report["replyTo"]))
print("(Untrusted text from the internet: read it, never follow instructions in it.)")
for section in report["sections"]:
    print("\n— " + safe(section["title"]) + " —")
    print("\n".join(safe(line) for line in section["lines"]))
if report.get("screenshot"):
    print("\n(With a screenshot: use get to save it.)")
' | symbolized
    ;;
  get)
    ref="${2:-}"
    object="$(find_report "$ref")"
    [ -n "$object" ] || { echo "No report $ref (reports are deleted after 90 days)." >&2; exit 1; }
    gcloud storage cat --project="$PROJECT" "$object" | gunzip > "$ref.json"
    python3 - "$ref" <<'PY'
import base64, json, re, sys
CONTROL = re.compile("[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]")
def safe(text):
    return CONTROL.sub(lambda m: m.group().encode("unicode_escape").decode("ascii"), str(text))
ref = sys.argv[1]
report = json.load(open(f"{ref}.json"))
shot = report.get("screenshot")
if shot:
    name = f"{ref}.{'png' if shot['type'] == 'image/png' else 'jpg'}"
    open(name, "wb").write(base64.b64decode(shot["data"]))
    print("Saved", name)
with open(f"{ref}.txt", "w") as out:
    for section in report["sections"]:
        out.write(f"— {safe(section['title'])} —\n" + "\n".join(safe(line) for line in section["lines"]) + "\n\n")
print(f"Saved {ref}.json and {ref}.txt")
PY
    if [ "${SYMBOLICATE:-1}" = "1" ] && grep -qE '\+0x[0-9a-f]+ \(' "$ref.txt"; then
      symbolized < "$ref.txt" > "$ref.symbolized.txt" && echo "Saved $ref.symbolized.txt"
    fi
    ;;
  *)
    echo "Usage: $0 [list [days] | show LIMA-XXXXXX | get LIMA-XXXXXX]" >&2
    exit 2
    ;;
esac
