# HIOP Cloud Run staging acceptance — Resilience & Trust

## Purpose and boundary

This runbook validates the shared Firestore emergency stop against a **separate staging Cloud Run service** with at least two live instances. It is not a production deployment procedure. Do not target the accepted RC3 service, a customer service, or any production service. Do not connect a real effector, signing key, customer dataset, or payment path.

The application currently fails closed when the shared Firestore control plane is disabled or unavailable. The Firestore emulator CI test is not a substitute for this hosted acceptance test.

## 1. Identify and record the staging target

Use the Hood Intelligence project and a dedicated staging service only. Do not infer these values from a local shell or copy them from another project.

```bash
gcloud auth list
gcloud config get-value project
gcloud run services list --platform=managed --region=us-central1
```

Set the exact values only after confirming them with the project owner:

```bash
export PROJECT_ID="CONFIRMED_STAGING_PROJECT_ID"
export REGION="us-central1"
export STAGING_SERVICE="CONFIRMED_DEDICATED_STAGING_SERVICE"
```

Confirm the service identity and image before changing anything:

```bash
gcloud run services describe "$STAGING_SERVICE" \
  --project="$PROJECT_ID" --region="$REGION" --format=export
gcloud run services describe "$STAGING_SERVICE" \
  --project="$PROJECT_ID" --region="$REGION" \
  --format='yaml(metadata.name,status.url,status.latestReadyRevisionName,spec.template.spec.serviceAccountName,spec.template.spec.containers[0].image)'
```

Stop if the service is not a dedicated staging target, if its runtime service account is unknown, or if the image/revision is not the intended HIOP staging build. Record the service URL, image digest, revision, runtime service-account email, and operator conducting the test.

## 2. Review infrastructure without applying it

The Terraform in `infra/firestore-control` creates the dedicated `hiop-control` Firestore database and grants database-scoped access to the **existing** Cloud Run runtime service account. It must not replace that service account or remove its existing Vertex AI/Pub/Sub permissions.

Create a private tfvars file from the example, fill it only with the confirmed staging project and existing staging runtime identity, and keep it out of Git:

```bash
cd infra/firestore-control
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars with the confirmed staging values.
terraform init
terraform fmt -check
terraform validate
terraform plan -out=staging.tfplan
terraform show staging.tfplan
```

Review the plan for exactly the intended Firestore API enablement, dedicated database, database-scoped IAM member, and TTL field. Reject unexpected IAM changes, replacement of identities, deletion, or resources outside the staging project. Do not apply until the project owner explicitly approves the reviewed plan.

After that approval, apply only the saved plan in the confirmed staging project:

```bash
terraform apply staging.tfplan
```

## 3. Configure the staging service

Use a staging-only Google OAuth web client whose authorized JavaScript origin is the exact staging service origin. Set the exact staging operator email allowlist. Keep secrets in Secret Manager; never paste secret values into shell history, Git, PR comments, or logs.

The required runtime configuration is:

- `GOOGLE_CLOUD_PROJECT`: confirmed staging project ID
- `HIOP_CONTROL_FIRESTORE_ENABLED=true`
- `HIOP_CONTROL_FIRESTORE_DATABASE=hiop-control`
- `HIOP_CONTROL_COLLECTION=hiop_control`
- `HIOP_CONTROL_OIDC_AUDIENCE`: staging OAuth web client ID
- `HIOP_CONTROL_ALLOWED_EMAILS`: exact, verified staging operator email(s)
- Existing `HIOP_APPROVAL_SECRET`: preserve its Secret Manager reference; do not print or rotate it as part of this test

Before updating Cloud Run, export and review the current service configuration. Preserve its existing service account, image, Vertex AI/Pub/Sub settings, secrets, ingress, and traffic configuration. Apply only the staging environment changes using the approved change procedure. Do not use `--allow-unauthenticated` as a shortcut for operator authentication.

## 4. Multi-instance acceptance

Ensure at least two staging instances are live concurrently (for example, with a staging-only minimum instance count of two). Verify the two responses come from distinct runtime instances using the instance identifier emitted by the application in authenticated control status. If the current build does not expose a per-process instance identifier, this test is blocked; do not infer instance diversity from request count or revision name.

Use two authenticated operator sessions and record timestamps, request IDs, response bodies, Cloud Run revision, and logs. Never include bearer tokens in evidence.

Acceptance sequence:

1. **Baseline:** both instances report the same shared Firestore stop generation and `active=false`; shared store is configured.
2. **Engage on instance A:** call `POST /api/control/emergency-stop` with a test reason. Confirm the response reports the latch engaged and drained.
3. **Observe on instance B:** call `GET /api/control/status`. It must report the same generation and `active=true`.
4. **Block dispatch:** submit the harmless synthetic allow scenario while the stop is active. It must fail closed and must not publish a permitted dispatch/effect.
5. **Clear while leases exist:** in a controlled test, hold a synthetic dispatch lease, engage stop, and attempt clear. Clear must fail while the lease remains active.
6. **Drain:** release the synthetic lease. Confirm stop reports zero active dispatches.
7. **Clear:** an allowlisted authenticated operator clears the stop. Both instances must report the same new generation and `active=false`.
8. **Replay:** submit the same bounded approval nonce twice in the test harness. The second consumption must be rejected.
9. **Identity:** an unallowlisted account, unverified email, wrong OAuth audience, missing token, or expired token must be rejected.
10. **Fail closed:** temporarily make the shared store unavailable in an isolated staging test. Dispatch/control operations must fail closed; restore connectivity immediately and verify status.

Do not use the public demo approval flow to manufacture a production signing-key operation. The only effect in this acceptance is the existing synthetic test effect.

## 5. Evidence and exit criteria

Attach to the staging acceptance record:

- Confirmed project, region, dedicated service name, URL, revision, image digest, and existing runtime service-account email
- Reviewed Terraform plan and apply result (redact account-specific sensitive data as appropriate)
- Firestore database ID and TTL configuration
- OAuth client origin and allowlist review (never publish client secrets or tokens)
- Two distinct runtime instance identifiers observing identical stop state and generation
- Request/response timestamps and redacted logs for all ten acceptance checks
- CI run URL and exact tested commit SHA
- Any failures, remediation commits, and rerun evidence

**Pass** only when every acceptance check succeeds on at least two distinct live instances using the intended staging runtime identity. A passing emulator test, successful Terraform validation, or one-instance smoke test is not sufficient.

## 6. Rollback

If any check fails, keep the stop engaged if safe to do so, stop further synthetic dispatch tests, and restore the staging service's previously exported configuration/revision using the approved staging rollback procedure. Do not delete the Firestore database; it has delete protection. Preserve logs and evidence for diagnosis. Do not promote the staging revision to production as part of this runbook.

## Current status

This document defines the controlled staging procedure. It does not assert that a staging database, OAuth client, Cloud Run revision, or IAM grant has been provisioned or tested.
