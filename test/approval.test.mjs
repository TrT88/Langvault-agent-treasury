import test from "node:test"; import assert from "node:assert";
import { generateKeyPairSync, sign } from "node:crypto";
import { execFile } from "node:child_process"; import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile } from "node:fs/promises"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { ApprovalLedger, canonical, contentHash, signingPayload } from "../src/approval.mjs";
const run = promisify(execFile);
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const INTEGRITY_KEY = "test-integrity-key-0123456789abcdef"; // test only
const NOW = 1_800_000_000_000;
const opts = () => ({ approverIds: [111], publicKey, integrityKey: INTEGRITY_KEY });
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "lv-approval-"));
  const path = join(dir, "ledger.json");
  return { dir, path, ledger: new ApprovalLedger(path, opts()) };
}
function cb(over = {}) {
  const command = over.command || { command_id: "cmd-1", action: "demo", amount: 1 };
  const decision = { decision_id: "dec-1", command_id: command.command_id, content_hash: contentHash(command), approver_id: 111, scope: "demo", decision: "approve", expires_at: NOW + 60000, ...(over.decision || {}) };
  const signature_b64 = over.signature_b64 ?? sign(null, signingPayload(decision), privateKey).toString("base64");
  return { callback_id: over.callback_id || "cb-1", sender_id: over.sender_id ?? 111, command, decision, signature_b64 };
}
// Fake executor spy: side effect happens only if caller acts on ALLOW.
function fakeExecutor() { const calls = []; return { calls, execute: r => { if (r.status === "ALLOW") calls.push(r.decision_id); } }; }

