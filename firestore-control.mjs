import crypto from "node:crypto";
import { Firestore } from "@google-cloud/firestore";

const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || process.env.PROJECT_ID;
const databaseId = process.env.HIOP_CONTROL_FIRESTORE_DATABASE || "(default)";
const collection = process.env.HIOP_CONTROL_COLLECTION || "hiop_control";
const leaseTtlMs = Math.max(15_000, Number(process.env.HIOP_DISPATCH_LEASE_TTL_MS || 60_000));
const firestoreEnabled = String(process.env.HIOP_CONTROL_FIRESTORE_ENABLED || "false").toLowerCase() === "true";
const firestore = firestoreEnabled && projectId ? new Firestore({ projectId, databaseId }) : null;
const stateRef = () => firestore.collection(collection).doc("global");
const nonceRef = (nonce) => firestore.collection(collection).doc("nonce_" + crypto.createHash("sha256").update(nonce).digest("hex"));
const leaseRef = (id) => firestore.collection(collection).doc("lease_" + id);

function requireStore() {
  if (!firestore) {
    const error = new Error("Shared control plane unavailable: configure GOOGLE_CLOUD_PROJECT and Firestore.");
    error.code = "HIOP_CONTROL_STORE_UNAVAILABLE";
    throw error;
  }
}

export async function readSharedStopState() {
  requireStore();
  const snap = await stateRef().get();
  const data = snap.exists ? snap.data() : {};
  return {
    active: data.active === true,
    reason: data.reason || null,
    actor: data.actor || null,
    changed_at: data.changed_at || null,
    generation: Number(data.generation || 0),
    enforcement_scope: "shared_firestore_database"
  };
}

export async function consumeSharedApprovalNonce(nonce, expiresAt) {
  requireStore();
  if (typeof nonce !== "string" || nonce.length < 8 || nonce.length > 128 || !Number.isFinite(expiresAt)) {
    throw new TypeError("Invalid approval nonce.");
  }
  const ref = nonceRef(nonce);
  return firestore.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) return false;
    tx.create(ref, {
      kind: "approval_nonce",
      nonce_hash: ref.id.slice("nonce_".length),
      consumed_at: new Date().toISOString(),
      expires_at: new Date(expiresAt).toISOString()
    });
    return true;
  });
}

export async function acquireDispatchLease({ actor, traceId, resource }) {
  requireStore();
  const id = crypto.randomUUID();
  const ref = leaseRef(id);
  await firestore.runTransaction(async (tx) => {
    const state = await tx.get(stateRef());
    if (state.exists && state.data().active === true) {
      const error = new Error("Emergency stop is engaged in the shared control plane.");
      error.code = "HIOP_EMERGENCY_STOP_ACTIVE";
      throw error;
    }
    tx.create(ref, {
      kind: "dispatch_lease",
      status: "active",
      actor: String(actor || "hiop-dispatcher").slice(0, 120),
      trace_id: String(traceId || "").slice(0, 120),
      resource: String(resource || "").slice(0, 120),
      acquired_at: new Date().toISOString(),
      expires_at_ms: Date.now() + leaseTtlMs
    });
  });
  return { id, expires_at: new Date(Date.now() + leaseTtlMs).toISOString() };
}

export async function releaseDispatchLease(lease) {
  if (!firestore || !lease?.id) return;
  await leaseRef(lease.id).delete();
}

export async function engageSharedEmergencyStop({ reason, actor, drainTimeoutMs = 20_000 }) {
  requireStore();
  await firestore.runTransaction(async (tx) => {
    const ref = stateRef();
    const snap = await tx.get(ref);
    const previous = snap.exists ? snap.data() : {};
    tx.set(ref, {
      active: true,
      reason: String(reason || "Emergency stop requested").slice(0, 240),
      actor: String(actor || "unidentified-operator").slice(0, 120),
      changed_at: new Date().toISOString(),
      generation: Number(previous.generation || 0) + 1
    }, { merge: true });
  });

  const deadline = Date.now() + Math.min(Math.max(drainTimeoutMs, 0), 30_000);
  let activeLeases = [];
  do {
    const snapshot = await firestore.collection(collection)
      .where("kind", "==", "dispatch_lease")
      .get();
    activeLeases = snapshot.docs
      .filter((doc) => doc.data().status === "active" && Number(doc.data().expires_at_ms || 0) > Date.now())
      .map((doc) => ({ id: doc.id, resource: doc.data().resource, trace_id: doc.data().trace_id }));
    if (!activeLeases.length || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);

  return {
    ...(await readSharedStopState()),
    drained: activeLeases.length === 0,
    active_dispatches_remaining: activeLeases.length,
    active_dispatches: activeLeases
  };
}

export async function clearSharedEmergencyStop({ actor }) {
  requireStore();
  await firestore.runTransaction(async (tx) => {
    const ref = stateRef();
    const snap = await tx.get(ref);
    const previous = snap.exists ? snap.data() : {};
    tx.set(ref, {
      active: false,
      reason: "Cleared by authenticated operator",
      actor: String(actor || "unidentified-operator").slice(0, 120),
      changed_at: new Date().toISOString(),
      generation: Number(previous.generation || 0) + 1
    }, { merge: true });
  });
  return readSharedStopState();
}

export async function assertSharedDispatchAllowed() {
  const state = await readSharedStopState();
  if (state.active) {
    const error = new Error("Emergency stop is engaged; shared dispatch is blocked.");
    error.code = "HIOP_EMERGENCY_STOP_ACTIVE";
    throw error;
  }
  return state;
}

export function sharedControlStoreConfigured() {
  return Boolean(firestore);
}

export async function assertDispatchLeaseValid(lease) {
  requireStore();
  if (!lease?.id) throw new Error("Dispatch lease is missing.");
  const snap = await leaseRef(lease.id).get();
  if (!snap.exists || snap.data().status !== "active" || Number(snap.data().expires_at_ms || 0) <= Date.now()) {
    const error = new Error("Dispatch lease expired or was revoked; effect is blocked.");
    error.code = "HIOP_DISPATCH_LEASE_INVALID";
    throw error;
  }
  return true;
}
