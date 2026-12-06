import test from "node:test";
import assert from "node:assert/strict";
import { app } from "../server.mjs";

const controlSecret = process.env.HIOP_CONTROL_SECRET;
const server = app.listen(0);
let baseUrl;

test("control endpoints require authentication and expose stop and crypto assessment", async (t) => {
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const config = await fetch(`${baseUrl}/api/control/config`);
  assert.equal(config.status, 200);
  assert.match(config.headers.get("x-request-id") || "", /^[0-9a-f-]{36}$/i);
  assert.match(config.headers.get("cache-control") || "", /no-store/);

  const malformed = await fetch(`${baseUrl}/api/crypto/assess`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not-json"
  });
  assert.equal(malformed.status, 400);
  const malformedBody = await malformed.json();
  assert.equal(malformedBody.fail_closed, true);
  assert.ok(malformedBody.request_id);

  const oversized = await fetch(`${baseUrl}/api/crypto/assess`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ padding: "x".repeat(33_000) })
  });
  assert.equal(oversized.status, 413);

  const unauthenticated = await fetch(`${baseUrl}/api/control/status`);
  assert.equal(unauthenticated.status, 401);

  const unauthedApproval = await fetch(`${baseUrl}/api/grant-approval`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approval_token: "invalid" }) });
  assert.equal(unauthedApproval.status, 401);

  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${controlSecret}`
  };
  const before = await fetch(`${baseUrl}/api/control/status`, { headers });
  assert.equal(before.status, 200);
  assert.match(before.headers.get("cache-control") || "", /no-store/);
  assert.ok(before.headers.get("x-request-id"));
  const status = await before.json();
  assert.equal(status.active, false);
  assert.equal(status.shared_store_configured, true);
  assert.equal(status.dispatch_enabled, true);
  assert.match(status.runtime_instance_id, /^[0-9a-f-]{36}$/i);
  assert.equal(status.cloud_run_service, null);
  assert.equal(status.cloud_run_revision, null);

  const stop = await fetch(`${baseUrl}/api/control/emergency-stop`, {
    method: "POST",
    headers,
    body: JSON.stringify({ reason: "integration test", actor: "test-operator" })
  });
  assert.equal(stop.status, 202);
  const stopped = await stop.json();
  assert.equal(stopped.active, true);
  assert.equal(stopped.drained, true);

  const cleared = await fetch(`${baseUrl}/api/control/emergency-stop/clear`, {
    method: "POST",
    headers,
    body: JSON.stringify({ actor: "test-operator" })
  });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).active, false);

  const assessment = await fetch(`${baseUrl}/api/crypto/assess`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      inventory: [
        { asset_id: "signing-a", algorithm: "RSA-3072" },
        { asset_id: "kex-b", algorithm: "ML-KEM-768" }
      ]
    })
  });
  assert.equal(assessment.status, 200);
  const report = (await assessment.json()).report;
  assert.equal(report.inventory_count, 2);
  assert.equal(report.classical_public_key_count, 1);
  assert.equal(report.pqc_standardized_count, 1);
});