test("valid approve records once, executor ALLOW once, duplicate callback/claim BLOCK", async () => {
  const { ledger } = await setup(); const c = cb(); const spy = fakeExecutor();
  assert.equal((await ledger.recordCallback(c, NOW)).status, "RECORDED");
  assert.equal((await ledger.recordCallback(c, NOW)).status, "DUPLICATE");
  assert.equal((await ledger.recordCallback({ ...c, sender_id: 999 }, NOW)).status, "BLOCK");
  const allow = await ledger.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW);
  spy.execute(allow); assert.equal(allow.status, "ALLOW");
  const dup = await ledger.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW);
  spy.execute(dup); assert.equal(dup.status, "BLOCK");
  assert.deepEqual(spy.calls, ["dec-1"]);
});
test("reject/revise do not authorize; BLOCK has no executor side effect", async () => {
  for (const decision of ["reject", "revise"]) {
    const { ledger } = await setup(); const c = cb({ decision: { decision } }); const spy = fakeExecutor();
    assert.equal((await ledger.recordCallback(c, NOW)).status, "RECORDED");
    const r = await ledger.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW);
    spy.execute(r); assert.equal(r.status, "BLOCK"); assert.deepEqual(spy.calls, []);
  }
});
test("wrong sender, forged signature, binding, expired, revoked BLOCK", async () => {
  const cases = [
    cb({ sender_id: 222 }), cb({ signature_b64: Buffer.alloc(64).toString("base64") }),
    cb({ decision: { content_hash: "0".repeat(64) } }), cb({ decision: { scope: "other" } }),
  ];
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
test("restart preserves ledger/replay/claim; same-instance concurrent claims at most one ALLOW", async () => {
  const { path, ledger } = await setup(); const c = cb(); await ledger.recordCallback(c, NOW);
  const again = new ApprovalLedger(path, opts());
  assert.equal((await again.recordCallback(c, NOW)).status, "DUPLICATE");
  const results = await Promise.all([0, 1, 2].map(() => again.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)));
  assert.equal(results.filter(r => r.status === "ALLOW").length, 1);
  const third = new ApprovalLedger(path, opts());
  assert.equal((await third.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
});

// B2: cross-instance (same process, independent objects/queues, same path)
test("B2 cross-instance concurrent claims: at most one ALLOW", async () => {
  const { path, ledger } = await setup(); const c = cb(); await ledger.recordCallback(c, NOW);
  const instances = [0, 1, 2, 3].map(() => new ApprovalLedger(path, opts()));
  const results = await Promise.all(instances.map(l => l.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)));
  assert.equal(results.filter(r => r.status === "ALLOW").length, 1);
  assert.equal(results.filter(r => r.status === "BLOCK").length, 3);
});
// B2: cross-process (separate node processes racing on the same path)
test("B2 cross-process concurrent claims: at most one ALLOW", async () => {
  const { dir, path, ledger } = await setup(); const c = cb(); await ledger.recordCallback(c, NOW);
  const child = join(dir, "claim-child.mjs");
  await writeFile(child, `
import { createPublicKey } from "node:crypto";
import { ApprovalLedger } from ${JSON.stringify(new URL("../src/approval.mjs", import.meta.url).href)};
const [path, pubPem, key, commandJson, now] = process.argv.slice(2);
const l = new ApprovalLedger(path, { approverIds: [111], publicKey: createPublicKey(pubPem), integrityKey: key });
const r = await l.claimForExecution({ decision_id: "dec-1", command: JSON.parse(commandJson), scope: "demo" }, Number(now));
console.log(r.status);
`);
  const pubPem = publicKey.export({ type: "spki", format: "pem" });
  const outs = await Promise.all([0, 1, 2, 3].map(() =>
    run(process.execPath, [child, path, pubPem, INTEGRITY_KEY, JSON.stringify(c.command), String(NOW)]).then(r => r.stdout.trim())));
  assert.equal(outs.filter(s => s === "ALLOW").length, 1, outs.join(","));
  assert.equal(outs.filter(s => s === "BLOCK").length, 3, outs.join(","));
});

// B1: tamper/corrupt/unknown-schema after record must BLOCK at claim,
// with zero executor side effects.
test("B1 tampered decision fields BLOCK at executor claim, spy untouched", async () => {
  const mutations = [
    s => { s.decisions["dec-1"].decision = "approve"; s.decisions["dec-1"].scope = "demo"; s.decisions["dec-1"].expires_at += 10 ** 9; },
    s => { s.decisions["dec-1"].content_hash = "0".repeat(64); },
    s => { s.decisions["dec-1"].approver_id = "999"; },
    s => { s.decisions["dec-1"].signature_b64 = Buffer.alloc(64).toString("base64"); },
    s => { delete s.mac; },
    s => { s.schema_version = 99; },
    s => { s.extra_field = true; },
  ];
  for (const mutate of mutations) {
    const { path, ledger } = await setup(); const c = cb(); const spy = fakeExecutor();
    await ledger.recordCallback(c, NOW);
    const state = JSON.parse(await readFile(path, "utf8")); mutate(state);
    await writeFile(path, JSON.stringify(state));
    const r = await new ApprovalLedger(path, opts()).claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW);
    spy.execute(r); assert.equal(r.status, "BLOCK"); assert.deepEqual(spy.calls, []);
  }
});
test("B1 un-revoking or deleting a claim in the file BLOCKs; corrupt JSON BLOCKs", async () => {
  { // record -> revoke -> attacker flips revoked back to false
    const { path, ledger } = await setup(); const c = cb();
    await ledger.recordCallback(c, NOW); await ledger.revoke("dec-1", NOW);
    const state = JSON.parse(await readFile(path, "utf8"));
    state.decisions["dec-1"].revoked = false;
    await writeFile(path, JSON.stringify(state));
    assert.equal((await new ApprovalLedger(path, opts()).claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
  }
  { // claim once -> attacker deletes the claim to replay
    const { path, ledger } = await setup(); const c = cb();
    await ledger.recordCallback(c, NOW);
    assert.equal((await ledger.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "ALLOW");
    const state = JSON.parse(await readFile(path, "utf8"));
    delete state.claims["dec-1"];
    await writeFile(path, JSON.stringify(state));
    assert.equal((await new ApprovalLedger(path, opts()).claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
  }
  { // corrupted bytes / wrong integrity key
    const { path, ledger } = await setup(); const c = cb();
    await ledger.recordCallback(c, NOW);
    await writeFile(path, "{not json!!");
    assert.equal((await new ApprovalLedger(path, opts()).claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
    assert.equal((await new ApprovalLedger(path, opts()).recordCallback(cb({ callback_id: "cb-2" }), NOW)).status, "BLOCK");
  }
  { // wrong integrity key cannot read/authenticate state
    const { path, ledger } = await setup(); const c = cb();
    await ledger.recordCallback(c, NOW);
    const wrong = new ApprovalLedger(path, { approverIds: [111], publicKey, integrityKey: "wrong-integrity-key-0123456789ab" });
    assert.equal((await wrong.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW)).status, "BLOCK");
  }
});

// B3: malformed input fail-closed, never uncaught.
test("B3 malformed callbacks BLOCK without throwing", async () => {
  const good = cb();
  const bads = [
    null, undefined, 42, "x", [], {},
    { ...good, callback_id: "" }, { ...good, callback_id: 7 }, { ...good, callback_id: "bad id!" },
    { ...good, sender_id: null }, { ...good, sender_id: -1 }, { ...good, sender_id: 1.5 }, { ...good, sender_id: "abc" },
    { ...good, decision: null }, { ...good, decision: [] },
    { ...good, decision: { ...good.decision, decision_id: "" } },
    { ...good, decision: { ...good.decision, content_hash: "zz" } },
    { ...good, decision: { ...good.decision, content_hash: "A".repeat(64) } },
    { ...good, decision: { ...good.decision, expires_at: NOW + 0.5 } },
    { ...good, decision: { ...good.decision, expires_at: "soon" } },
    { ...good, decision: { ...good.decision, scope: "" } },
    { ...good, decision: { ...good.decision, decision: "yes" } },
    { ...good, decision: { ...good.decision, extra: 1 } },
    { ...good, command: null }, { ...good, command: [] }, { ...good, command: { amount: 1 } },
    { ...good, command: { command_id: "cmd-1", amount: NaN } },
    { ...good, command: { command_id: "cmd-1", amount: Infinity } },
    { ...good, command: { command_id: "cmd-1", amount: undefined } },
    { ...good, signature_b64: "!!!not-base64!!!" },
    { ...good, signature_b64: Buffer.alloc(10).toString("base64") },
    { ...good, signature_b64: 123 }, { ...good, unexpected: true },
  ];
  for (const bad of bads) {
    const { ledger } = await setup();
    const r = await ledger.recordCallback(bad, NOW); // must not throw
    assert.equal(r.status, "BLOCK", JSON.stringify(bad)?.slice(0, 80));
  }
  const { ledger } = await setup();
  assert.equal((await ledger.recordCallback(good, NaN)).status, "BLOCK");
  assert.equal((await ledger.claimForExecution(null, NOW)).status, "BLOCK");
  assert.equal((await ledger.claimForExecution({ decision_id: "", command: good.command, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal((await ledger.claimForExecution({ decision_id: "dec-1", command: { command_id: "cmd-1", x: NaN }, scope: "demo" }, NOW)).status, "BLOCK");
  assert.equal((await ledger.revoke("", NOW)).status, "BLOCK");
  assert.throws(() => canonical({ x: NaN }), TypeError);
  assert.throws(() => canonical({ x: undefined }), TypeError);
  const circ = {}; circ.self = circ;
  assert.throws(() => canonical(circ), TypeError);
});
test("SKIP external Telegram production (not exercised)", { skip: "no production Telegram in isolated scope" }, () => {});

// R1: directory-fsync failure must fail closed (BLOCK), never swallowed.
test("R1 directory fsync failure BLOCKs, no ALLOW side effect", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lv-approval-"));
  const path = join(dir, "ledger.json");
  const ok = new ApprovalLedger(path, opts()); const c = cb(); const spy = fakeExecutor();
  assert.equal((await ok.recordCallback(c, NOW)).status, "RECORDED");
  const failing = new ApprovalLedger(path, { ...opts(), syncDir: async () => { throw new Error("EIO injected"); } });
  const r = await failing.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW);
  spy.execute(r);
  assert.equal(r.status, "BLOCK"); assert.equal(r.reason, "storage_error");
  assert.deepEqual(spy.calls, []);
  // Claim landed before fsync failed: retry is already_claimed, never a second ALLOW.
  const retry = await ok.claimForExecution({ decision_id: "dec-1", command: c.command, scope: "demo" }, NOW);
  assert.equal(retry.status, "BLOCK");
});

// R2: sparse arrays / symbol keys / hidden props rejected, no collisions.
test("R2 canonical rejects sparse arrays and symbol/hidden keys", async () => {
  assert.throws(() => canonical([,]), TypeError);
  assert.throws(() => canonical([1, , 3]), TypeError);
  assert.throws(() => canonical({ [Symbol("s")]: 1, a: 2 }), TypeError);
  assert.throws(() => canonical(Object.assign([1], { extra: 2 })), TypeError);
  const hidden = { a: 1 }; Object.defineProperty(hidden, "b", { value: 2 });
  assert.throws(() => canonical(hidden), TypeError);
  // Collision pairs that previously canonicalized identically now throw:
  assert.notEqual(canonical([null]), canonical([0]));
  const { ledger } = await setup();
  const good = cb(); const sparseCmd = { command_id: "cmd-1", items: [,] };
  assert.equal((await ledger.recordCallback({ ...good, command: sparseCmd }, NOW)).status, "BLOCK");
});
