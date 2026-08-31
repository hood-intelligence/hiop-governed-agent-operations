#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-hiop-governed-agent-demo-rc4}"
TOPIC="${TOPIC:-hiop-authority-events}"
MODEL="${MODEL:-gemini-3.5-flash}"
SA_NAME="${SA_NAME:-hiop-agentic-demo}"
SA="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

if [[ -z "${PROJECT_ID}" || "${PROJECT_ID}" == "(unset)" ]]; then
  echo "ERROR: no gcloud project selected."
  exit 1
fi

echo "Project: ${PROJECT_ID}"
echo "Region:  ${REGION}"
echo "Service: ${SERVICE}"
echo "Topic:   ${TOPIC}"
echo "Model:   ${MODEL}"

gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  pubsub.googleapis.com \
  aiplatform.googleapis.com \
  iam.googleapis.com \
  --project="${PROJECT_ID}"

if ! gcloud iam service-accounts describe "${SA}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud iam service-accounts create "${SA_NAME}" \
    --display-name="HIOP Agentic Contest Demo" \
    --project="${PROJECT_ID}"
fi

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA}" \
  --role="roles/pubsub.publisher" >/dev/null

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA}" \
  --role="roles/aiplatform.user" >/dev/null

if ! gcloud pubsub topics describe "${TOPIC}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud pubsub topics create "${TOPIC}" --project="${PROJECT_ID}"
fi

gcloud run deploy "${SERVICE}" \
  --source=. \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --service-account="${SA}" \
  --allow-unauthenticated \
  --set-env-vars="GOOGLE_CLOUD_PROJECT=${PROJECT_ID},GOOGLE_CLOUD_LOCATION=global,VERTEX_MODEL=${MODEL},HIOP_PUBSUB_TOPIC=${TOPIC},VERTEX_REQUIRED=true,HIOP_APPROVAL_SECRET=$(openssl rand -hex 32)"

URL="$(gcloud run services describe "${SERVICE}" \
  --project="${PROJECT_ID}" --region="${REGION}" \
  --format='value(status.url)')"

echo
echo "LIVE URL: ${URL}"
echo "HEALTH:   ${URL}/healthz"
echo
echo "FINAL JUDGE INTERFACE DEPLOYED."
echo "After clicking ALLOW / DENY / APPROVAL, prove backend activity with:"
echo "gcloud logging read 'resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${SERVICE}\"' --project=\"${PROJECT_ID}\" --freshness=30m --limit=100 --format='table(timestamp,jsonPayload.hiop_event,jsonPayload.trace_id,jsonPayload.decision,jsonPayload.execution,jsonPayload.pubsub_message_id,textPayload)'"
