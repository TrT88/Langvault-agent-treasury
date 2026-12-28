// Telegram Approval -> Ledger -> Executor: approval-CORE PROTOTYPE only.
// Fake callbacks + test Ed25519 keys + temp durable storage in tests.
// No production Telegram adapter, no AI2, no live executor/handoff.
// Fake-only flow wiring lives in src/fake-flow.mjs (offline, test keys);
// production integration is a separate phase after Sếp approval (B4).
import { createHash, createHmac, randomBytes, timingSafeEqual, verify as cryptoVerify } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

const SCHEMA_VERSION = 1;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SCOPE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const DECISIONS = new Set(["approve", "reject", "revise"]);
const block = reason => ({ status: "BLOCK", reason });
const isPlain = v => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};
const exactKeys = (v, keys) => isPlain(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

// Strict canonical JSON: only finite JSON values, plain objects, no cycles.
// Throws TypeError on undefined/function/symbol/bigint/NaN/Infinity/class
// instances; callers at the boundary convert that to BLOCK (fail-closed).
export function canonical(v, seen = new Set()) {
  if (v === null) return "null";
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new TypeError("non_finite_number");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) {
    if (seen.has(v)) throw new TypeError("circular");
    // R2: reject sparse arrays, extra/symbol/non-enumerable properties —
    // they would otherwise vanish from canonical form and collide.
    if (Object.getOwnPropertySymbols(v).length || Object.keys(v).length !== v.length
      || Object.getOwnPropertyNames(v).length !== v.length + 1) throw new TypeError("sparse_or_extra_array_props");
    seen.add(v);
    const out = "[" + v.map(x => canonical(x, seen)).join(",") + "]";
    seen.delete(v);
    return out;
  }
  if (isPlain(v)) {
    if (seen.has(v)) throw new TypeError("circular");
    if (Object.getOwnPropertySymbols(v).length
      || Object.getOwnPropertyNames(v).length !== Object.keys(v).length) throw new TypeError("symbol_or_hidden_keys");
    seen.add(v);
    const out = "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonical(v[k], seen)).join(",") + "}";
    seen.delete(v);
    return out;
  }
  throw new TypeError("unsupported_value");
}
export const sha256 = s => createHash("sha256").update(s).digest("hex");
export const contentHash = command => sha256(canonical(command));
// Length-prefixed encoding: unambiguous, no delimiter collisions.
export const SIGNING_DOMAIN = "langvault-approval-v1";
export function signingPayload(d) {
  const fields = [SIGNING_DOMAIN, d.decision_id, d.command_id, d.content_hash, String(d.approver_id), d.scope, d.decision, String(d.expires_at)];
  return Buffer.concat(fields.map(f => { const b = Buffer.from(String(f)); const len = Buffer.alloc(4); len.writeUInt32BE(b.length); return Buffer.concat([len, b]); }));
}

const validId = v => typeof v === "string" && ID_RE.test(v);
const validScope = v => typeof v === "string" && SCOPE_RE.test(v);
const validNow = v => Number.isSafeInteger(v) && v >= 0;
// Telegram sender/approver ids: positive safe integer or digit string.
function normUserId(v) {
  if (Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v === "string" && /^[1-9]\d{0,18}$/.test(v)) return v;
  return null;
}
function validCommand(cmd) {
  if (!isPlain(cmd) || !validId(cmd.command_id)) return false;
  try { return canonical(cmd).length <= 16384; } catch { return false; }
}
function validSignatureB64(s) {
  if (typeof s !== "string" || s.length === 0 || s.length % 4 !== 0 || !B64_RE.test(s)) return false;
  const buf = Buffer.from(s, "base64");
  return buf.length === 64 && buf.toString("base64") === s;
}
// Returns normalized decision or null. Exact key set, strict types.
function validateDecision(d) {
  if (!exactKeys(d, ["decision_id", "command_id", "content_hash", "approver_id", "scope", "decision", "expires_at"])) return null;
  const approver = normUserId(d.approver_id);
  if (!validId(d.decision_id) || !validId(d.command_id) || !HASH_RE.test(d.content_hash ?? "")) return null;
  if (!approver || !validScope(d.scope) || !DECISIONS.has(d.decision)) return null;
  if (!Number.isSafeInteger(d.expires_at) || d.expires_at <= 0) return null;
  return { decision_id: d.decision_id, command_id: d.command_id, content_hash: d.content_hash, approver_id: approver, scope: d.scope, decision: d.decision, expires_at: d.expires_at };
}
function validateCallback(cb) {
  if (!exactKeys(cb, ["callback_id", "sender_id", "decision", "signature_b64", "command"])) return null;
  const sender = normUserId(cb.sender_id);
  const decision = validateDecision(cb.decision);
  if (!validId(cb.callback_id) || !sender || !decision) return null;
  if (!validSignatureB64(cb.signature_b64) || !validCommand(cb.command)) return null;
  return { callback_id: cb.callback_id, sender_id: sender, decision, signature_b64: cb.signature_b64, command: cb.command };
}

