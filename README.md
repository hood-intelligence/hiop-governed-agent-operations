# HIOP Governed Agent Operations — Contest Final RC4

Mandatory contest stack:
- Gemini 3.5 Flash on Vertex AI
- Google Gen AI SDK (`@google/genai`)
- Cloud Run
- Pub/Sub

Winning path:
`APPROVAL → HELD → HUMAN APPROVAL FACT → RE-ENTER AUTHORITY → fresh PERMIT → synthetic effect observed → final receipt sealed`

The approval receipt records `authority_delta=0`. `PERMIT_WITH_APPROVAL` is never dispatched; the human approval fact is re-evaluated and a new scoped permit is issued before the synthetic effect.

Safety:
Synthetic contest data only. No HoodCar production systems, customer data, real signing keys, payments, or destructive effectors are connected.

RC4 deploys as `hiop-governed-agent-demo-rc4` so the accepted RC3 service remains untouched until RC4 passes live acceptance.

## Reproducible Testing Instructions

1. Open the hosted HIOP Governed Agent Operations application.
2. Run the **Allow** scenario and confirm the action is permitted and an evidence receipt is produced.
3. Run the **Approval** scenario and confirm the action is held for bounded human approval.
4. Grant the bounded approval and confirm the synthetic effect is observed and the final receipt is sealed.
5. Run the **Deny** scenario and confirm the unauthorized action is blocked.
6. Confirm the interface shows the Gemini/Vertex AI result, HIOP authority decision, execution state, evidence receipt, and Pub/Sub activity.

Bonus materials included:
- Public build article draft
- Social post draft with `#AllThingsAgenticHackathon`
- Four-minute judge video script
- Architecture diagram
- Devpost copy

Do not claim an additional-model bonus unless a second Google AI model is actually integrated and visibly exercised.


## Resilience and cryptographic inventory endpoints

The interface exposes authenticated control endpoints using verified Google ID tokens:

- `GET /api/control/config` — publish the public Google OAuth client ID for sign-in.
- `GET /api/control/status` — read the shared emergency-stop latch and dispatch availability.
- `POST /api/control/emergency-stop` — engage the shared stop and wait for active dispatch leases to drain.
- `POST /api/control/emergency-stop/clear` — clear the shared stop after verified operator authentication.
- `POST /api/crypto/assess` — classify operator-supplied algorithm metadata for inventory triage.

When Firestore is not explicitly enabled and provisioned, distributed dispatch and stop operations fail closed.

**Cryptographic inventory limitation:** the assessor classifies metadata supplied by
an operator. It does not discover systems, inspect certificates, validate algorithms,
or scan keys. Submit algorithm names and asset metadata only—never key material or
secrets. A PQC label is not proof of implementation or compliance; vendor, protocol,
interoperability, and migration validation remain required.

No production systems, real signing keys, customer data, or destructive effectors
are connected by this change.


## Shared Firestore control plane

The distributed control-plane adapter is implemented in `firestore-control.mjs`.
It uses Firestore transactions for global stop-state reads/writes, approval nonce
consumption, and dispatch-lease acquisition. A stop prevents new leases and waits
up to 20 seconds for current leases to drain before reporting a drained stop.

To enable the shared adapter in a separately provisioned environment:

- Set `HIOP_CONTROL_FIRESTORE_ENABLED=true`.
- Set `GOOGLE_CLOUD_PROJECT` and, when applicable, `HIOP_CONTROL_FIRESTORE_DATABASE`.
- Pass the existing Cloud Run runtime service-account email in
  `runtime_service_account_email`; the Terraform template adds only a database-scoped
  Firestore role and does not replace the service identity or remove its existing
  Vertex AI/Pub/Sub permissions.
- Configure `HIOP_CONTROL_COLLECTION` and `HIOP_DISPATCH_LEASE_TTL_MS` as needed.
- Copy `infra/firestore-control/terraform.tfvars.example` and fill in the existing project
  and Cloud Run runtime service account before reviewing a Terraform plan. The Terraform template creates a dedicated database with delete protection, scopes the runtime role to that database using an IAM condition, and enables TTL cleanup for expired approval nonce and abandoned dispatch lease records.

The adapter is disabled by default. When disabled, approval dispatch and the
distributed emergency-stop operation fail closed. CI runs the shared adapter against the Firestore emulator, including two independent
Firestore clients observing the same stop latch, lease drain, nonce replay state, and
stop-clear guard. A final acceptance test against the actual Cloud Run service identity
and multiple deployed instances is still required before production use. No cloud
database has been provisioned and no service has been deployed by this change.

Operator authentication uses Google ID tokens verified against the configured
OAuth audience and exact email allowlist. The approval record stores the verified
operator identity. The legacy shared secret is accepted only by the CI test fixture
when `NODE_ENV=test`; it is not a production authentication path.


## Verified operator identity

Control endpoints and the approval-grant endpoint now verify Google ID tokens
server-side using Google Auth Library. Configure:

- `HIOP_CONTROL_OIDC_AUDIENCE`: the Google OAuth web client ID used by Google Identity Services.
- `HIOP_CONTROL_ALLOWED_EMAILS`: comma-separated, exact allowlist of verified operator email addresses.
- `HIOP_CONTROL_FIRESTORE_ENABLED=true`: explicitly enable the shared Firestore control plane.

The interface uses Google Identity Services to obtain an ID token. The backend
verifies the token signature, audience, verified-email claim, subject, and
allowlist before accepting control actions. Approval evidence records the verified
email, subject, and issuer; the user-supplied approver label is no longer trusted.
The shared bearer secret is retained only as a CI test fixture when
`NODE_ENV=test`; it is not a production authentication path.

API hardening and traceability:
- Every API and health response is marked `Cache-Control: no-store` and receives a server-generated `X-Request-Id`.
- JSON request bodies are capped at 32 KB; malformed and oversized bodies return bounded, fail-closed JSON errors.
- Approval tokens are size-limited, signature-checked, bound to a trace and parent receipt, and restricted to a five-minute issuance window.
- A fresh permit requires the approval fact to carry the verified Google operator email, subject, issuer, and explicit verified-identity source.
- Cryptographic inventory metadata accepts bounded string identifiers only, rejects case-insensitive duplicate asset IDs, and caps batches at 500 records.
- The authenticated control-status response includes a process-specific runtime instance ID and Cloud Run service/revision fields for staging multi-instance verification.
- Emergency-stop drain failures preserve the visible latched state and return the stop generation when the shared store can still be read.

The Google OAuth client must be configured for the deployed origin and the
allowlisted operator account(s). Until audience and allowlist configuration are
present, control actions fail closed.
