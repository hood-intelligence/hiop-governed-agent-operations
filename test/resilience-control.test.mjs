import test from "node:test";
import assert from "node:assert/strict";
import {
  assessCryptoInventory,
  assertDispatchAllowed,
  consumeApprovalNonce,
  constantTimeSecretMatch,
  engageEmergencyStop,
  evaluateFreshPermit,
  getEmergencyStopStatus
} from "../resilience-control.mjs";

test("emergency stop blocks dispatch and is latched", () => {
  const before = getEmergencyStopStatus();
  assert.equal(before.active, false);
  const stopped = engageEmergencyStop({ reason: "test", actor: "test-operator" });
  assert.equal(stopped.active, true);
  assert.throws(assertDispatchAllowed, { code: "HIOP_EMERGENCY_STOP_ACTIVE" });
});

test("approval does not itself dispatch; only a fresh scoped permit is returned", () => {
  const scenario = {
    decision: "APPROVAL",
    execution: "HELD",
    policy: "critical-keys-v2",
    resource: "prod-signing-key",
    reason: "approval required"
  };
  assert.equal(evaluateFreshPermit(scenario, null).execution, "HELD");
  const permit = evaluateFreshPermit(scenario, {
    human_approved: true,
    approval_source: "verified_google_identity",
    approver: "ci-operator@hoodintelligence.test",
    approver_subject: "ci-test-subject",
    approver_issuer: "https://accounts.google.com",
    resource: "prod-signing-key",
    policy: "critical-keys-v2",
    effect: "rotate_signing_key",
    approval_trace_id: "approval_trace_test",
    nonce: "nonce_test_123456",
    expires_at: Date.now() + 60_000
  });
  assert.equal(permit.decision, "PERMIT");
  assert.equal(permit.execution, "PERMITTED");
  assert.equal(permit.authority_delta, 0);
  assert.ok(permit.permit_id);
});

test("fresh permit rejects mismatched scope and expired approval", () => {
  const scenario = {
    decision: "APPROVAL",
    execution: "HELD",
    policy: "critical-keys-v2",
    resource: "prod-signing-key",
    reason: "approval required"
  };
  const base = {
    human_approved: true,
    approval_source: "verified_google_identity",
    approver: "ci-operator@hoodintelligence.test",
    approver_subject: "ci-test-subject",
    approver_issuer: "https://accounts.google.com",
    resource: "other-key",
    policy: "critical-keys-v2",
    effect: "rotate_signing_key",
    approval_trace_id: "approval_trace_test",
    nonce: "nonce_test_123456",
    expires_at: Date.now() + 60_000
  };
  assert.equal(evaluateFreshPermit(scenario, base).execution, "HELD");
  assert.equal(evaluateFreshPermit(scenario, { ...base, resource: "prod-signing-key", expires_at: 1 }).execution, "HELD");
});

test("approval nonce cannot be consumed twice in this process", () => {
  const nonce = `nonce_${Date.now()}_unique`;
  assert.equal(consumeApprovalNonce(nonce), true);
  assert.equal(consumeApprovalNonce(nonce), false);
});

test("crypto inventory separates PQC, classical public-key, symmetric and unknown algorithms", () => {
  const report = assessCryptoInventory([
    { asset_id: "a", algorithm: "ML-KEM-512" },
    { asset_id: "e", algorithm: "ML-DSA-44" },
    { asset_id: "f", algorithm: "SLH-DSA-SHA2-128S" },
    { asset_id: "b", algorithm: "RSA-3072" },
    { asset_id: "c", algorithm: "AES-256-GCM" },
    { asset_id: "d", algorithm: "CUSTOM-ALG" },
    { asset_id: "g", algorithm: "TLS-ECDHE-RSA-WITH-AES-128-GCM-SHA256" }
  ]);
  assert.equal(report.pqc_standardized_count, 3);
  assert.equal(report.classical_public_key_count, 2);
  assert.equal(report.symmetric_or_hash_count, 1);
  assert.equal(report.unknown_count, 1);
  assert.equal(report.source, "operator_supplied_metadata");
  assert.throws(() => assessCryptoInventory([{ asset_id: "secret", algorithm: "RSA-3072", private_key: "must-not-be-accepted" }]), /prohibited secret or key-material field/);
  assert.throws(() => assessCryptoInventory([{ asset_id: "dup", algorithm: "AES-256" }, { asset_id: "dup", algorithm: "RSA-3072" }]), /duplicates asset_id/);
  const tlsReport = assessCryptoInventory([{ asset_id: "tls-a", algorithm: "TLS-AES-128-GCM-SHA256" }]);
  assert.equal(tlsReport.symmetric_or_hash_count, 1);
  const tls13Report = assessCryptoInventory([{ asset_id: "tls13-a", algorithm: "TLS_AES_128_GCM_SHA256" }]);
  assert.equal(tls13Report.symmetric_or_hash_count, 1);
});

