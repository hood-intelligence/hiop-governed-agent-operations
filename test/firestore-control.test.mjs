import test from "node:test";
import assert from "node:assert/strict";
import { createFirestoreControlPlane } from "../firestore-control.mjs";

function memoryFirestore() {
  const docs = new Map();
  const makeRef = (id) => ({
    id,
    async get() {
      const value = docs.get(id);
      return { exists: Boolean(value), data: () => value };
    },
    async delete() { docs.delete(id); }
  });
  const db = {
    collection(name) {
      return {
        doc(id) { return makeRef(`${name}/${id}`); },
        where(field, operator, value) {
          assert.equal(operator, "==");
          return {
            async get() {
              const prefix = `${name}/`;
              const found = [...docs.entries()]
                .filter(([key, data]) => key.startsWith(prefix) && data[field] === value)
                .map(([key, data]) => ({ id: key.slice(prefix.length), data: () => data }));
              return { docs: found };
            }
          };
        }
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const tx = {
        async get(ref) { return ref.get(); },
        create(ref, data) { writes.push(() => { if (docs.has(ref.id)) throw new Error("already exists"); docs.set(ref.id, data); }); },
        set(ref, data, options = {}) {
          writes.push(() => docs.set(ref.id, options.merge ? { ...(docs.get(ref.id) || {}), ...data } : data));
        }
      };
      const result = await callback(tx);
      writes.forEach((write) => write());
      return result;
    }
  };
  return db;
}

test("shared Firestore control plane blocks new leases and drains existing leases", async () => {
  let clock = 1_800_000_000_000;
  const plane = createFirestoreControlPlane(memoryFirestore(), {
    collection: "test_control",
    leaseTtlMs: 60_000,
    now: () => clock,
    sleep: async () => {}
  });

  assert.equal((await plane.readStopState()).active, false);
  const lease = await plane.acquireLease({ actor: "test-operator", traceId: "trace-1", resource: "asset-1" });
  await plane.assertLeaseValid(lease);

  const stopping = await plane.engageStop({ reason: "test stop", actor: "test-operator", drainTimeoutMs: 0 });
  assert.equal(stopping.active, true);
  assert.equal(stopping.drained, false);
  assert.equal(stopping.active_dispatches_remaining, 1);
  await assert.rejects(plane.clearStop({ actor: "test-operator" }), { code: "HIOP_STOP_DRAIN_INCOMPLETE" });
  await assert.rejects(
    plane.acquireLease({ actor: "test-operator", traceId: "trace-2", resource: "asset-2" }),
    { code: "HIOP_EMERGENCY_STOP_ACTIVE" }
  );

  await plane.releaseLease(lease);
  const drained = await plane.engageStop({ reason: "confirm drain", actor: "test-operator", drainTimeoutMs: 0 });
  assert.equal(drained.drained, true);
  assert.equal(drained.active_dispatches_remaining, 0);

  const cleared = await plane.clearStop({ actor: "test-operator" });
  assert.equal(cleared.active, false);
  const nextLease = await plane.acquireLease({ actor: "test-operator", traceId: "trace-3", resource: "asset-3" });
  assert.equal(await plane.assertLeaseValid(nextLease), true);
});

test("approval nonces are consumed exactly once across the shared store", async () => {
  const plane = createFirestoreControlPlane(memoryFirestore(), { collection: "nonce_test" });
  const nonce = "nonce-shared-test-123456";
  assert.equal(await plane.consumeNonce(nonce, Date.now() + 60_000), true);
  assert.equal(await plane.consumeNonce(nonce, Date.now() + 60_000), false);
});

test("expired dispatch lease is rejected immediately before effect", async () => {
  let clock = 1_800_000_000_000;
  const plane = createFirestoreControlPlane(memoryFirestore(), {
    collection: "expiry_test",
    leaseTtlMs: 15_000,
    now: () => clock,
    sleep: async () => {}
  });
  const lease = await plane.acquireLease({ actor: "test", traceId: "trace-exp", resource: "resource-exp" });
  clock += 15_001;
  await assert.rejects(plane.assertLeaseValid(lease), { code: "HIOP_DISPATCH_LEASE_INVALID" });
});


test("shared nonce store rejects expired and malformed nonce records", async () => {
  const plane = createFirestoreControlPlane(memoryFirestore(), { collection: "nonce_validation_test" });
  await assert.rejects(plane.consumeNonce("nonce-expired-123", Date.now() - 1), /Invalid approval nonce/);
  await assert.rejects(plane.consumeNonce("short", Date.now() + 60_000), /Invalid approval nonce/);
  await assert.rejects(plane.consumeNonce("nonce-invalid-exp-123", Number.NaN), /Invalid approval nonce/);
  assert.equal(await plane.consumeNonce("nonce-valid-123456", Date.now() + 60_000), true);
});
