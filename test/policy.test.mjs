import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPayment } from "../src/policy.mjs";

const policy = {
  frozen: false,
  perPaymentCapUsd: 25,
  dailyCapUsd: 60,
  allowedRecipients: ["alice.near", "bob.near"],
};

test("allows a payment inside every limit", () => {
  const v = checkPayment(policy, { recipient: "alice.near", amountUsd: 12 }, 12);
  assert.equal(v.allowed, true);
  assert.deepEqual(v.reasons, []);
});

test("blocks a payment over the per-payment cap", () => {
  const v = checkPayment(policy, { recipient: "alice.near", amountUsd: 40 }, 0);
  assert.equal(v.allowed, false);
  assert.match(v.reasons.join(" "), /per-payment cap/);
});

test("blocks a payment that would break the daily cap", () => {
  const v = checkPayment(policy, { recipient: "bob.near", amountUsd: 20 }, 50);
  assert.equal(v.allowed, false);
  assert.match(v.reasons.join(" "), /Daily cap/);
});

test("blocks a recipient outside the allowed list", () => {
  const v = checkPayment(policy, { recipient: "mallory.near", amountUsd: 5 }, 0);
  assert.equal(v.allowed, false);
  assert.match(v.reasons.join(" "), /allowed list/);
});

test("blocks everything while frozen", () => {
  const v = checkPayment(
    { ...policy, frozen: true },
    { recipient: "alice.near", amountUsd: 5 },
    0
  );
  assert.equal(v.allowed, false);
  assert.match(v.reasons.join(" "), /frozen/);
});

import { applyAllowedDemoCheck } from "../src/store.mjs";

test("cumulative demo checks count toward the daily cap", () => {
  const agent = { spentTodayUsd: 12 };
  for (const amountUsd of [25, 23]) {
    const v = checkPayment(policy, { recipient: "alice.near", amountUsd }, agent.spentTodayUsd);
    assert.equal(v.allowed, true);
    applyAllowedDemoCheck(agent, amountUsd);
  }
  assert.equal(agent.spentTodayUsd, 60);
  const over = checkPayment(policy, { recipient: "alice.near", amountUsd: 0.01 }, agent.spentTodayUsd);
  assert.equal(over.allowed, false);
});

test("cap boundaries are inclusive", () => {
  assert.equal(checkPayment(policy, { recipient: "alice.near", amountUsd: 25 }, 35).allowed, true);
  assert.equal(checkPayment(policy, { recipient: "alice.near", amountUsd: 25.01 }, 0).allowed, false);
});

test("recipient normalization and invalid recipients", () => {
  assert.equal(checkPayment(policy, { recipient: "  Alice.NEAR ", amountUsd: 5 }, 0).allowed, true);
  for (const recipient of ["", "   ", "bad name", "-alice.near", "alice..near", "<script>"]) {
    assert.equal(checkPayment(policy, { recipient, amountUsd: 5 }, 0).allowed, false, recipient);
  }
});

test("malformed amounts fail closed", () => {
  for (const amountUsd of [0, -1, NaN, Infinity, -Infinity, "12", null, undefined]) {
    assert.equal(checkPayment(policy, { recipient: "alice.near", amountUsd }, 0).allowed, false, String(amountUsd));
  }
});

test("repeated identical requests eventually hit the cap", () => {
  const agent = { spentTodayUsd: 0 };
  let allowed = 0;
  for (let i = 0; i < 10; i++) {
    const v = checkPayment(policy, { recipient: "bob.near", amountUsd: 10 }, agent.spentTodayUsd);
    if (v.allowed) { allowed++; applyAllowedDemoCheck(agent, 10); }
  }
  assert.equal(allowed, 6);
  assert.equal(agent.spentTodayUsd, 60);
});
