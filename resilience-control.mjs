import crypto from "node:crypto";

let emergencyStop = {
  active: String(process.env.HIOP_EMERGENCY_STOP || "false").toLowerCase() === "true",
  reason: String(process.env.HIOP_EMERGENCY_STOP_REASON || "Configured at process start"),
  actor: "environment",
  changed_at: new Date().toISOString(),
  generation: 1
};

const consumedApprovalNonces = new Set();

export function getEmergencyStopStatus() {
  return { ...emergencyStop, enforcement_scope: "single_process_instance" };
}

export function engageEmergencyStop({ reason, actor }) {
  emergencyStop = {
    active: true,
    reason: String(reason || "Emergency stop requested").slice(0, 240),
    actor: String(actor || "unidentified-operator").slice(0, 80),
    changed_at: new Date().toISOString(),
    generation: emergencyStop.generation + 1
  };
  return getEmergencyStopStatus();
}

export function assertDispatchAllowed() {
  if (emergencyStop.active) {
    const error = new Error("Emergency stop is engaged; dispatch is blocked.");
    error.code = "HIOP_EMERGENCY_STOP_ACTIVE";
    throw error;
  }
}

export function consumeApprovalNonce(nonce) {
  if (typeof nonce !== "string" || nonce.length < 8 || nonce.length > 128) {
    return false;
  }
  if (consumedApprovalNonces.has(nonce)) return false;
  consumedApprovalNonces.add(nonce);
  return true;
}

export function evaluateFreshPermit(scenario, approvalFact, now = Date.now()) {
  if (!scenario || scenario.decision !== "APPROVAL") {
    return {
      decision: scenario?.decision || "DENY",
      execution: scenario?.execution || "BLOCKED",
      policy: scenario?.policy || "unknown",
      reason: scenario?.reason || "Unknown scenario."
    };
  }

  if (
    !approvalFact ||
    approvalFact.human_approved !== true ||
    approvalFact.approval_source !== "verified_google_identity" ||
    typeof approvalFact.approver !== "string" || !approvalFact.approver.includes("@") ||
    typeof approvalFact.approver_subject !== "string" || !approvalFact.approver_subject ||
    typeof approvalFact.approver_issuer !== "string" || !approvalFact.approver_issuer ||
    approvalFact.resource !== scenario.resource ||
    approvalFact.policy !== scenario.policy ||
    approvalFact.effect !== "rotate_signing_key" ||
    typeof approvalFact.approval_trace_id !== "string" || !approvalFact.approval_trace_id ||
    typeof approvalFact.nonce !== "string" || approvalFact.nonce.length < 8 ||
    !Number.isSafeInteger(approvalFact.expires_at) ||
    now >= approvalFact.expires_at
  ) {
    return {
      decision: "APPROVAL",
      execution: "HELD",
      policy: scenario.policy,
      reason: "Human approval fact is missing, expired, or outside the requested scope."
    };
  }

  return {
    decision: "PERMIT",
    execution: "PERMITTED",
    policy: scenario.policy,
    permit_id: `permit_${crypto.randomBytes(12).toString("hex")}`,
    issued_at: new Date(now).toISOString(),
    approval_trace_id: approvalFact.approval_trace_id,
    authority_delta: 0,
    reason: "Fresh bounded permit issued after the human approval fact re-entered the authority boundary."
  };
}

const PQC_STANDARD = /^(ML-KEM-(512|768|1024)|ML-DSA-(44|65|87)|SLH-DSA)(-|$)/i;
const CLASSICAL_PUBLIC_KEY = /^(RSA|ECDSA|ED25519|X25519|ECDH|ECDHE|DH)(-|$)|^TLS[-_].*(RSA|ECDH|ECDHE|ECDSA)/i;
const SYMMETRIC_OR_HASH = /^(AES|CHACHA20|SHA-?2|SHA-?3|SHA-|HMAC)(-|_|$)|^TLS[-_](AES|CHACHA20)(-|_|$)/i;

