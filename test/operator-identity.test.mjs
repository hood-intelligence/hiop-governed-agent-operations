import test from "node:test";
import assert from "node:assert/strict";
import { verifyOperatorIdentity } from "../operator-identity.mjs";

test("CI fixture identity is available only in test mode", async () => {
  const secret = process.env.HIOP_CONTROL_SECRET;
  const identity = await verifyOperatorIdentity(`Bearer ${secret}`);
  assert.equal(identity.verified, true);
  assert.equal(identity.email, "ci-operator@hoodintelligence.test");
});

test("missing and invalid operator tokens fail closed", async () => {
  await assert.rejects(verifyOperatorIdentity(""), { status: 401 });
  await assert.rejects(verifyOperatorIdentity("Bearer invalid-google-token"), { status: 401 });
});
