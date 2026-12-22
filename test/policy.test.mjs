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
