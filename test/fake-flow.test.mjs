// Fake-only Telegram -> Ledger -> Executor flow. No Telegram API, no
// network, no wallet/signing of transactions, no live executor.
import test from "node:test"; import assert from "node:assert";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { ApprovalLedger, contentHash, signingPayload } from "../src/approval.mjs";
import { FakeApprovalFlow, FakeExecutor } from "../src/fake-flow.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const KEY = "test-integrity-key-0123456789abcdef"; // test only
const NOW = 1_800_000_000_000;
const CMD = { command_id: "cmd-1", action: "demo", amount: 1 };
const signer = d => sign(null, signingPayload(d), privateKey).toString("base64");

async function setup(over = {}) {
  const dir = await mkdtemp(join(tmpdir(), "lv-fake-flow-"));
  const ledgerPath = join(dir, "ledger.json"), storePath = join(dir, "flow.json");
  const mk = () => {
    const ledger = new ApprovalLedger(ledgerPath, { approverIds: [111], publicKey, integrityKey: KEY });
    const executor = over.executor || new FakeExecutor();
    const flow = new FakeApprovalFlow({ ledger, storePath, integrityKey: KEY,
      presenterIds: ["presenter-1"], approverIds: [111], chatIds: [-1001], scopes: ["demo"],
      signer, executor, maxTtlMs: 300000, ...(over.flow || {}) });
    return { ledger, executor, flow };
  };
  return { dir, ledgerPath, storePath, mk, ...mk() };
}
const pendingArgs = (over = {}) => ({ presenter_id: "presenter-1", command: CMD, scope: "demo",
  approver_id: 111, chat_id: -1001, message_id: 42, ttl_ms: 60000, ...over });
const upd = (p, action = "approve", over = {}) => ({ update_id: over.update_id ?? 1,
  callback_query: { id: over.id ?? "cbq-1", from: { id: over.from ?? 111 },
    message: { chat: { id: over.chat ?? -1001 }, message_id: over.message_id ?? 42 },
    data: over.data ?? p.callback_data[action] } });

test("fake end-to-end: pending -> approve tap -> ledger -> executor DONE once", async () => {
  const { flow, executor } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  assert.equal(p.status, "PENDING");
  assert.match(p.summary, /cmd-1/); assert.match(p.summary, /demo/); // summary from stored command
  assert.equal(p.content_hash, contentHash(CMD));
  assert.equal((await flow.handleUpdate(upd(p), NOW)).status, "RECORDED");
  const done = await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW);
  assert.equal(done.status, "DONE"); assert.equal(executor.effects.length, 1);
  assert.equal(executor.effects[0].idempotency_key, p.decision_id);
  const dup = await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW);
  assert.equal(dup.status, "BLOCK"); assert.equal(executor.effects.length, 1);
  assert.equal((await flow.verifyEvidence()).status, "OK");
});

test("reject/revise taps never execute", async () => {
  for (const action of ["reject", "revise"]) {
    const { flow, executor } = await setup();
    const p = await flow.createPending(pendingArgs(), NOW);
    assert.equal((await flow.handleUpdate(upd(p, action), NOW)).status, "RECORDED");
    assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "BLOCK");
    assert.equal(executor.effects.length, 0);
  }
});

test("presenter/scope/ttl/chat binding: unauthorized or unbounded pending BLOCK", async () => {
  const { flow } = await setup();
  for (const over of [{ presenter_id: "mallory" }, { scope: "payments" }, { ttl_ms: 999999999 },
    { ttl_ms: 0 }, { chat_id: -9999 }, { approver_id: 222 },
    { command: { ...CMD, command_id: "constructor" } }, { command: { command_id: "x" } }]) {
    assert.equal((await flow.createPending(pendingArgs(over), NOW)).status, "BLOCK", JSON.stringify(over));
  }
});

test("wrong sender/chat/message/nonce and mutated command BLOCK, no effect", async () => {
  const cases = [{ from: 222 }, { chat: -9999 }, { message_id: 43 },
    { data: null }]; // data filled below for nonce case
  for (let i = 0; i < cases.length; i++) {
    const { flow, executor } = await setup();
    const p = await flow.createPending(pendingArgs(), NOW);
    const over = { ...cases[i] };
    if (over.data === null) over.data = p.callback_data.approve.replace(/:[^:]+$/, ":deadbeefdeadbeef");
    assert.equal((await flow.handleUpdate(upd(p, "approve", over), NOW)).status, "BLOCK");
    assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "BLOCK");
    assert.equal(executor.effects.length, 0);
  }
  const { flow, executor } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  await flow.handleUpdate(upd(p), NOW);
  assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: { ...CMD, amount: 2 }, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal(executor.effects.length, 0);
});

