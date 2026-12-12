#!/bin/bash
# Google Cloud resources for Lima's engine builds (docs/architecture/source-pipeline.md).
# Run by hand; nothing runs it automatically. Safe to run again: each step
# skips or re-applies what already exists, and nothing here deletes anything but the launcher's superseded
# zone-only IAM binding. Any failed gcloud call stops it with a non-zero exit.
#
#   browser/scripts/cloud/engine_infra.sh
#   ENGINE_CI_REPO_ID=1493306495 browser/scripts/cloud/engine_infra.sh   # and the hosfeldli/lima-engine-ci provider
#
# What it sets up in lima-build-prod (never the default project):
#   - gs://lima-engine-cache-940267100054 in us-east1: private, uniform
#     access, no soft delete, engines deleted after 120 days, noncurrent
#     copies and stale uploads removed after a day;
#   - lima-engine-writer: objectCreator on that bucket only (it can add an
#     engine, never read, replace or delete one);
#   - lima-engine-reader: objectViewer on that bucket only, for release.yml in
#     hosfeldli/lima through its own provider (main only);
#   - lima-engine-launcher: create, get, delete and set metadata on VMs, only
#     in us-east1-b and -c, only for lima-engine-* instances and disks, and only on the lima-engine subnet (custom role with
#     an IAM condition); no actAs, since the VMs run with no service account;
#   - VPC lima-engine with one subnet and no firewall rules: no inbound traffic
#     at all, outbound allowed (Mozilla toolchains, GitHub);
#   - a $40/month budget alerting billing admins at 50, 90 and 100%;
#   - a request to raise CPUS_ALL_REGIONS to 64 (free; Google may decline).
# It never touches Secret Manager, the existing provider "lima", the
# lima-release, lima-publish or lima-ci accounts, or other buckets, and it
# creates no service-account keys.
set -Eeuo pipefail
# Any failed command stops the run with a non-zero exit, including inside
# functions and command substitutions.
shopt -s inherit_errexit 2>/dev/null || true  # bash 4.4+; macOS /bin/bash 3.2 relies on the trap
# shellcheck disable=SC2154  # status is set inside the trap
trap 'status=$?; echo "error: line $LINENO: \"$BASH_COMMAND\" failed ($status)" >&2; exit "$status"' ERR

PROJECT=lima-build-prod
PROJECT_NUMBER=940267100054
REGION=us-east1
ZONES=(us-east1-b us-east1-c)
BUCKET="lima-engine-cache-$PROJECT_NUMBER"
NETWORK=lima-engine
SUBNET=lima-engine
SUBNET_RANGE=10.80.0.0/24
POOL=github
POOL_NAME="projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL"
LIMA_REPO_ID=1458344703
OWNER_ID=43440666
BILLING_ACCOUNT=015D00-DE36B4-4DBF05
BUDGET_NAME="Lima engine builds (lima-build-prod)"
ROLE=limaEngineLauncher
# --billing-project: account-level APIs (budgets, quota requests) are charged
# to this project, never the default one.
g() { gcloud --project="$PROJECT" --billing-project="$PROJECT" --quiet "$@" </dev/null; }
sa() { printf '%s@%s.iam.gserviceaccount.com' "$1" "$PROJECT"; }
step() { printf '\033[1m==> %s\033[0m\n' "$*"; }
# New service accounts take a minute to become bindable.
retry() {
  local n
  for n in 1 2 3 4 5 6 7 8 9 10; do "$@" && return 0; sleep $((n * 3)); done
  "$@" || { echo "error: $* failed after retries" >&2; exit 1; }
}
# exists <gcloud describe args...>: 0 if it exists, 1 if Google says it
# doesn't, and stops the run on any other error (permissions, network).
exists() {
  local err
  err="$(g "$@" 2>&1 >/dev/null)" && return 0
  grep -Eqi 'not.?found|does not exist|404' <<<"$err" && return 1
  echo "error: $*: $err" >&2; exit 1
}

[[ "$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')" == "$PROJECT_NUMBER" ]] \
  || { echo "error: $PROJECT isn't project $PROJECT_NUMBER" >&2; exit 1; }

step "APIs"
g services enable compute.googleapis.com storage.googleapis.com iam.googleapis.com iamcredentials.googleapis.com \
  sts.googleapis.com billingbudgets.googleapis.com cloudquotas.googleapis.com

step "Bucket gs://$BUCKET"
if ! exists storage buckets describe "gs://$BUCKET"; then
  g storage buckets create "gs://$BUCKET" --location="$REGION" --default-storage-class=STANDARD \
    --uniform-bucket-level-access --public-access-prevention
