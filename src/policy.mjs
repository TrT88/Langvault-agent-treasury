// Spending-policy checks for LangVault.
//
// This mirrors, in demo form, the rules an owner signs once in a NEAR
// Intents agent policy: per-payment cap, daily cap, allowed recipients,
// and a freeze switch. The live policy is enforced by the Agent API;
// this module lets the dashboard explain a decision before anything is
// submitted.

export function checkPayment(policy, payment, spentTodayUsd = 0) {
  const reasons = [];

  if (policy.frozen) {
    reasons.push("Agent is frozen by the owner. No payments can run.");
  }
  if (!Number.isFinite(payment.amountUsd) || payment.amountUsd <= 0) {
    reasons.push("Amount must be a positive number.");
  }
  if (payment.amountUsd > policy.perPaymentCapUsd) {
    reasons.push(
      `Amount $${payment.amountUsd} exceeds the per-payment cap of $${policy.perPaymentCapUsd}.`
    );
  }
  if (spentTodayUsd + payment.amountUsd > policy.dailyCapUsd) {
    reasons.push(
      `Daily cap reached: $${spentTodayUsd} already spent today, ` +
        `cap is $${policy.dailyCapUsd}.`
    );
  }
  if (
    Array.isArray(policy.allowedRecipients) &&
    policy.allowedRecipients.length > 0 &&
    !policy.allowedRecipients.includes(payment.recipient)
  ) {
    reasons.push(
      `Recipient ${payment.recipient} is not on the owner's allowed list.`
    );
  }

  return { allowed: reasons.length === 0, reasons };
}