test("control secret comparison rejects absent or unequal values", () => {
  assert.equal(constantTimeSecretMatch("secret", "secret"), true);
  assert.equal(constantTimeSecretMatch("secret", "other"), false);
  assert.equal(constantTimeSecretMatch(undefined, "secret"), false);
});


test("crypto inventory rejects malformed identifiers and non-string metadata", () => {
  assert.throws(() => assessCryptoInventory([{ asset_id: "bad id", algorithm: "RSA-3072" }]), /valid bounded/);
  assert.throws(() => assessCryptoInventory([{ asset_id: "asset-1", algorithm: "RSA 3072" }]), /valid bounded/);
  assert.throws(() => assessCryptoInventory([{ asset_id: "asset-1", algorithm: "RSA-3072", system: { name: "prod" } }]), /system must be a string/);
  assert.throws(() => assessCryptoInventory([{ asset_id: "asset-1", algorithm: "RSA-3072", data_sensitivity: "x".repeat(41) }]), /exceeds its permitted length/);
});

test("crypto inventory treats case-variant asset IDs as duplicates", () => {
  assert.throws(() => assessCryptoInventory([
    { asset_id: "Key-A", algorithm: "RSA-3072" },
    { asset_id: "key-a", algorithm: "ML-KEM-768" }
  ]), /duplicates asset_id/);
});

test("crypto inventory enforces the 500-record ceiling", () => {
  assert.throws(() => assessCryptoInventory(Array.from({ length: 501 }, (_, i) => ({
    asset_id: `asset-${i}`,
    algorithm: "AES-256-GCM"
  }))), /no more than 500/);
});

test("fresh permit rejects missing identity, nonce, and invalid expiry types", () => {
  const scenario = {
    decision: "APPROVAL",
    execution: "HELD",
    policy: "critical-keys-v2",
    resource: "prod-signing-key"
  };
  const base = {
    human_approved: true,
    approval_source: "verified_google_identity",
    approver: "ci-operator@hoodintelligence.test",
    approver_subject: "ci-test-subject",
    approver_issuer: "https://accounts.google.com",
    resource: "prod-signing-key",
    policy: "critical-keys-v2",
    effect: "rotate_signing_key",
    approval_trace_id: "approval_trace_test",
    nonce: "nonce_test_123456",
    expires_at: Date.now() + 60_000
  };
  assert.equal(evaluateFreshPermit(scenario, { ...base, approval_trace_id: "" }).execution, "HELD");
  assert.equal(evaluateFreshPermit(scenario, { ...base, nonce: "" }).execution, "HELD");
  assert.equal(evaluateFreshPermit(scenario, { ...base, expires_at: "tomorrow" }).execution, "HELD");
});


test("fresh permit refuses an approval fact without verified operator identity", () => {
  const scenario = {
    decision: "APPROVAL",
    execution: "HELD",
    policy: "critical-keys-v2",
    resource: "prod-signing-key"
  };
  const fact = {
    human_approved: true,
    resource: "prod-signing-key",
    policy: "critical-keys-v2",
    effect: "rotate_signing_key",
    approval_trace_id: "approval_trace_test",
    nonce: "nonce_test_123456",
    expires_at: Date.now() + 60_000
  };
  assert.equal(evaluateFreshPermit(scenario, fact).decision, "APPROVAL");
  assert.equal(evaluateFreshPermit(scenario, fact).execution, "HELD");
});