fi
LIFECYCLE="$(mktemp)"
trap 'rm -f "$LIFECYCLE"' EXIT
# The "keep the last five engines" rule is a cleanup step in engine.yml; this
# is the backstop that keeps an idle bucket from growing.
cat > "$LIFECYCLE" <<'JSON'
{"rule": [
  {"action": {"type": "Delete"}, "condition": {"age": 120}},
  {"action": {"type": "Delete"}, "condition": {"isLive": false, "daysSinceNoncurrentTime": 1}},
  {"action": {"type": "AbortIncompleteMultipartUpload"}, "condition": {"age": 1}}
]}
JSON
g storage buckets update "gs://$BUCKET" --lifecycle-file="$LIFECYCLE" --clear-soft-delete --no-versioning \
  --uniform-bucket-level-access --public-access-prevention

step "Service accounts"
for account in lima-engine-writer lima-engine-reader lima-engine-launcher; do
  if ! exists iam service-accounts describe "$(sa "$account")"; then
    g iam service-accounts create "$account" --display-name="Lima engine: ${account#lima-engine-}"
  fi
done
retry g storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$(sa lima-engine-writer)" --role=roles/storage.objectCreator >/dev/null
retry g storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$(sa lima-engine-reader)" --role=roles/storage.objectViewer >/dev/null

step "Launcher role (VMs in ${ZONES[*]} on $SUBNET only)"
PERMISSIONS=compute.instances.create,compute.instances.delete,compute.instances.get,compute.instances.setMetadata,compute.instances.setLabels,compute.disks.create,compute.subnetworks.use,compute.subnetworks.useExternalIp,compute.zoneOperations.get
if exists iam roles describe "$ROLE"; then
  g iam roles update "$ROLE" --permissions="$PERMISSIONS" >/dev/null
else
  g iam roles create "$ROLE" --title="Lima engine launcher" \
    --description="Create and delete single-use engine build VMs" --permissions="$PERMISSIONS" --stage=GA
fi
zone_list="$(printf "'%s', " "${ZONES[@]}")"
CONDITION="$(mktemp)"
OLD_CONDITION="$(mktemp)"
trap 'rm -f "$LIFECYCLE" "$CONDITION" "$OLD_CONDITION"' EXIT
# IAM conditions don't support matches(), only startsWith/endsWith/extract and
# at most 12 logical operators. Compute names its resources with the project
# ID, never the number (checked on 2026-12-12 by creating VMs as the launcher):
# projects/<id>/zones/<zone>/instances/<name>, boot disks .../disks/<name>
# (named after the instance) and operations .../operations/<id>. Instances
# and disks must be named lima-engine-*, so the launcher can't touch any other
# VM or disk, in these zones or anywhere. Instance names can't contain "/".
terms=()
for zone in "${ZONES[@]}"; do
  for kind in instances/lima-engine- disks/lima-engine- operations/; do
    terms+=("resource.name.startsWith('projects/$PROJECT/zones/$zone/$kind')")
  done
done
terms+=("resource.name == 'projects/$PROJECT/regions/$REGION/subnetworks/$SUBNET'")
(( ${#terms[@]} - 1 <= 12 )) || { echo "error: the launcher condition has too many operators" >&2; exit 1; }
expression="$(printf '%s || ' "${terms[@]}")"
cat > "$CONDITION" <<JSON
{"title": "lima-engine-only", "description": "Only lima-engine-* VMs and disks in the engine zones, and the engine subnet",
 "expression": "${expression% || }"}
JSON
# The earlier, zone-only binding stays valid on its own, so remove it if it's
# there (a changed condition adds a binding rather than replacing one).
cat > "$OLD_CONDITION" <<JSON
{"title": "lima-engine-zones", "description": "Only the engine zones and subnet",
 "expression": "resource.name.extract('/zones/{zone}/') in [${zone_list%, }] || resource.name == 'projects/$PROJECT/regions/$REGION/subnetworks/$SUBNET'"}
JSON
launcher="serviceAccount:$(sa lima-engine-launcher)"
bound="$(g projects get-iam-policy "$PROJECT" --format=json | python3 -c '
import json, sys
member, role = sys.argv[1:]
for b in json.load(sys.stdin).get("bindings", []):
    if b["role"] == role and member in b["members"]:
        print((b.get("condition") or {}).get("title", ""))' "$launcher" "projects/$PROJECT/roles/$ROLE")"
for title in $bound; do
  case "$title" in
    lima-engine-only) ;;
    lima-engine-zones) g projects remove-iam-policy-binding "$PROJECT" --member="$launcher" \
      --role="projects/$PROJECT/roles/$ROLE" --condition-from-file="$OLD_CONDITION" >/dev/null ;;
    *) echo "error: unexpected launcher binding \"$title\"; remove it by hand" >&2; exit 1 ;;
  esac
done
# add-iam-policy-binding is a no-op when the same binding already exists.
retry g projects add-iam-policy-binding "$PROJECT" --member="$launcher" \
  --role="projects/$PROJECT/roles/$ROLE" --condition-from-file="$CONDITION" >/dev/null

step "Network $NETWORK (no ingress rules: everything inbound is denied)"
if ! exists compute networks describe "$NETWORK"; then
  g compute networks create "$NETWORK" --subnet-mode=custom --bgp-routing-mode=regional
