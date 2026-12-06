import test from "node:test";
import assert from "node:assert/strict";
import { app } from "../server.mjs";

const controlSecret = process.env.HIOP_CONTROL_SECRET;
const server = app.listen(0);
const address = server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;

test("control endpoints require authentication and expose stop and crypto assessment", async (t) => {
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const unauthenticated = await fetch(`${baseUrl}/api/control/status`);
  assert.equal(unauthenticated.status, 401);

  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${controlSecret}`
  };
  const before = await fetch(`${baseUrl}/api/control/status`, { headers });
  assert.equal(before.status, 200);
  assert.equal((await before.json()).active, false);

  const stop = await fetch(`${baseUrl}/api/control/emergency-stop`, {
    method: "POST",
    headers,
    body: JSON.stringify({ reason: "integration test", actor: "test-operator" })
  });
  assert.equal(stop.status, 202);
  assert.equal((await stop.json()).active, true);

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
