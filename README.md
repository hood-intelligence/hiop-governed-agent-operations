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

The interface exposes the following authenticated control endpoints. Configure
`HIOP_CONTROL_SECRET` with a random secret of at least 32 characters and supply
it as a Bearer token in the control panel:

- `GET /api/control/status` — read the current emergency-stop latch.
- `POST /api/control/emergency-stop` — latch the current process instance in a stopped state.
- `POST /api/crypto/assess` — classify operator-supplied algorithm metadata for inventory triage.

Set `HIOP_EMERGENCY_STOP=true` to start a process with dispatch blocked.

**Scope limitation:** the stop latch and approval-nonce replay cache are process-local.
They are not durable or coordinated across Cloud Run instances, regions, or separate
dispatchers. This implementation is a tested single-instance control demonstration,
not a global kill switch. The approver label is operator-supplied and is not
proof of the approver's identity; production human approval must be bound to an
authenticated identity and an independently verified approval event. Do not use it as the sole emergency control for production.
A distributed deployment requires a strongly consistent shared control store and
a dispatch transaction that checks that store immediately before each effect.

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
- Grant the Cloud Run service identity only the Firestore permissions required for
  the dedicated control collection.
- Configure `HIOP_CONTROL_COLLECTION` and `HIOP_DISPATCH_LEASE_TTL_MS` as needed.

The adapter is disabled by default. When disabled, approval dispatch and the
distributed emergency-stop operation fail closed. CI runs with Firestore disabled;
a Firestore emulator or isolated cloud integration test with multiple service
instances is still required before production use. No cloud database has been
provisioned and no service has been deployed by this change.

The current operator authentication remains a shared bearer secret. The approver
label is not a verified human identity. Bind the control endpoints and approval
fact to a verified identity provider before production operation.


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

The Google OAuth client must be configured for the deployed origin and the
allowlisted operator account(s). Until audience and allowlist configuration are
present, control actions fail closed.
