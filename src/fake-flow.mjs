// Fake-only Telegram -> Ledger -> Executor flow (offline phase).
//
// FAKE ONLY: updates are plain objects handed in by tests/callers. There is
// no Telegram API/webhook/polling, no network, no wallet, no transaction
// signing, no funding/mainnet and no live executor. The injected `signer`
// simulates an approver device signing the decision (a Telegram tap alone
// is NOT an Ed25519 signature; the production signing path is undecided and
// remains BLOCKED). The injected executor is a fake with an idempotency key.
//
// Flow: presenter creates a pending decision (nonce hash stored, summary
// derived from the stored command) -> fake callback_query update is
// validated (sender/chat/message/nonce/expiry, update replay dedupe) ->
// decision is signed and recorded in ApprovalLedger -> executor claims via
// the ledger (re-verify + consume-once), re-checks revoke/expiry right
// before the effect, runs the fake executor once per decision_id, and
// records DONE / OUTCOME_UNKNOWN. Every boundary fails closed with BLOCK.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { canonical, contentHash, sha256 } from "./approval.mjs";

const SCHEMA_VERSION = 2; // v2: evidence_reserved counter (Mia residual 1)
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RESERVED = new Set(["constructor", "prototype", "__proto__", "toString", "valueOf", "hasOwnProperty"]);
const ACTIONS = new Set(["approve", "reject", "revise"]);
const block = reason => ({ status: "BLOCK", reason });
const isPlain = v => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};
const exactKeys = (v, keys) => isPlain(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const validId = v => typeof v === "string" && ID_RE.test(v) && !RESERVED.has(v);
const validNow = v => Number.isSafeInteger(v) && v >= 0;
const normUserId = v => (Number.isSafeInteger(v) && v > 0 ? String(v)
  : typeof v === "string" && /^[1-9]\d{0,18}$/.test(v) ? v : null);

class FlowError extends Error { constructor(reason) { super(reason); this.reason = reason; } }

// Strict command schema (WYSIWYS): exact allowed keys, strict types. Any
// field not listed here BLOCKs, so nothing decision-relevant can hide from
// the approver summary. amount is a finite positive number, never an
// object/string; recipient/asset/action are id-shaped (no whitespace or
// newline summary spoofing).
const COMMAND_KEYS = ["command_id", "action", "amount", "recipient", "asset"];
export function validFakeCommand(command) {
  if (!isPlain(command)) return false;
  const keys = Object.keys(command);
  if (!keys.every(k => COMMAND_KEYS.includes(k))) return false;
  if (!validId(command.command_id) || !validId(command.action)) return false;
  if (command.amount !== undefined
    && (typeof command.amount !== "number" || !Number.isFinite(command.amount) || command.amount <= 0)) return false;
  if (command.recipient !== undefined && !validId(command.recipient)) return false;
  if (command.asset !== undefined && !validId(command.asset)) return false;
  try { return canonical(command).length <= 16384; } catch { return false; }
}
// Summary renders EVERY command field in fixed order, from the stored
// command only (what the approver sees is what gets signed/executed).
function commandSummary(command, scope, approver_id, expires_at, hash) {
  const parts = [`command_id=${command.command_id}`, `action=${command.action}`];
  if (command.amount !== undefined) parts.push(`amount=${command.amount}`);
  if (command.recipient !== undefined) parts.push(`recipient=${command.recipient}`);
  if (command.asset !== undefined) parts.push(`asset=${command.asset}`);
  parts.push(`scope=${scope}`, `approver_id=${approver_id}`,
    `expires_at=${expires_at}`, `content_hash=${hash}`);
  return parts.join(" ");
}

// Fake executor: effect runs at most once per idempotency key; the same key
// with a different command is a conflict. In-memory only (fake).
export class FakeExecutor {
  constructor() { this.effects = []; this.byKey = new Map(); }
  async execute({ idempotency_key, command } = {}) {
    if (!validId(idempotency_key) || !validFakeCommand(command)) return block("malformed_input");
    let hash; try { hash = contentHash(command); } catch { return block("malformed_input"); }
    const prev = this.byKey.get(idempotency_key);
    if (prev) return prev.hash === hash ? prev.outcome : block("idempotency_conflict");
    const outcome = { status: "DONE", idempotency_key, content_hash: hash };
    this.byKey.set(idempotency_key, { hash, outcome });
    this.effects.push({ idempotency_key, command: structuredClone(command) });
    return outcome;
  }
}

export class FakeApprovalFlow {
  constructor({ ledger, storePath, integrityKey, presenterIds, approverIds, chatIds, scopes,
    signer, executor, maxTtlMs = 300000, maxEvidence = 10000, maxPending = 10000,
    maxUpdates = 100000, clockSkewMs = 5000,
    lockTimeoutMs = 10000, beforeEffect } = {}) {
    if (!ledger || typeof ledger.recordCallback !== "function" || typeof ledger.claimForExecution !== "function")
      throw new TypeError("ledger_required");
    if (typeof storePath !== "string" || !storePath) throw new TypeError("storePath_required");
    const key = Buffer.isBuffer(integrityKey) ? integrityKey
      : typeof integrityKey === "string" ? Buffer.from(integrityKey, "utf8") : null;
    if (!key || key.length < 16) throw new TypeError("integrityKey_min_16_bytes");
    if (!Array.isArray(presenterIds) || !presenterIds.length || !presenterIds.every(validId))
      throw new TypeError("presenterIds_required");
    if (!Array.isArray(approverIds) || !approverIds.length) throw new TypeError("approverIds_required");
    this.approverIds = new Set(approverIds.map(normUserId));
    if (this.approverIds.has(null)) throw new TypeError("bad_approver_id");
    if (!Array.isArray(chatIds) || !chatIds.length || !chatIds.every(c => Number.isSafeInteger(c) && c !== 0))
      throw new TypeError("chatIds_required");
    if (!Array.isArray(scopes) || !scopes.length || !scopes.every(s => typeof s === "string" && ID_RE.test(s)))
      throw new TypeError("scopes_required");
    if (typeof signer !== "function") throw new TypeError("signer_required");
    if (!executor || typeof executor.execute !== "function") throw new TypeError("executor_required");
    if (!Number.isSafeInteger(maxTtlMs) || maxTtlMs <= 0) throw new TypeError("bad_maxTtlMs");
    if (!Number.isSafeInteger(maxEvidence) || maxEvidence <= 0) throw new TypeError("bad_maxEvidence");
    if (!Number.isSafeInteger(maxPending) || maxPending <= 0) throw new TypeError("bad_maxPending");
    if (!Number.isSafeInteger(maxUpdates) || maxUpdates <= 0) throw new TypeError("bad_maxUpdates");
    if (!Number.isSafeInteger(clockSkewMs) || clockSkewMs < 0) throw new TypeError("bad_clockSkewMs");
    if (beforeEffect !== undefined && typeof beforeEffect !== "function") throw new TypeError("bad_beforeEffect");
    Object.assign(this, { ledger, storePath, integrityKey: key, signer, executor,
      presenterIds: new Set(presenterIds), chatIds: new Set(chatIds), scopes: new Set(scopes),
      maxTtlMs, maxEvidence, maxPending, maxUpdates, clockSkewMs, lockTimeoutMs, beforeEffect });
    this.queue = Promise.resolve();
  }

  mac(state) {
    const { mac, ...rest } = state;
    return createHmac("sha256", this.integrityKey).update(canonical(rest)).digest("hex");
  }
  emptyState() {
    return { schema_version: SCHEMA_VERSION, pending: {}, updates: {}, outcomes: {}, evidence: [], evidence_reserved: 0, last_now: 0 };
  }
  async load() {
    let raw;
    try { raw = await readFile(this.storePath, "utf8"); }
    catch (e) { if (e.code === "ENOENT") return this.emptyState(); throw new FlowError("storage_error"); }
    let state;
    try { state = JSON.parse(raw); } catch { throw new FlowError("store_corrupt"); }
    if (!exactKeys(state, ["schema_version", "pending", "updates", "outcomes", "evidence", "evidence_reserved", "last_now", "mac"])
      || state.schema_version !== SCHEMA_VERSION || !isPlain(state.pending) || !isPlain(state.updates)
      || !isPlain(state.outcomes) || !Array.isArray(state.evidence)
      || !Number.isSafeInteger(state.evidence_reserved) || state.evidence_reserved < 0
      || !validNow(state.last_now))
      throw new FlowError("store_unknown_schema");
    if (typeof state.mac !== "string" || !/^[0-9a-f]{64}$/.test(state.mac)) throw new FlowError("store_integrity_failed");
    let expected; try { expected = this.mac(state); } catch { throw new FlowError("store_integrity_failed"); }
    if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(state.mac, "hex")))
      throw new FlowError("store_integrity_failed");
    return state;
  }
  async save(state) {
    await mkdir(dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.tmp.${process.pid}.${randomBytes(8).toString("hex")}`;
    const body = JSON.stringify({ ...state, mac: this.mac(state) });
    let fh;
    try {
      fh = await open(tmp, "wx", 0o600); await fh.writeFile(body); await fh.sync();
      await fh.close(); fh = null; await rename(tmp, this.storePath);
      const dh = await open(dirname(this.storePath), "r");
      try { await dh.sync(); } finally { await dh.close(); }
    } catch {
      if (fh) await fh.close().catch(() => {});
      await unlink(tmp).catch(() => {});
      throw new FlowError("storage_error");
    }
  }
  async acquireLock() {
    await mkdir(dirname(this.storePath), { recursive: true });
    const lockPath = this.storePath + ".lock";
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
        if (e.code !== "EEXIST") throw new FlowError("storage_error");
        if (Date.now() >= deadline) throw new FlowError("lock_timeout");
        await new Promise(r => setTimeout(r, 5 + Math.floor(Math.random() * 10)));
      }
    }
  }
  // Serialized state transaction (queue + inter-process lockfile). External
  // calls (ledger/executor/hooks) happen OUTSIDE this lock so a revoke can
  // land between claim and effect; the ledger claim remains the atomic
  // consume-once gate for the effect itself.
  async transact(fn) {
    const run = this.queue.then(async () => {
      let release;
      try {
        release = await this.acquireLock();
        const state = await this.load();
        const result = await fn(state);
        await this.save(state);
        return result;
      } catch (e) {
        return block(e instanceof FlowError ? e.reason : "internal_error");
      } finally { if (release) await release(); }
    }, async () => block("internal_error"));
    this.queue = run.catch(() => {});
    return run;
  }
  // Hash-chained evidence, bounded and fail-closed at EVERY transition
  // (Mia residual 1): an unreserved append needs a free slot beyond all
  // outstanding reservations; a transition that leaves the store lock for
  // an external call (signer/ledger/claim/executor) first RESERVES its
  // evidence slot inside the transaction, so the outcome entry can always
  // be written afterwards. No path silently drops audit history: when
  // full, the transition BLOCKs evidence_full BEFORE any side effect or
  // consumption. A crash between reserve and append leaks the reservation
  // (capacity shrinks, fail-closed), never an audit gap.
  evidenceRoom(state) { return state.evidence.length + state.evidence_reserved < this.maxEvidence; }
  appendEvidence(state, now, kind, extra = {}, reserved = false) {
    if (reserved) {
      if (state.evidence_reserved <= 0 || state.evidence.length >= this.maxEvidence)
        throw new FlowError("evidence_full");
      state.evidence_reserved--;
    } else if (!this.evidenceRoom(state)) return false;
    const prev = state.evidence.length ? state.evidence[state.evidence.length - 1].hash : "0".repeat(64);
    const entry = { seq: state.evidence.length, at: now, kind, ...extra, prev };
    entry.hash = sha256(canonical(entry));
    state.evidence.push(entry);
    return true;
  }
  clockOk(state, now) {
    if (now < state.last_now - this.clockSkewMs) return false;
    if (now > state.last_now) state.last_now = now;
    return true;
  }

  async createPending(args, now = Date.now()) {
    try {
      if (!validNow(now) || !exactKeys(args, ["presenter_id", "command", "scope", "approver_id", "chat_id", "message_id", "ttl_ms"]))
        return block("malformed_input");
      const { presenter_id, command, scope, chat_id, message_id, ttl_ms } = args;
      const approver = normUserId(args.approver_id);
      if (!this.presenterIds.has(presenter_id)) return block("unauthorized_presenter");
      if (!this.scopes.has(scope)) return block("scope_not_allowed");
      if (!approver || !this.approverIds.has(approver)) return block("unauthorized_approver");
      if (!this.chatIds.has(chat_id) || !Number.isSafeInteger(message_id) || message_id <= 0) return block("chat_not_allowed");
      if (!Number.isSafeInteger(ttl_ms) || ttl_ms <= 0 || ttl_ms > this.maxTtlMs) return block("ttl_not_allowed");
      if (!validFakeCommand(command)) return block("malformed_command");
      const hash = contentHash(command);
      const decision_id = "dec-" + randomBytes(6).toString("hex");
      const nonce = randomBytes(12).toString("hex");
      const expires_at = now + ttl_ms;
      const stored = structuredClone(command);
      const summary = commandSummary(stored, scope, approver, expires_at, hash);
      return await this.transact(state => {
        if (!this.clockOk(state, now)) return block("clock_rollback");
        const active = Object.values(state.pending).filter(x => x.status === "pending" || x.status === "decided").length;
        if (active >= this.maxPending) return block("pending_full");
        if (!this.appendEvidence(state, now, "pending_created", { decision_id })) return block("evidence_full");
        state.pending[decision_id] = { decision_id, command: stored, content_hash: hash, scope,
          approver_id: approver, chat_id, message_id, nonce_hash: sha256(nonce),
          expires_at, status: "pending", created_at: now };
        return { status: "PENDING", decision_id, expires_at, content_hash: hash, summary,
          callback_data: Object.fromEntries([...ACTIONS].map(a => [a, `lv1:${decision_id}:${a}:${nonce}`])) };
      });
    } catch { return block("internal_error"); }
  }

  // Fake Telegram update: {update_id, callback_query:{id, from:{id},
  // message:{chat:{id}, message_id}, data}}. Sender id must be the numeric
  // immutable id (a string id is malformed here, never trusted by name).
  async handleUpdate(update, now = Date.now()) {
    try {
      if (!validNow(now) || !isPlain(update) || !Number.isSafeInteger(update.update_id) || update.update_id < 0)
        return block("malformed_input");
      const cq = update.callback_query;
      if (!isPlain(cq) || !validId(cq.id) || !isPlain(cq.from)
        || !Number.isSafeInteger(cq.from.id) || cq.from.id <= 0
        || !isPlain(cq.message) || !isPlain(cq.message.chat)
        || !Number.isSafeInteger(cq.message.chat.id) || cq.message.chat.id === 0
        || !Number.isSafeInteger(cq.message.message_id) || cq.message.message_id <= 0
        || typeof cq.data !== "string" || cq.data.length > 128) return block("malformed_input");
      const m = /^lv1:([A-Za-z0-9][A-Za-z0-9._:-]{0,127}):(approve|reject|revise):([0-9a-f]{24})$/.exec(cq.data);
      if (!m || RESERVED.has(m[1])) return block("malformed_callback_data");
      const [, decision_id, action, nonce] = m;
      let fingerprint; try { fingerprint = sha256(canonical(update)); } catch { return block("malformed_input"); }

      const phase = await this.transact(state => {
        if (!this.clockOk(state, now)) return block("clock_rollback");
        const seen = Object.hasOwn(state.updates, String(update.update_id)) ? state.updates[String(update.update_id)] : null;
        if (seen) return seen.fingerprint === fingerprint
          ? { status: "DUPLICATE", decision_id: seen.decision_id }
          : block("update_id_reused_different_payload");
        if (Object.keys(state.updates).length >= this.maxUpdates) return block("updates_full");
        // One free slot is required before consuming the update: it pays
        // for either the update_blocked entry or the reserved
        // decision_recorded/blocked entry after the signer/ledger calls.
        if (!this.evidenceRoom(state)) return block("evidence_full");
        state.updates[String(update.update_id)] = { fingerprint, decision_id };
        const fail = reason => { this.appendEvidence(state, now, "update_blocked", { decision_id, reason }); return block(reason); };
        const p = Object.hasOwn(state.pending, decision_id) ? state.pending[decision_id] : null;
        if (!p) return fail("unknown_decision");
        if (p.status !== "pending") return fail("not_pending");
        if (now >= p.expires_at) { p.status = "expired"; return fail("expired"); }
        if (String(cq.from.id) !== p.approver_id || !this.approverIds.has(String(cq.from.id))) return fail("unauthorized_sender");
        if (cq.message.chat.id !== p.chat_id || !this.chatIds.has(cq.message.chat.id)) return fail("chat_mismatch");
        if (cq.message.message_id !== p.message_id) return fail("message_mismatch");
        if (!timingSafeEqual(Buffer.from(sha256(nonce), "hex"), Buffer.from(p.nonce_hash, "hex"))) return fail("bad_nonce");
        state.evidence_reserved++; // slot for the post-signer outcome entry
        return { status: "READY", pending: structuredClone(p), action };
      });
      if (phase.status !== "READY") return phase;
      const p = phase.pending;
      const decision = { decision_id, command_id: p.command.command_id, content_hash: p.content_hash,
        approver_id: p.approver_id, scope: p.scope, decision: action, expires_at: p.expires_at };
      let signature_b64;
      try { signature_b64 = await this.signer(structuredClone(decision)); }
      catch {
        return await this.transact(state => {
          this.appendEvidence(state, now, "decision_blocked", { decision_id, reason: "signer_error" }, true);
          return block("signer_error");
        });
      }
      let recorded;
      try {
        recorded = await this.ledger.recordCallback(
          { callback_id: cq.id, sender_id: cq.from.id, decision, signature_b64, command: p.command }, now);
      } catch {
        return await this.transact(state => {
          this.appendEvidence(state, now, "decision_blocked", { decision_id, reason: "ledger_error" }, true);
          return block("ledger_error");
        });
      }
      return await this.transact(state => {
        const cur = Object.hasOwn(state.pending, decision_id) ? state.pending[decision_id] : null;
        if (recorded.status === "RECORDED" || recorded.status === "DUPLICATE") {
          if (cur && cur.status === "pending") cur.status = "decided";
          this.appendEvidence(state, now, "decision_recorded", { decision_id, decision: action }, true);
          return { status: recorded.status, decision_id, decision: action };
        }
        this.appendEvidence(state, now, "decision_blocked", { decision_id, reason: recorded.reason || "ledger_block" }, true);
        return block(recorded.reason || "ledger_block");
      });
    } catch { return block("internal_error"); }
  }

  async revoke(decision_id, now = Date.now()) {
    try {
      if (!validNow(now) || !validId(decision_id)) return block("malformed_input");
      const marked = await this.transact(state => {
        if (!this.clockOk(state, now)) return block("clock_rollback");
        const p = Object.hasOwn(state.pending, decision_id) ? state.pending[decision_id] : null;
        if (!p) return block("unknown_decision");
        const outcome = Object.hasOwn(state.outcomes, decision_id) ? state.outcomes[decision_id] : null;
        if (outcome?.status === "DONE") return block("already_done");
        if (outcome?.status === "OUTCOME_UNKNOWN") return block("outcome_unknown");
        if (outcome?.status === "BLOCKED_FINAL") return block("blocked_final");
        if (p.status === "revoked") return block("already_revoked");
        if (!this.evidenceRoom(state)) return block("evidence_full");
        p.status = "revoked";
        this.appendEvidence(state, now, "revoked", { decision_id });
        return { status: "REVOKED", decision_id };
      });
      if (marked.status !== "REVOKED") return marked;
      // Ledger revoke blocks any later claim; unknown_decision there just
      // means the tap had not been recorded yet (flow mark already blocks).
      try { await this.ledger.revoke(decision_id, now); }
      catch { return block("ledger_revoke_failed"); } // flow mark already blocks execute
      return marked;
    } catch { return block("internal_error"); }
  }

  async executeApproved(args, now = Date.now()) {
    try {
      if (!validNow(now) || !exactKeys(args, ["decision_id", "command", "scope"])) return block("malformed_input");
      const { decision_id, command, scope } = args;
      if (!validId(decision_id) || !this.scopes.has(scope) || !isPlain(command)) return block("malformed_input");
      const pre = await this.transact(state => {
        if (!this.clockOk(state, now)) return block("clock_rollback");
        const outcome = Object.hasOwn(state.outcomes, decision_id) ? state.outcomes[decision_id] : null;
        if (outcome?.status === "DONE") return block("already_done");
        if (outcome?.status === "OUTCOME_UNKNOWN") return block("outcome_unknown");
        if (outcome?.status === "BLOCKED_FINAL") return block("blocked_final");
        const p = Object.hasOwn(state.pending, decision_id) ? state.pending[decision_id] : null;
        if (!p) return block("unknown_decision");
        if (p.status === "revoked") return block("revoked");
        if (p.status !== "decided") return block("not_decided");
        if (p.scope !== scope) return block("scope_mismatch");
        let hash; try { hash = contentHash(command); } catch { return block("malformed_command"); }
        if (hash !== p.content_hash || command.command_id !== p.command.command_id) return block("content_changed");
        if (!this.evidenceRoom(state)) return block("evidence_full");
        state.evidence_reserved++; // slot for claim_blocked / outcome entry
        return { status: "READY", pending: structuredClone(p) };
      });
      if (pre.status !== "READY") return pre;
      // Claim consumed (or possibly consumed, on a throw). Anything
      // uncertain from here is OUTCOME_UNKNOWN or BLOCKED_FINAL, never a
      // blind retry and never a decision stuck without a reconcile path
      // (Mia residual 2). The outcome entry uses the reserved slot.
      const finish = (outcomeStatus, result, kind) => this.transact(state => {
        state.outcomes[decision_id] = { status: outcomeStatus, at: now };
        this.appendEvidence(state, now, kind, { decision_id }, true);
        return result;
      });
      const unknown = () => finish("OUTCOME_UNKNOWN", { status: "OUTCOME_UNKNOWN", decision_id }, "outcome_unknown");
      let claim;
      try {
        claim = await this.ledger.claimForExecution(
          { decision_id, command: pre.pending.command, scope }, now);
      } catch { return await unknown(); } // claim may have landed
      if (claim.status !== "ALLOW") {
        // already_claimed with no recorded outcome = a previous attempt
        // crashed after consuming the claim: surface OUTCOME_UNKNOWN so
        // manual reconcileOutcome is reachable instead of wedging.
        if (claim.reason === "already_claimed") return await unknown();
        await this.transact(state => {
          this.appendEvidence(state, now, "claim_blocked", { decision_id, reason: claim.reason }, true);
          return claim;
        });
        return block(claim.reason || "claim_blocked");
      }
      try { if (this.beforeEffect) await this.beforeEffect({ decision_id }); }
      catch { return await unknown(); }
      let status;
      try { status = await this.ledger.decisionStatus(decision_id); }
      catch { return await unknown(); }
      if (status.status !== "OK") {
        // Transient/uncertain ledger read after claim: outcome unknown,
        // reconcile manually. A definitive not-authorized read is final.
        if (["storage_error", "lock_timeout", "internal_error"].includes(status.reason)) return await unknown();
        return await finish("BLOCKED_FINAL", block("not_authorized_at_effect"), "blocked_at_effect");
      }
      if (status.revoked || status.decision !== "approve" || now >= status.expires_at)
        return await finish("BLOCKED_FINAL", block(status.revoked ? "revoked_after_claim" : "not_authorized_at_effect"), "blocked_at_effect");
      let outcome;
      try {
        outcome = await this.executor.execute({ idempotency_key: decision_id, command: structuredClone(pre.pending.command), scope });
      } catch { return await unknown(); }
      if (!outcome || outcome.status !== "DONE") return await unknown();
      return await finish("DONE", { status: "DONE", decision_id, outcome }, "executed");
    } catch { return block("internal_error"); }
  }

  // Manual reconciliation only: an OUTCOME_UNKNOWN is never auto-retried.
  async reconcileOutcome(decision_id, verdict, now = Date.now()) {
    try {
      if (!validNow(now) || !validId(decision_id) || !["done", "not_done"].includes(verdict))
        return block("malformed_input");
      return await this.transact(state => {
        if (!this.clockOk(state, now)) return block("clock_rollback");
        const outcome = Object.hasOwn(state.outcomes, decision_id) ? state.outcomes[decision_id] : null;
        if (!outcome || outcome.status !== "OUTCOME_UNKNOWN") return block("not_outcome_unknown");
        if (!this.evidenceRoom(state)) return block("evidence_full");
        outcome.status = verdict === "done" ? "DONE" : "BLOCKED_FINAL";
        outcome.reconciled_at = now;
        this.appendEvidence(state, now, "outcome_reconciled", { decision_id, verdict });
        return { status: outcome.status, decision_id };
      });
    } catch { return block("internal_error"); }
  }

  async verifyEvidence() {
    try {
      return await this.transact(state => {
        let prev = "0".repeat(64);
        for (let i = 0; i < state.evidence.length; i++) {
          const e = state.evidence[i];
          const { hash, ...rest } = e;
          if (e.seq !== i || e.prev !== prev || sha256(canonical(rest)) !== hash) return block("evidence_chain_broken");
          prev = hash;
        }
        return { status: "OK", entries: state.evidence.length };
      });
    } catch { return block("internal_error"); }
  }
}
