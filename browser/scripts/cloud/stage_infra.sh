#!/bin/bash
# The release pipeline's stage identity (docs/RELEASING.md). Run by hand;
# nothing runs it automatically. Safe to run again: each step skips or
# re-applies what already exists, and nothing here deletes anything.
#
#   browser/scripts/cloud/stage_infra.sh
#
# release.yml's stage job uploads a release's objects (immutable: create,
# never overwrite) and reads the private archive back to compare a rerun's
# bytes. It runs in GitHub environment release-stage as lima-stage, which has
# exactly that and nothing else:
#   - objectCreator and objectViewer on gs://lima-release-archive-<number>;
#   - objectCreator on gs://lima-updates-<number>;
#   - usable only from hosfeldli/lima workflows on main in environment
#     release-stage (the provider "lima" admits that environment beside
#     release and release-publish; its other conditions are unchanged).
# No Secret Manager access, no service-account keys, and lima-release is not
# touched: its stage bindings can go once a release has staged as lima-stage.
set -euo pipefail

PROJECT=lima-build-prod
PROJECT_NUMBER=940267100054
POOL=github
PROVIDER=lima
POOL_NAME="projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL"
LIMA_REPO_ID=1458344703
OWNER_ID=43440666
ENVIRONMENT=release-stage
NAME=lima-stage
SA="$NAME@$PROJECT.iam.gserviceaccount.com"
ARCHIVE="gs://lima-release-archive-$PROJECT_NUMBER"
UPDATES="gs://lima-updates-$PROJECT_NUMBER"
BASE="assertion.repository_id == '$LIMA_REPO_ID' && assertion.repository_owner_id == '$OWNER_ID' && assertion.ref == 'refs/heads/main' && assertion.environment in"
EXPECTED="$BASE ['release', 'release-publish']"
CONDITION="$BASE ['release', 'release-publish', '$ENVIRONMENT']"

step() { printf '\033[1m==> %s\033[0m\n' "$*"; }
g() { gcloud --project="$PROJECT" --quiet "$@"; }

step "Service account $NAME"
if ! g iam service-accounts describe "$SA" >/dev/null 2>&1; then
  g iam service-accounts create "$NAME" --display-name="Lima release stage (bucket uploads only)" >/dev/null
fi

step "Bucket access"
g storage buckets add-iam-policy-binding "$ARCHIVE" --member="serviceAccount:$SA" --role=roles/storage.objectCreator >/dev/null
g storage buckets add-iam-policy-binding "$ARCHIVE" --member="serviceAccount:$SA" --role=roles/storage.objectViewer >/dev/null
g storage buckets add-iam-policy-binding "$UPDATES" --member="serviceAccount:$SA" --role=roles/storage.objectCreator >/dev/null

step "Provider $PROVIDER admits environment $ENVIRONMENT"
current="$(g iam workload-identity-pools providers describe "$PROVIDER" --workload-identity-pool="$POOL" --location=global --format='value(attributeCondition)')"
if [[ "$current" != *"'$ENVIRONMENT'"* ]]; then
  # Only the environment list changes; refuse if the rest isn't what we expect.
  [[ "$current" == "$EXPECTED" ]] || { echo "error: provider $PROVIDER's condition isn't the expected one; not changing it:" >&2; echo "  $current" >&2; exit 1; }
  g iam workload-identity-pools providers update-oidc "$PROVIDER" --workload-identity-pool="$POOL" --location=global \
    --attribute-condition="$CONDITION" >/dev/null
fi

step "Only the $ENVIRONMENT environment can use $NAME"
g iam service-accounts add-iam-policy-binding "$SA" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL_NAME/attribute.lima_job/$LIMA_REPO_ID:$ENVIRONMENT" >/dev/null

echo "Done: $SA for release.yml's stage job (environment $ENVIRONMENT)."
