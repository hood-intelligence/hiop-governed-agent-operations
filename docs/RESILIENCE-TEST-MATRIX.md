# HIOP Resilience & Trust — verification matrix

This matrix separates automated source-level evidence from hosted staging acceptance. Passing the former does not imply the latter.

## Automated CI coverage

| Control | Verification | Expected result |
|---|---|---|
| Emergency stop | Process-local latch test | Dispatch blocked after latch |
| Fresh authority | Approval fact absent | Remains HELD |
| Fresh authority | Correct scope and unexpired approval | Fresh PERMIT; `authority_delta=0` |
| Fresh authority | Resource/policy mismatch or expired fact | Remains HELD |
| Fresh authority | Missing verified operator identity | Remains HELD |
| Approval nonce | Same nonce consumed twice | Second use rejected |
| Shared stop | Existing lease while stop engages | Stop remains latched and reports undrained lease |
| Shared stop | New lease requested after latch | Rejected |
| Shared stop | Clear attempted before drain | Rejected |
| Shared stop | Lease released and stop cleared | New lease may be acquired |
| Shared nonce | Expired, malformed, or too-short nonce | Rejected |
| Lease validity | Lease past TTL | Rejected before synthetic effect |
| Crypto inventory | ML-KEM, ML-DSA, SLH-DSA | Classified as standardized PQC families |
| Crypto inventory | RSA/ECDH, AES/TLS, unknown algorithms | Classified into distinct review buckets |
| Crypto inventory | Secret/private-key fields or duplicate IDs | Rejected |
| Crypto inventory | Invalid identifiers, wrong field types, >500 entries | Rejected |
| HTTP boundary | Missing operator token | 401 / fail closed |
| HTTP boundary | Malformed JSON or >32 KB body | 400/413 structured error |
| HTTP boundary | API/health response | No-store cache policy and request ID |
| Runtime identity | Authenticated control status | Instance ID and Cloud Run service/revision metadata returned |

The CI workflow also runs a full runtime dependency audit, Node syntax checks, Firestore emulator tests, Terraform formatting, and Terraform validation.

## Hosted staging acceptance still required

Run the procedure in [STAGING-CLOUD-RUN-ACCEPTANCE.md](STAGING-CLOUD-RUN-ACCEPTANCE.md) against a dedicated staging Cloud Run service and the existing staging runtime service account.

The hosted test must prove:
- Two distinct live Cloud Run instances observe the same Firestore stop generation.
- Stop engagement on one instance blocks dispatch through the other.
- Active lease drain and clear semantics hold against the actual Firestore service.
- Google ID token audience, verified-email, and allowlist checks work at the hosted origin.
- Firestore unavailability fails closed.
- Only synthetic effects are exercised.

## Evidence classification

- **Automated CI pass:** source and emulator checks passed at a specific commit SHA.
- **Hosted staging pass:** every hosted acceptance check above is evidenced on at least two distinct instances.
- **Production authorization:** separate explicit approval after staging evidence and review. This PR and its CI status do not grant production authorization or certify production readiness.