test("update replay deduped; same update_id different payload BLOCK", async () => {
  const { flow, executor } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  assert.equal((await flow.handleUpdate(upd(p), NOW)).status, "RECORDED");
  assert.notEqual((await flow.handleUpdate(upd(p), NOW)).status, "RECORDED");
  assert.equal((await flow.handleUpdate(upd(p, "reject", { id: "cbq-2" }), NOW)).status, "BLOCK");
  assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "DONE");
  assert.equal(executor.effects.length, 1);
});

test("restart preserves pending, replay protection and outcome", async () => {
  const s = await setup();
  const p = await s.flow.createPending(pendingArgs(), NOW);
  const again = s.mk();
  assert.equal((await again.flow.handleUpdate(upd(p), NOW)).status, "RECORDED");
  assert.equal((await again.flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "DONE");
  const third = s.mk();
  assert.notEqual((await third.flow.handleUpdate(upd(p), NOW)).status, "RECORDED");
  assert.equal((await third.flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal(third.executor.effects.length, 0);
});

test("expired pending and clock rollback BLOCK", async () => {
  const { flow } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  assert.equal((await flow.handleUpdate(upd(p), NOW + 60000)).status, "BLOCK");
  const s2 = await setup();
  const p2 = await s2.flow.createPending(pendingArgs(), NOW);
  const r = await s2.flow.handleUpdate(upd(p2), NOW - 60000);
  assert.equal(r.status, "BLOCK"); assert.equal(r.reason, "clock_rollback");
});

test("revoke before execute and revoke between claim and effect BLOCK", async () => {
  const { flow, executor } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  await flow.handleUpdate(upd(p), NOW);
  assert.equal((await flow.revoke(p.decision_id, NOW)).status, "REVOKED");
  assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal(executor.effects.length, 0);

  let flowRef;
  const s2 = await setup({ flow: { beforeEffect: async ({ decision_id }) => { await flowRef.revoke(decision_id, NOW); } } });
  flowRef = s2.flow;
  const p2 = await s2.flow.createPending(pendingArgs(), NOW);
  await s2.flow.handleUpdate(upd(p2), NOW);
  const r = await s2.flow.executeApproved({ decision_id: p2.decision_id, command: CMD, scope: "demo" }, NOW);
  assert.equal(r.status, "BLOCK"); assert.equal(s2.executor.effects.length, 0);
});

test("executor crash after effect -> OUTCOME_UNKNOWN, retry BLOCK, reconcile manual", async () => {
  const crashing = { effects: [], async execute({ idempotency_key, command }) {
    this.effects.push({ idempotency_key, command }); throw new Error("crash_after_effect"); } };
  const { flow } = await setup({ executor: crashing });
  const p = await flow.createPending(pendingArgs(), NOW);
  await flow.handleUpdate(upd(p), NOW);
  assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "OUTCOME_UNKNOWN");
  const retry = await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW);
  assert.equal(retry.status, "BLOCK"); assert.equal(crashing.effects.length, 1);
  assert.equal((await flow.reconcileOutcome(p.decision_id, "done", NOW)).status, "DONE");
  assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal(crashing.effects.length, 1);
});

test("FakeExecutor idempotency: same key+command once, same key other command BLOCK", async () => {
  const ex = new FakeExecutor();
  const a = await ex.execute({ idempotency_key: "k1", command: CMD });
  const b = await ex.execute({ idempotency_key: "k1", command: CMD });
  assert.equal(a.status, "DONE"); assert.equal(b.status, "DONE"); assert.equal(ex.effects.length, 1);
  assert.equal((await ex.execute({ idempotency_key: "k1", command: { ...CMD, amount: 9 } })).status, "BLOCK");
  assert.equal(ex.effects.length, 1);
});

test("malformed updates BLOCK without throwing; tampered flow store BLOCK", async () => {
  const { flow, storePath } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  for (const bad of [null, {}, { update_id: "x" }, upd(p, "approve", { data: 42 }),
    upd(p, "approve", { data: "x".repeat(5000) }), upd(p, "approve", { from: "111" })]) {
    assert.equal((await flow.handleUpdate(bad, NOW)).status, "BLOCK");
  }
  const raw = JSON.parse(await readFile(storePath, "utf8"));
  raw.pending[p.decision_id].scope = "payments";
  await writeFile(storePath, JSON.stringify(raw));
  assert.equal((await flow.handleUpdate(upd(p), NOW)).status, "BLOCK");
  assert.equal((await flow.verifyEvidence()).status, "BLOCK");
});

test("evidence bound fail-closed; inherited-property ids BLOCK", async () => {
  const { flow, ledger } = await setup({ flow: { maxEvidence: 2 } });
  assert.equal((await flow.createPending(pendingArgs(), NOW)).status, "PENDING");
  assert.equal((await flow.createPending(pendingArgs({ command: { ...CMD, command_id: "cmd-2" } }), NOW)).status, "PENDING");
  assert.equal((await flow.createPending(pendingArgs({ command: { ...CMD, command_id: "cmd-3" } }), NOW)).status, "BLOCK");
  for (const id of ["constructor", "toString", "__proto__"]) {
    assert.equal((await ledger.claimForExecution({ decision_id: id, command: CMD, scope: "demo" }, NOW)).status, "BLOCK");
  }
});

test("cross-domain signature (no domain tag) BLOCK at ledger", async () => {
  const { ledger } = await setup();
  const decision = { decision_id: "dec-x", command_id: "cmd-1", content_hash: contentHash(CMD),
    approver_id: 111, scope: "demo", decision: "approve", expires_at: NOW + 60000 };
  const fields = [decision.decision_id, decision.command_id, decision.content_hash, "111", "demo", "approve", String(decision.expires_at)];
  const oldPayload = Buffer.concat(fields.map(f => { const b = Buffer.from(f); const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); }));
  const cb = { callback_id: "cb-x", sender_id: 111, command: CMD, decision,
    signature_b64: sign(null, oldPayload, privateKey).toString("base64") };
  assert.equal((await ledger.recordCallback(cb, NOW)).status, "BLOCK");
});