fi
if ! exists compute networks subnets describe "$SUBNET" --region="$REGION"; then
  g compute networks subnets create "$SUBNET" --network="$NETWORK" --region="$REGION" --range="$SUBNET_RANGE"
fi
rules="$(g compute firewall-rules list --filter="network~/$NETWORK\$ AND direction=INGRESS" --format='value(name)')"
[[ -z "$rules" ]] || echo "warning: $NETWORK has ingress rules ($rules); engine VMs must have none" >&2

# provider <id> <display> <condition> <mapping>
provider() {
  if exists iam workload-identity-pools providers describe "$1" --location=global --workload-identity-pool="$POOL"; then
    g iam workload-identity-pools providers update-oidc "$1" --location=global --workload-identity-pool="$POOL" \
      --display-name="$2" --attribute-condition="$3" --attribute-mapping="$4" >/dev/null
  else
    g iam workload-identity-pools providers create-oidc "$1" --location=global --workload-identity-pool="$POOL" \
      --display-name="$2" --issuer-uri=https://token.actions.githubusercontent.com \
      --attribute-condition="$3" --attribute-mapping="$4"
  fi
}
# Each provider sets attribute.lima_engine itself, so an account bound to that
# value can be reached only through that provider (the pool's other providers
# never set it).
step "Workload identity: hosfeldli/lima main → lima-engine-reader"
provider lima-engine-reader "hosfeldli/lima engine reader" \
  "assertion.repository_id == '$LIMA_REPO_ID' && assertion.repository_owner_id == '$OWNER_ID' && assertion.ref == 'refs/heads/main'" \
  "google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.lima_engine='reader'"
retry g iam service-accounts add-iam-policy-binding "$(sa lima-engine-reader)" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL_NAME/attribute.lima_engine/reader" >/dev/null

if [[ -n "${ENGINE_CI_REPO_ID:-}" ]]; then
  [[ "$ENGINE_CI_REPO_ID" =~ ^[0-9]+$ ]] || { echo "error: ENGINE_CI_REPO_ID must be numeric" >&2; exit 1; }
  step "Workload identity: hosfeldli/lima-engine-ci main, environment engine-build → launcher and writer"
  provider lima-engine-ci "hosfeldli/lima-engine-ci builds" \
    "assertion.repository_id == '$ENGINE_CI_REPO_ID' && assertion.repository_owner_id == '$OWNER_ID' && assertion.ref == 'refs/heads/main' && assertion.environment == 'engine-build'" \
    "google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.lima_engine='ci'"
  for account in lima-engine-launcher lima-engine-writer; do
    retry g iam service-accounts add-iam-policy-binding "$(sa "$account")" --role=roles/iam.workloadIdentityUser \
      --member="principalSet://iam.googleapis.com/$POOL_NAME/attribute.lima_engine/ci" >/dev/null
  done
else
  echo "    (lima-engine-ci provider skipped: set ENGINE_CI_REPO_ID once the repository exists)"
fi

step "Budget: \$40/month, alerts at 50/90/100%"
budgets="$(g billing budgets list --billing-account="$BILLING_ACCOUNT" --format='value(displayName)')"
if grep -Fxq "$BUDGET_NAME" <<<"$budgets"; then
  echo "    exists"
else
  g billing budgets create --billing-account="$BILLING_ACCOUNT" --display-name="$BUDGET_NAME" \
    --budget-amount=40USD --filter-projects="projects/$PROJECT" \
    --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0
fi

step "Quota request: CPUS_ALL_REGIONS 64 (one engine VM at a time until granted)"
if exists beta quotas preferences describe lima-engine-cpus-all-regions; then
  echo "    already requested"
else
  g beta quotas preferences create --preference-id=lima-engine-cpus-all-regions \
    --service=compute.googleapis.com --quota-id=CPUS-ALL-REGIONS-per-project --preferred-value=64 \
    --justification="Single-use 32-vCPU build VMs for Lima's browser engine; room for a second build to queue" \
    --email="$(gcloud config get-value account 2>/dev/null)"
fi

step "Quota request: C4 vCPUs in $REGION 64 (the default, 24, can't hold a c4-highcpu-32)"
if exists beta quotas preferences describe lima-engine-c4-us-east1; then
  echo "    already requested"
else
  g beta quotas preferences create --preference-id=lima-engine-c4-us-east1 \
    --service=compute.googleapis.com --quota-id=CPUS-PER-VM-FAMILY-per-project-region \
    --dimensions=region=$REGION,vm_family=C4 --preferred-value=64 \
    --justification="Single-use 32-vCPU C4 build VMs for Lima's browser engine" \
    --email="$(gcloud config get-value account 2>/dev/null)"
fi

step "Done"
echo "    bucket   gs://$BUCKET"
echo "    accounts $(sa lima-engine-writer), $(sa lima-engine-reader), $(sa lima-engine-launcher)"
echo "    network  $NETWORK / $SUBNET ($REGION), zones ${ZONES[*]}"
