import test from "node:test"; import assert from "node:assert";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp } from "node:fs/promises"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { ApprovalLedger, contentHash, signingPayload } from "../src/approval.mjs";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const NOW = 1_800_000_000_000;
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "lv-approval-"));
  const path = join(dir, "ledger.json");
  return { path, ledger: new ApprovalLedger(path, { approverIds: [111], publicKey }) };
}
function cb(over = {}) {
  const command = over.command || { command_id: "cmd-1", action: "demo", amount: 1 };
  const decision = { decision_id: "dec-1", command_id: command.command_id, content_hash: contentHash(command), approver_id: 111, scope: "demo", decision: "approve", expires_at: NOW + 60000, ...(over.decision || {}) };
  const signature_b64 = over.signature_b64 ?? sign(null, signingPayload(decision), privateKey).toString("base64");
  return { callback_id: over.callback_id || "cb-1", sender_id: over.sender_id ?? 111, command, decision, signature_b64 };
}
test("valid approve records once, executor ALLOW once, duplicate callback/claim BLOCK", async () => {
  const { ledger } = await setup(); const c = cb();
  assert.equal((await ledger.recordCallback(c, NOW)).status, "RECORDED");
  assert.equal((await ledger.recordCallback(c, NOW)).status, "DUPLICATE");
  assert.equal((await ledger.recordCallback({ ...c, sender_id: 999 }, NOW)).status, "BLOCK"); // same id, different payload
  assert.equal((await ledger.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "ALLOW");
  assert.equal((await ledger.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
});
test("reject/revise do not authorize", async () => {
  for (const decision of ["reject", "revise"]) {
    const { ledger } = await setup(); const c = cb({ decision: { decision } });
    assert.equal((await ledger.recordCallback(c, NOW)).status, "RECORDED");
    assert.equal((await ledger.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
  }
});
test("wrong sender, forged signature, binding, expired, revoked BLOCK", async () => {
  const cases = [
    cb({ sender_id: 222 }), cb({ signature_b64: Buffer.alloc(64).toString("base64") }),
    cb({ decision: { content_hash: "0".repeat(64) } }), cb({ decision: { scope: "other" } }),
  ];
  // scope case: signature covers scope, claim with demo scope must BLOCK; record may pass
  for (const c of cases.slice(0, 3)) { const { ledger } = await setup(); assert.equal((await ledger.recordCallback(c, NOW)).status, "BLOCK"); }
  const { ledger } = await setup(); const c = cases[3];
  await ledger.recordCallback(c, NOW);
  assert.equal((await ledger.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
  const s2 = await setup(); const exp = cb({ decision: { expires_at: NOW } });
  assert.equal((await s2.ledger.recordCallback(exp, NOW)).status, "BLOCK");
  const s3 = await setup(); const ok = cb(); await s3.ledger.recordCallback(ok, NOW); await s3.ledger.revoke("dec-1", NOW);
  assert.equal((await s3.ledger.claimForExecution({ decision_id: "dec-1", command: ok.command, scope: "demo" }, NOW)).status, "BLOCK");
});
test("content mutated after approval BLOCK; no approval BLOCK", async () => {
  const { ledger } = await setup(); const c = cb(); await ledger.recordCallback(c, NOW);
  assert.equal((await ledger.claimForExecution({ decision_id: "dec-1", command: { ...c.command, amount: 2 }, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal((await ledger.claimForExecution({ decision_id: "nope", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
});
test("restart preserves ledger/replay/claim; concurrent claims at most one ALLOW", async () => {
  const { path, ledger } = await setup(); const c = cb(); await ledger.recordCallback(c, NOW);
  const again = new ApprovalLedger(path, { approverIds: [111], publicKey });
  assert.equal((await again.recordCallback(c, NOW)).status, "DUPLICATE");
  const results = await Promise.all([0, 1, 2].map(() => again.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)));
  assert.equal(results.filter(r => r.status === "ALLOW").length, 1);
  const third = new ApprovalLedger(path, { approverIds: [111], publicKey });
  assert.equal((await third.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
});
test("SKIP external Telegram production (not exercised)", { skip: "no production Telegram in isolated scope" }, () => {});