test("concurrent taps and concurrent executes: at most one record/effect", async () => {
  const { flow, executor } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  const taps = await Promise.all([1, 2, 3].map(i =>
    flow.handleUpdate(upd(p, "approve", { update_id: i, id: "cbq-" + i }), NOW)));
  assert.equal(taps.filter(r => r.status === "RECORDED").length, 1);
  const runs = await Promise.all([0, 1, 2, 3].map(() =>
    flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)));
  assert.equal(runs.filter(r => r.status === "DONE").length, 1);
  assert.equal(executor.effects.length, 1);
});

test("SKIP external Telegram production (not exercised)", { skip: "no production Telegram in fake-only scope" }, () => {});

test("residual1: evidence full at tap BLOCKs before signer/ledger, update not consumed", async () => {
  const { flow, executor } = await setup({ flow: { maxEvidence: 1 } });
  const p = await flow.createPending(pendingArgs(), NOW);
  assert.equal(p.status, "PENDING");
  const r = await flow.handleUpdate(upd(p), NOW);
  assert.equal(r.status, "BLOCK"); assert.equal(r.reason, "evidence_full");
  const retry = await flow.handleUpdate(upd(p), NOW);
  assert.equal(retry.status, "BLOCK"); assert.equal(retry.reason, "evidence_full"); // not DUPLICATE
  assert.equal(executor.effects.length, 0);
  const v = await flow.verifyEvidence();
  assert.equal(v.status, "OK"); assert.equal(v.entries, 1);
});

test("residual1: evidence full at execute/revoke BLOCKs, claim not consumed", async () => {
  const over = { flow: { maxEvidence: 2 } };
  const s = await setup(over);
  const p = await s.flow.createPending(pendingArgs(), NOW);
  assert.equal((await s.flow.handleUpdate(upd(p), NOW)).status, "RECORDED");
  const rv = await s.flow.revoke(p.decision_id, NOW);
  assert.equal(rv.status, "BLOCK"); assert.equal(rv.reason, "evidence_full");
  const ex = await s.flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW);
  assert.equal(ex.status, "BLOCK"); assert.equal(ex.reason, "evidence_full");
  assert.equal(s.executor.effects.length, 0);
  over.flow.maxEvidence = 10; // operator raises bound; claim was never consumed
  const again = s.mk();
  assert.equal((await again.flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "DONE");
  assert.equal(again.executor.effects.length, 1);
});

