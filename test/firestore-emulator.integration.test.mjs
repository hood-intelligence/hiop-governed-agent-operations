import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Firestore } from "@google-cloud/firestore";
import { createFirestoreControlPlane } from "../firestore-control.mjs";

test("two independent Firestore clients share stop, drain, and nonce state", async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Firestore emulator must be running");
  const projectId = process.env.GOOGLE_CLOUD_PROJECT || "hiop-ci-test";
  const databaseId = process.env.HIOP_CONTROL_FIRESTORE_DATABASE || "(default)";
  const collection = `hiop_multi_instance_${crypto.randomUUID().replaceAll("-", "")}`;
  const clientA = new Firestore({ projectId, databaseId });
  const clientB = new Firestore({ projectId, databaseId });
  const planeA = createFirestoreControlPlane(clientA, { collection, leaseTtlMs: 30_000 });
  const planeB = createFirestoreControlPlane(clientB, { collection, leaseTtlMs: 30_000 });

  try {
    const lease = await planeA.acquireLease({
      actor: "instance-a",
      traceId: "trace-multi-instance",
      resource: "synthetic-resource"
    });

    const stopPromise = planeB.engageStop({
      reason: "multi-instance integration test",
      actor: "operator-test",
      drainTimeoutMs: 5_000
    });

    const deadline = Date.now() + 3_000;
    let active = false;
    while (Date.now() < deadline) {
      active = (await planeA.readStopState()).active;
      if (active) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(active, true, "instance A must observe instance B shared stop");
    await assert.rejects(planeA.clearStop({ actor: "premature-clear" }), { code: "HIOP_STOP_DRAIN_INCOMPLETE" });

    await assert.rejects(
      planeA.acquireLease({ actor: "instance-a", traceId: "trace-blocked", resource: "synthetic-resource" }),
      { code: "HIOP_EMERGENCY_STOP_ACTIVE" }
    );

    await planeA.releaseLease(lease);
    const stopped = await stopPromise;
    assert.equal(stopped.active, true);
    assert.equal(stopped.drained, true);
    assert.equal(stopped.active_dispatches_remaining, 0);

    const nonce = `nonce-${crypto.randomUUID()}`;
    assert.equal(await planeA.consumeNonce(nonce, Date.now() + 60_000), true);
    assert.equal(await planeB.consumeNonce(nonce, Date.now() + 60_000), false);

    const cleared = await planeB.clearStop({ actor: "operator-test" });
    assert.equal(cleared.active, false);
    const nextLease = await planeA.acquireLease({
      actor: "instance-a",
      traceId: "trace-after-clear",
      resource: "synthetic-resource"
    });
    assert.equal(await planeB.assertLeaseValid(nextLease), true);
    await planeA.releaseLease(nextLease);
  } finally {
    await planeA.clearStop({ actor: "test-cleanup" }).catch(() => {});
    await Promise.all([clientA.terminate(), clientB.terminate()]);
  }
});
