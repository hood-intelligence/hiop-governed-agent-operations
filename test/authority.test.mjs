import test from "node:test";
import assert from "node:assert/strict";
import { scenarios } from "../server.mjs";

test("three critical paths have distinct execution outcomes", () => {
  assert.equal(scenarios.allow.decision, "ALLOW");
  assert.equal(scenarios.allow.execution, "PERMITTED");
  assert.equal(scenarios.deny.decision, "DENY");
  assert.equal(scenarios.deny.execution, "BLOCKED");
  assert.equal(scenarios.approval.decision, "APPROVAL");
  assert.equal(scenarios.approval.execution, "HELD");
});

test("irreversible delete is fail-closed", () => {
  assert.equal(scenarios.deny.policy, "irreversible-effects-v7");
  assert.match(scenarios.deny.reason, /fails closed/i);
});
