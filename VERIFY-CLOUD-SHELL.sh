#!/usr/bin/env bash
set -euo pipefail
PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-hiop-governed-agent-demo-live}"
TOPIC="${TOPIC:-hiop-authority-events}"

URL="$(gcloud run services describe "${SERVICE}" --project="${PROJECT_ID}" --region="${REGION}" --format='value(status.url)')"

echo "== Health =="
curl -fsS "${URL}/healthz"
echo
echo
echo "== Pub/Sub topic =="
gcloud pubsub topics describe "${TOPIC}" --project="${PROJECT_ID}" --format='value(name)'
echo
echo "== Recent HIOP runtime logs =="
gcloud logging read \
  "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${SERVICE}\"" \
  --project="${PROJECT_ID}" \
  --freshness=30m \
  --limit=100 \
  --format='table(timestamp,jsonPayload.hiop_event,jsonPayload.trace_id,jsonPayload.decision,jsonPayload.execution,jsonPayload.pubsub_message_id,textPayload)'
