// Local demo preflight only. This is NOT the security boundary: the
// owner-signed provider policy is. See docs/PROVIDER-POLICY-MAPPING.md.
export function normalizeRecipient(r){return typeof r==="string"?r.trim().toLowerCase():"";}
const NEAR_ACCOUNT=/^[a-z0-9][a-z0-9._-]{1,63}$/;
export function checkPayment(policy,payment,spentTodayUsd=0){
  const reasons=[]; const recipient=normalizeRecipient(payment?.recipient);
  const amount=payment?.amountUsd;
  if(policy.frozen)reasons.push("Agent is frozen by the owner (demo state). No payments can run.");
  if(!recipient)reasons.push("Recipient is required.");
  else if(!NEAR_ACCOUNT.test(recipient)||recipient.includes(".."))reasons.push("Recipient is not a valid NEAR account name.");
  if(typeof amount!=="number"||!Number.isFinite(amount)||amount<=0)reasons.push("Amount must be a positive finite number.");
  else{
    if(amount>policy.perPaymentCapUsd)reasons.push(`Amount $${amount} exceeds the per-payment cap of $${policy.perPaymentCapUsd}.`);
    if(!Number.isFinite(spentTodayUsd)||spentTodayUsd<0)reasons.push("Recorded daily spend is invalid; failing closed.");
    else if(spentTodayUsd+amount>policy.dailyCapUsd)reasons.push(`Daily cap reached: $${spentTodayUsd} already counted today, cap is $${policy.dailyCapUsd}.`);
  }
  const allow=(policy.allowedRecipients||[]).map(normalizeRecipient);
  if(recipient&&allow.length&&!allow.includes(recipient))reasons.push(`Recipient ${recipient} is not on the owner's allowed list.`);
  return{allowed:reasons.length===0,reasons,recipient};
}
