import crypto from "node:crypto";
import { Firestore } from "@google-cloud/firestore";

const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || process.env.PROJECT_ID;
const databaseId = process.env.HIOP_CONTROL_FIRESTORE_DATABASE || "(default)";
const collectionName = process.env.HIOP_CONTROL_COLLECTION || "hiop_control";
const leaseTtlMs = Math.max(15_000, Number(process.env.HIOP_DISPATCH_LEASE_TTL_MS || 60_000));
const enabled = String(process.env.HIOP_CONTROL_FIRESTORE_ENABLED || "false").toLowerCase() === "true";
const firestore = enabled && projectId ? new Firestore({ projectId, databaseId }) : null;

export function createFirestoreControlPlane(db, options = {}) {
  const collection = options.collection || collectionName;
  const ttl = options.leaseTtlMs || leaseTtlMs;
  const now = options.now || (() => Date.now());
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const stateRef = () => db.collection(collection).doc("global");
  const nonceRef = (nonce) => db.collection(collection).doc("nonce_" + crypto.createHash("sha256").update(nonce).digest("hex"));
  const leaseRef = (id) => db.collection(collection).doc("lease_" + id);

  async function readStopState() {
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

  async function consumeNonce(nonce, expiresAt) {
    if (typeof nonce !== "string" || nonce.length < 8 || nonce.length > 128 || !Number.isFinite(expiresAt) || expiresAt <= now()) {
      throw new TypeError("Invalid approval nonce.");
    }
    const ref = nonceRef(nonce);
    return db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists) return false;
      tx.create(ref, {
        kind: "approval_nonce",
        nonce_hash: ref.id.slice("nonce_".length),
        consumed_at: new Date(now()).toISOString(),
        expires_at: new Date(expiresAt)
      });
      return true;
    });
  }

  async function acquireLease({ actor, traceId, resource }) {
    const id = crypto.randomUUID();
    const ref = leaseRef(id);
    await db.runTransaction(async (tx) => {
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
        acquired_at: new Date(now()).toISOString(),
        expires_at_ms: now() + ttl,
        expires_at: new Date(now() + ttl)
      });
    });
    return { id, expires_at: new Date(now() + ttl).toISOString() };
  }

  async function releaseLease(lease) {
    if (lease?.id) await leaseRef(lease.id).delete();
  }

  async function engageStop({ reason, actor, drainTimeoutMs = 20_000 }) {
    await db.runTransaction(async (tx) => {
      const ref = stateRef();
      const snap = await tx.get(ref);
      const previous = snap.exists ? snap.data() : {};
      tx.set(ref, {
        active: true,
        reason: String(reason || "Emergency stop requested").slice(0, 240),
        actor: String(actor || "unidentified-operator").slice(0, 120),
        changed_at: new Date(now()).toISOString(),
        generation: Number(previous.generation || 0) + 1
      }, { merge: true });
    });

    const deadline = now() + Math.min(Math.max(drainTimeoutMs, 0), 30_000);
    let activeLeases = [];
    do {
      const snapshot = await db.collection(collection).where("kind", "==", "dispatch_lease").get();
      activeLeases = snapshot.docs
        .filter((doc) => doc.data().status === "active" && Number(doc.data().expires_at_ms || 0) > now())
        .map((doc) => ({ id: doc.id, resource: doc.data().resource, trace_id: doc.data().trace_id }));
      if (!activeLeases.length || now() >= deadline) break;
      await sleep(250);
    } while (now() < deadline);

    return {
      ...(await readStopState()),
      drained: activeLeases.length === 0,
      active_dispatches_remaining: activeLeases.length,
      active_dispatches: activeLeases
    };
  }

  async function clearStop({ actor }) {
    const activeSnapshot = await db.collection(collection).where("kind", "==", "dispatch_lease").get();
    const activeLeases = activeSnapshot.docs.filter((doc) =>
      doc.data().status === "active" && Number(doc.data().expires_at_ms || 0) > now()
    );
    if (activeLeases.length) {
      const error = new Error("Emergency stop cannot be cleared while dispatch leases remain active.");
      error.code = "HIOP_STOP_DRAIN_INCOMPLETE";
      error.active_dispatches_remaining = activeLeases.length;
      throw error;
    }
    await db.runTransaction(async (tx) => {
      const ref = stateRef();
      const snap = await tx.get(ref);
      const previous = snap.exists ? snap.data() : {};
      tx.set(ref, {
        active: false,
        reason: "Cleared by authenticated operator",
        actor: String(actor || "unidentified-operator").slice(0, 120),
        changed_at: new Date(now()).toISOString(),
        generation: Number(previous.generation || 0) + 1
      }, { merge: true });
    });
    return readStopState();
  }

  async function assertLeaseValid(lease) {
    if (!lease?.id) throw new Error("Dispatch lease is missing.");
    const snap = await leaseRef(lease.id).get();
    if (!snap.exists || snap.data().status !== "active" || Number(snap.data().expires_at_ms || 0) <= now()) {
      const error = new Error("Dispatch lease expired or was revoked; effect is blocked.");
      error.code = "HIOP_DISPATCH_LEASE_INVALID";
      throw error;
    }
    return true;
  }

  async function assertAllowed() {
    const state = await readStopState();
    if (state.active) {
      const error = new Error("Emergency stop is engaged; shared dispatch is blocked.");
      error.code = "HIOP_EMERGENCY_STOP_ACTIVE";
      throw error;
    }
    return state;
  }

  return { readStopState, consumeNonce, acquireLease, releaseLease, engageStop, clearStop, assertLeaseValid, assertAllowed };
}

const plane = firestore ? createFirestoreControlPlane(firestore) : null;
function requireStore() {
  if (!plane) {
    const error = new Error("Shared control plane unavailable: enable Firestore and configure GOOGLE_CLOUD_PROJECT.");
    error.code = "HIOP_CONTROL_STORE_UNAVAILABLE";
    throw error;
  }
}
export const sharedControlStoreConfigured = () => Boolean(plane);
export async function readSharedStopState() { requireStore(); return plane.readStopState(); }
export async function consumeSharedApprovalNonce(nonce, expiresAt) { requireStore(); return plane.consumeNonce(nonce, expiresAt); }
export async function acquireDispatchLease(args) { requireStore(); return plane.acquireLease(args); }
export async function releaseDispatchLease(lease) { if (plane) return plane.releaseLease(lease); }
export async function engageSharedEmergencyStop(args) { requireStore(); return plane.engageStop(args); }
export async function clearSharedEmergencyStop(args) { requireStore(); return plane.clearStop(args); }
export async function assertSharedDispatchAllowed() { requireStore(); return plane.assertAllowed(); }
export async function assertDispatchLeaseValid(lease) { requireStore(); return plane.assertLeaseValid(lease); }
