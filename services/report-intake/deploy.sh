#!/bin/bash
# Deploys Lima's report intake to Cloud Run. Run by hand; nothing runs it
# automatically. Safe to run again: each step skips what already exists.
#
#   services/report-intake/deploy.sh            # bucket, account, service
#   MAP_DOMAIN=1 services/report-intake/deploy.sh   # and reports.lima.liamhosfeld.com
#
# What it sets up:
#   - a private bucket (uniform access, public access prevented) whose
#     reports are deleted after 90 days (and not kept as soft-deleted copies);
#   - a service account that can only create objects in that bucket: it can't
#     read, list or delete reports;
#   - the Cloud Run service lima-report-intake, running as that account.
# Lima sends to https://reports.lima.liamhosfeld.com/v1/reports
# (ReportUpload.endpoint). Without the domain mapping, set that constant to the
# run.app address this prints (Lima accepts lima-report-intake-*.run.app).
set -euo pipefail

PROJECT="${PROJECT:-stem-471602}"
REGION="${REGION:-us-east1}"
SERVICE="lima-report-intake"
BUCKET="${REPORTS_BUCKET:-${PROJECT}-lima-reports}"
ACCOUNT="lima-report-intake"
EMAIL="${ACCOUNT}@${PROJECT}.iam.gserviceaccount.com"
DOMAIN="reports.lima.liamhosfeld.com"
HERE="$(cd "$(dirname "$0")" && pwd)"

gcloud config set project "$PROJECT" >/dev/null
gcloud services enable run.googleapis.com storage.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com iam.googleapis.com

# 1. The bucket: private, uniform access, deleted after 90 days.
if ! gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BUCKET" --location="$REGION" \
    --uniform-bucket-level-access --public-access-prevention --default-storage-class=STANDARD
fi
LIFECYCLE="$(mktemp)"
trap 'rm -f "$LIFECYCLE"' EXIT
cat > "$LIFECYCLE" <<'JSON'
{"rule": [{"action": {"type": "Delete"}, "condition": {"age": 90}}]}
JSON
gcloud storage buckets update "gs://$BUCKET" --lifecycle-file="$LIFECYCLE" --clear-soft-delete \
  --uniform-bucket-level-access --public-access-prevention

# 2. A service account that can only add reports.
if ! gcloud iam service-accounts describe "$EMAIL" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$ACCOUNT" --display-name="Lima report intake (write-only)"
fi
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$EMAIL" --role="roles/storage.objectCreator" >/dev/null

# 3. The service: public (Lima posts to it), small, running as that account.
gcloud run deploy "$SERVICE" --source="$HERE" --region="$REGION" \
  --service-account="$EMAIL" --allow-unauthenticated --ingress=all \
  --set-env-vars="REPORTS_BUCKET=$BUCKET,POW_BITS=18,RATE_LIMIT=5,RATE_WINDOW=600,PROXY_HOPS=0" \
  --memory=256Mi --cpu=1 --concurrency=20 --min-instances=0 --max-instances=2 --timeout=30

URL="$(gcloud run services describe "$SERVICE" --region="$REGION" --format='value(status.url)')"
echo "Deployed: $URL/v1/reports"

# 4. Optional: reports.lima.liamhosfeld.com (needs the domain verified for this
#    account, then the DNS records this prints added at the registrar).
if [ "${MAP_DOMAIN:-0}" = "1" ]; then
  if ! gcloud beta run domain-mappings describe --domain="$DOMAIN" --region="$REGION" >/dev/null 2>&1; then
    gcloud beta run domain-mappings create --service="$SERVICE" --domain="$DOMAIN" --region="$REGION"
  fi
  gcloud beta run domain-mappings describe --domain="$DOMAIN" --region="$REGION" --format='value(status.resourceRecords)'
fi

curl -fsS "$URL/healthz" && echo