class LedgerError extends Error { constructor(reason) { super(reason); this.reason = reason; } }

export class ApprovalLedger {
  // integrityKey (>=16 bytes) authenticates the whole stored state with
  // HMAC-SHA256; publicKey verifies the approver Ed25519 signature both at
  // intake and again at executor claim. Test keys only in this prototype.
  constructor(path, { approverIds, publicKey, integrityKey, lockTimeoutMs = 10000, syncDir } = {}) {
    if (syncDir !== undefined && typeof syncDir !== "function") throw new TypeError("bad_syncDir");
    this.syncDir = syncDir; // test seam for R1 failure injection
    if (typeof path !== "string" || !path) throw new TypeError("path_required");
    if (!Array.isArray(approverIds) || approverIds.length === 0) throw new TypeError("approverIds_required");
    this.approverIds = new Set(approverIds.map(normUserId));
    if (this.approverIds.has(null)) throw new TypeError("bad_approver_id");
    if (!publicKey) throw new TypeError("publicKey_required");
    const key = Buffer.isBuffer(integrityKey) ? integrityKey
      : integrityKey instanceof Uint8Array ? Buffer.from(integrityKey)
      : typeof integrityKey === "string" ? Buffer.from(integrityKey, "utf8") : null;
    if (!key || key.length < 16) throw new TypeError("integrityKey_min_16_bytes");
    if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs <= 0) throw new TypeError("bad_lockTimeoutMs");
    this.path = path; this.publicKey = publicKey; this.integrityKey = key;
    this.lockTimeoutMs = lockTimeoutMs; this.queue = Promise.resolve();
  }
  mac(state) {
    const { mac, ...rest } = state;
    return createHmac("sha256", this.integrityKey).update(canonical(rest)).digest("hex");
  }
  emptyState() { return { schema_version: SCHEMA_VERSION, decisions: {}, callbacks: {}, claims: {}, evidence: [] }; }
  // Fail-closed load: corrupt JSON, unknown schema, bad shape or MAC
  // mismatch all raise LedgerError -> BLOCK, state file never overwritten.
  async load() {
    let raw;
    try { raw = await readFile(this.path, "utf8"); }
    catch (e) { if (e.code === "ENOENT") return this.emptyState(); throw new LedgerError("storage_error"); }
    let state;
    try { state = JSON.parse(raw); } catch { throw new LedgerError("ledger_corrupt"); }
    if (!exactKeys(state, ["schema_version", "decisions", "callbacks", "claims", "evidence", "mac"])) throw new LedgerError("ledger_unknown_schema");
    if (state.schema_version !== SCHEMA_VERSION) throw new LedgerError("ledger_unknown_schema");
    if (!isPlain(state.decisions) || !isPlain(state.callbacks) || !isPlain(state.claims) || !Array.isArray(state.evidence)) throw new LedgerError("ledger_unknown_schema");
    if (typeof state.mac !== "string" || !HASH_RE.test(state.mac)) throw new LedgerError("ledger_integrity_failed");
    let expected;
    try { expected = this.mac(state); } catch { throw new LedgerError("ledger_integrity_failed"); }
    if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(state.mac, "hex"))) throw new LedgerError("ledger_integrity_failed");
    return state;
  }
  async save(state) { // unique temp name + fsync + atomic rename
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp.${process.pid}.${randomBytes(8).toString("hex")}`;
    const body = JSON.stringify({ ...state, mac: this.mac(state) });
    let fh;
    try {
      fh = await open(tmp, "wx", 0o600);
      await fh.writeFile(body);
      await fh.sync();
      await fh.close(); fh = null;
      await rename(tmp, this.path);
    } catch (e) {
      if (fh) await fh.close().catch(() => {});
      await unlink(tmp).catch(() => {});
      throw new LedgerError("storage_error");
    }
    // R1: directory fsync failure is fail-closed, never swallowed.
    // Rename already landed, so state stays consume-once consistent;
    // caller gets BLOCK/storage_error instead of a false durable ALLOW.
    try {
      if (this.syncDir) await this.syncDir(dirname(this.path));
      else { const dh = await open(dirname(this.path), "r"); try { await dh.sync(); } finally { await dh.close(); } }
    } catch { throw new LedgerError("storage_error"); }
  }
  // Inter-process single-writer lock: O_EXCL lockfile, fail-closed on
  // timeout (BLOCK, never ALLOW). A crashed holder wedges the ledger
  // closed until manual removal; production needs a transactional store.
  async acquireLock() {
    await mkdir(dirname(this.path), { recursive: true });
    const lockPath = this.path + ".lock";
    const token = `${process.pid}.${randomBytes(8).toString("hex")}`;
    const deadline = Date.now() + this.lockTimeoutMs;
    for (;;) {
      try {
        const fh = await open(lockPath, "wx", 0o600);
        await fh.writeFile(token); await fh.close();
        return async () => {
          try { if ((await readFile(lockPath, "utf8")) === token) await unlink(lockPath); } catch {}
        };
      } catch (e) {
        if (e.code !== "EEXIST") throw new LedgerError("storage_error");
        if (Date.now() >= deadline) throw new LedgerError("lock_timeout");
        await new Promise(r => setTimeout(r, 5 + Math.floor(Math.random() * 10)));
      }
    }
  }
  locked(fn) { const run = this.queue.then(fn, fn); this.queue = run.catch(() => {}); return run; }
  // Every public boundary: in-process queue + inter-process lock +
  // fail-closed conversion of any error to BLOCK (no uncaught throw).
  async guarded(fn) {
    return this.locked(async () => {
      let release;
      try {
        release = await this.acquireLock();
        return await fn();
      } catch (e) {
        return block(e instanceof LedgerError ? e.reason : "internal_error");
      } finally { if (release) await release(); }
    });
  }
  async failWith(state, now, kind, reason, extra) {
    state.evidence.push({ at: now, kind, reason, ...extra });
    try { await this.save(state); } catch { return block("storage_error"); }
    return block(reason);
  }
  verifySignature(decision, signature_b64) {
    try { return cryptoVerify(null, signingPayload(decision), this.publicKey, Buffer.from(signature_b64, "base64")); }
    catch { return false; }
  }

  // callback: {callback_id, sender_id, decision:{...}, signature_b64, command}
  async recordCallback(cb, now = Date.now()) {
    return this.guarded(async () => {
      if (!validNow(now)) return block("malformed_input");
      const v = validateCallback(cb);
      if (!v) return block("malformed_input");
      const state = await this.load();
      const fp = sha256(canonical(v));
      const prev = state.callbacks[v.callback_id];
      if (prev) return prev.fingerprint === fp ? { status: "DUPLICATE", decision_id: prev.decision_id } : block("callback_id_reused_different_payload");
      const d = v.decision;
      const fail = reason => this.failWith(state, now, "callback_blocked", reason, { callback_id: v.callback_id });
      if (!this.approverIds.has(v.sender_id)) return fail("unauthorized_sender");
      if (d.approver_id !== v.sender_id) return fail("approver_mismatch");
      if (now >= d.expires_at) return fail("expired");
      if (d.content_hash !== contentHash(v.command) || d.command_id !== v.command.command_id) return fail("binding_mismatch");
      if (!this.verifySignature(d, v.signature_b64)) return fail("bad_signature");
      if (state.decisions[d.decision_id]) return fail("decision_replay");
      // Store the signature so the executor boundary can re-verify it;
      // the state MAC authenticates revoked/recorded_at/claims/callbacks.
      state.decisions[d.decision_id] = { ...d, signature_b64: v.signature_b64, revoked: false, recorded_at: now };
      state.callbacks[v.callback_id] = { fingerprint: fp, decision_id: d.decision_id };
      state.evidence.push({ at: now, kind: "decision_recorded", decision_id: d.decision_id, callback_id: v.callback_id });
      await this.save(state);
      return { status: "RECORDED", decision_id: d.decision_id };
    });
  }
  async revoke(decision_id, now = Date.now()) {
    return this.guarded(async () => {
      if (!validNow(now) || !validId(decision_id)) return block("malformed_input");
      const state = await this.load();
      if (!state.decisions[decision_id]) return block("unknown_decision");
      state.decisions[decision_id].revoked = true;
      state.evidence.push({ at: now, kind: "revoked", decision_id });
      await this.save(state); return { status: "REVOKED" };
    });
  }
  // Executor boundary: state MAC (in load) + strict record schema +
  // Ed25519 signature re-verify + approver allowlist + exact binding,
  // all before ALLOW; claim is consume-once and ALLOW only after the
  // claim is durably saved. Any failure = BLOCK, no side effect here.
  async claimForExecution(args, now = Date.now()) {
    return this.guarded(async () => {
      if (!validNow(now) || !exactKeys(args, ["decision_id", "command", "scope"])) return block("malformed_input");
      const { decision_id, command, scope } = args;
      if (!validId(decision_id) || !validScope(scope) || !validCommand(command)) return block("malformed_input");
      const state = await this.load();
      const rec = state.decisions[decision_id];
      const fail = reason => this.failWith(state, now, "claim_blocked", reason, { decision_id });
      if (!rec) return fail("no_approval");
      if (!exactKeys(rec, ["decision_id", "command_id", "content_hash", "approver_id", "scope", "decision", "expires_at", "signature_b64", "revoked", "recorded_at"])) return block("ledger_integrity_failed");
      const d = validateDecision({ decision_id: rec.decision_id, command_id: rec.command_id, content_hash: rec.content_hash, approver_id: rec.approver_id, scope: rec.scope, decision: rec.decision, expires_at: rec.expires_at });
      if (!d || d.decision_id !== decision_id || typeof rec.revoked !== "boolean" || !validNow(rec.recorded_at) || !validSignatureB64(rec.signature_b64)) return block("ledger_integrity_failed");
      if (!this.approverIds.has(d.approver_id)) return fail("unauthorized_approver");
      if (!this.verifySignature(d, rec.signature_b64)) return fail("bad_signature");
      if (d.decision !== "approve") return fail("not_approved");
      if (rec.revoked) return fail("revoked");
      if (now >= d.expires_at) return fail("expired");
      if (d.scope !== scope) return fail("scope_mismatch");
      if (d.command_id !== command.command_id || d.content_hash !== contentHash(command)) return fail("content_changed");
      if (state.claims[decision_id]) return fail("already_claimed");
      state.claims[decision_id] = { claimed_at: now, command_id: d.command_id };
      state.evidence.push({ at: now, kind: "executor_claim", decision_id, command_id: d.command_id });
      await this.save(state);
      return { status: "ALLOW", decision_id, command_id: d.command_id };
    });
  }
  // Read-only status for the executor's pre-effect re-check (revoke/expire
  // between claim and effect). Fail-closed like every other boundary.
  async decisionStatus(decision_id) {
    return this.guarded(async () => {
      if (!validId(decision_id)) return block("malformed_input");
      const state = await this.load();
      const rec = Object.hasOwn(state.decisions, decision_id) ? state.decisions[decision_id] : null;
      if (!rec) return block("no_approval");
      return { status: "OK", decision: rec.decision, revoked: rec.revoked === true,
        expires_at: rec.expires_at, claimed: Object.hasOwn(state.claims, decision_id) };
    });
  }
}