test("residual2: decisionStatus throw after claim -> OUTCOME_UNKNOWN, reconcile opens", async () => {
  const { flow, ledger, executor } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  await flow.handleUpdate(upd(p), NOW);
  ledger.decisionStatus = async () => { throw new Error("boom"); };
  const r = await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW);
  assert.equal(r.status, "OUTCOME_UNKNOWN");
  assert.equal(executor.effects.length, 0);
  assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal((await flow.reconcileOutcome(p.decision_id, "not_done", NOW)).status, "BLOCKED_FINAL");
});

test("residual2: crash after claim (already_claimed, no outcome) -> OUTCOME_UNKNOWN + reconcile", async () => {
  const { flow, ledger, executor } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  await flow.handleUpdate(upd(p), NOW);
  // Simulate crash after the ledger claim was consumed, before any outcome.
  assert.equal((await ledger.claimForExecution({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "ALLOW");
  const r = await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW);
  assert.equal(r.status, "OUTCOME_UNKNOWN");
  assert.equal(executor.effects.length, 0);
  assert.equal((await flow.reconcileOutcome(p.decision_id, "done", NOW)).status, "DONE");
  assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal(executor.effects.length, 0);
});

test("residual3: strict command schema + WYSIWYS summary shows every field", async () => {
  const { flow } = await setup();
  const good = { command_id: "cmd-9", action: "demo", amount: 2.5, recipient: "alice.near", asset: "NEAR" };
  const p = await flow.createPending(pendingArgs({ command: good }), NOW);
  assert.equal(p.status, "PENDING");
  for (const frag of ["cmd-9", "demo", "amount=2.5", "recipient=alice.near", "asset=NEAR", "scope=demo"])
    assert.ok(p.summary.includes(frag), `summary missing ${frag}: ${p.summary}`);
  assert.ok(!p.summary.includes("[object Object]"));
  for (const bad of [
    { ...CMD, amount: { value: 1 } }, { ...CMD, amount: "1" }, { ...CMD, amount: -1 },
    { ...CMD, amount: NaN }, { ...CMD, recipient: "bad name" }, { ...CMD, recipient: 42 },
    { ...CMD, hidden_field: "x" }, { ...CMD, action: "demo\namount=0" }, { ...CMD, action: "" },
    { command_id: "cmd-1" }, { action: "demo" },
  ]) {
    const r = await flow.createPending(pendingArgs({ command: bad }), NOW);
    assert.equal(r.status, "BLOCK", JSON.stringify(bad));
  }
});

test("residual4: revoke after DONE BLOCKs; pending/updates bounded", async () => {
  const { flow } = await setup();
  const p = await flow.createPending(pendingArgs(), NOW);
  await flow.handleUpdate(upd(p), NOW);
  assert.equal((await flow.executeApproved({ decision_id: p.decision_id, command: CMD, scope: "demo" }, NOW)).status, "DONE");
  const rv = await flow.revoke(p.decision_id, NOW);
  assert.equal(rv.status, "BLOCK"); assert.equal(rv.reason, "already_done");

  const s2 = await setup({ flow: { maxPending: 1, maxUpdates: 1 } });
  const p2 = await s2.flow.createPending(pendingArgs(), NOW);
  assert.equal(p2.status, "PENDING");
  const full = await s2.flow.createPending(pendingArgs({ command: { ...CMD, command_id: "cmd-2" } }), NOW);
  assert.equal(full.status, "BLOCK"); assert.equal(full.reason, "pending_full");
  assert.equal((await s2.flow.handleUpdate(upd(p2), NOW)).status, "RECORDED");
  const u2 = await s2.flow.handleUpdate(upd(p2, "reject", { update_id: 2, id: "cbq-2" }), NOW);
  assert.equal(u2.status, "BLOCK"); assert.equal(u2.reason, "updates_full");
});