export function assessCryptoInventory(entries) {
  if (!Array.isArray(entries) || entries.length > 500) {
    throw new TypeError("inventory must be an array containing no more than 500 metadata records.");
  }

  const seenAssetIds = new Set();
  const assessed = entries.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError(`inventory[${index}] must be an object.`);
    }
    const forbiddenField = Object.keys(entry).find((key) => /(private.?key|key.?material|secret|credential|password|certificate.?pem)/i.test(key));
    if (forbiddenField) throw new TypeError(`inventory[${index}] contains prohibited secret or key-material field: ${forbiddenField}`);
    if (entry.asset_id !== undefined && typeof entry.asset_id !== "string") {
      throw new TypeError(`inventory[${index}].asset_id must be a string.`);
    }
    if (entry.algorithm !== undefined && typeof entry.algorithm !== "string") {
      throw new TypeError(`inventory[${index}].algorithm must be a string.`);
    }
    for (const field of ["system", "data_sensitivity"]) {
      if (entry[field] !== undefined && typeof entry[field] !== "string") {
        throw new TypeError(`inventory[${index}].${field} must be a string.`);
      }
      if (typeof entry[field] === "string" && entry[field].length > (field === "system" ? 120 : 40)) {
        throw new TypeError(`inventory[${index}].${field} exceeds its permitted length.`);
      }
    }
    const algorithm = String(entry.algorithm || "").trim().toUpperCase();
    const assetId = String(entry.asset_id || "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(assetId) ||
        !/^[A-Z0-9][A-Z0-9._+/-]{0,79}$/.test(algorithm)) {
      throw new TypeError(`inventory[${index}] requires a valid bounded asset_id and algorithm identifier.`);
    }
    const normalizedAssetId = assetId.toLowerCase();
    if (seenAssetIds.has(normalizedAssetId)) throw new TypeError(`inventory[${index}] duplicates asset_id ${assetId}.`);
    seenAssetIds.add(normalizedAssetId);

    let posture;
    let action;
    if (PQC_STANDARD.test(algorithm)) {
      posture = "PQC_STANDARDIZED";
      action = "Record implementation, version, validation status, and interoperability evidence.";
    } else if (CLASSICAL_PUBLIC_KEY.test(algorithm)) {
      posture = "CLASSICAL_PUBLIC_KEY";
      action = "Assign an owner and migration plan to a standardized post-quantum algorithm; prioritize long-lived confidentiality and signing dependencies.";
    } else if (SYMMETRIC_OR_HASH.test(algorithm)) {
      posture = "SYMMETRIC_OR_HASH";
      action = "Record key or digest strength and usage; assess parameters separately rather than treating this as a public-key migration.";
    } else {
      posture = "UNKNOWN_REQUIRES_REVIEW";
      action = "Identify the algorithm and protocol owner before declaring cryptographic readiness.";
    }

    return {
      asset_id: assetId,
      algorithm,
      system: String(entry.system || "unspecified").slice(0, 120),
      data_sensitivity: String(entry.data_sensitivity || "unspecified").slice(0, 40),
      posture,
      action
    };
  });

  return {
    assessed_at: new Date().toISOString(),
    source: "operator_supplied_metadata",
    inventory_count: assessed.length,
    pqc_standardized_count: assessed.filter((item) => item.posture === "PQC_STANDARDIZED").length,
    classical_public_key_count: assessed.filter((item) => item.posture === "CLASSICAL_PUBLIC_KEY").length,
    symmetric_or_hash_count: assessed.filter((item) => item.posture === "SYMMETRIC_OR_HASH").length,
    unknown_count: assessed.filter((item) => item.posture === "UNKNOWN_REQUIRES_REVIEW").length,
    items: assessed,
    limitations: [
      "This is a metadata assessment, not a network scan or cryptographic validation.",
      "No key material, private keys, certificates, or secrets should be submitted.",
      "PQC readiness requires implementation, protocol, vendor, interoperability, and migration validation."
    ]
  };
}

export function constantTimeSecretMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
