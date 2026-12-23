// Telegram Approval -> Ledger -> Executor (isolated/test scope only).
// Fake callbacks + test Ed25519 keys + temp durable storage in tests.
// No production Telegram, no AI2, no live executor.
import { createHash, verify as cryptoVerify } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export function canonical(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
}
export const sha256 = s => createHash("sha256").update(s).digest("hex");
export const contentHash = command => sha256(canonical(command));
// Length-prefixed encoding: unambiguous, no delimiter collisions.
export function signingPayload(d) {
  const fields = [d.decision_id, d.command_id, d.content_hash, String(d.approver_id), d.scope, d.decision, String(d.expires_at)];
  return Buffer.concat(fields.map(f => { const b = Buffer.from(f); const len = Buffer.alloc(4); len.writeUInt32BE(b.length); return Buffer.concat([len, b]); }));
}
const block = reason => ({ status: "BLOCK", reason });

export class ApprovalLedger {
  constructor(path, { approverIds, publicKey }) {
    this.path = path; this.approverIds = new Set(approverIds.map(String));
    this.publicKey = publicKey; this.queue = Promise.resolve();
  }
  async load() {
    try { return JSON.parse(await readFile(this.path, "utf8")); }
    catch (e) { if (e.code === "ENOENT") return { decisions: {}, callbacks: {}, claims: {}, evidence: [] }; throw e; }
  }
  async save(state) { // atomic replace; durable across restart
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = this.path + ".tmp";
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
    await rename(tmp, this.path);
  }
  locked(fn) { const run = this.queue.then(fn, fn); this.queue = run.catch(() => {}); return run; }

  // callback: {callback_id, sender_id, decision:{...}, signature_b64, command}
  async recordCallback(cb, now = Date.now()) {
    return this.locked(async () => {
      const state = await this.load();
      const fp = sha256(canonical(cb));
      if (state.callbacks[cb.callback_id]) {
        const prev = state.callbacks[cb.callback_id];
        return prev.fingerprint === fp ? { status: "DUPLICATE", decision_id: prev.decision_id } : block("callback_id_reused_different_payload");
      }
      const d = cb.decision || {};
      const fail = async reason => { state.evidence.push({ at: now, kind: "callback_blocked", reason, callback_id: cb.callback_id }); await this.save(state); return block(reason); };
      if (!this.approverIds.has(String(cb.sender_id))) return fail("unauthorized_sender");
      if (String(d.approver_id) !== String(cb.sender_id)) return fail("approver_mismatch");
      if (!["approve", "reject", "revise"].includes(d.decision)) return fail("bad_decision");
      if (now >= d.expires_at) return fail("expired");
      if (d.content_hash !== contentHash(cb.command) || d.command_id !== cb.command?.command_id) return fail("binding_mismatch");
      let ok = false;
      try { ok = cryptoVerify(null, signingPayload(d), this.publicKey, Buffer.from(cb.signature_b64 || "", "base64")); } catch {}
      if (!ok) return fail("bad_signature");
      if (state.decisions[d.decision_id]) return fail("decision_replay");
      state.decisions[d.decision_id] = { ...d, revoked: false, recorded_at: now };
      state.callbacks[cb.callback_id] = { fingerprint: fp, decision_id: d.decision_id };
      state.evidence.push({ at: now, kind: "decision_recorded", decision_id: d.decision_id, callback_id: cb.callback_id });
      await this.save(state);
      return { status: "RECORDED", decision_id: d.decision_id };
    });
  }
  async revoke(decision_id, now = Date.now()) {
    return this.locked(async () => {
      const state = await this.load();
      if (!state.decisions[decision_id]) return block("unknown_decision");
      state.decisions[decision_id].revoked = true;
      state.evidence.push({ at: now, kind: "revoked", decision_id });
      await this.save(state); return { status: "REVOKED" };
    });
  }
  // Executor re-verifies exact binding at handoff; claim is consume-once.
  async claimForExecution({ decision_id, command, scope }, now = Date.now()) {
    return this.locked(async () => {
      const state = await this.load();
      const d = state.decisions[decision_id];
      const fail = async reason => { state.evidence.push({ at: now, kind: "claim_blocked", reason, decision_id }); await this.save(state); return block(reason); };
      if (!d) return fail("no_approval");
      if (d.decision !== "approve") return fail("not_approved");
      if (d.revoked) return fail("revoked");
      if (now >= d.expires_at) return fail("expired");
      if (d.scope !== scope) return fail("scope_mismatch");
      if (d.command_id !== command?.command_id || d.content_hash !== contentHash(command)) return fail("content_changed");
      if (state.claims[decision_id]) return fail("already_claimed");
      state.claims[decision_id] = { claimed_at: now, command_id: d.command_id };
      state.evidence.push({ at: now, kind: "executor_claim", decision_id, command_id: d.command_id });
      await this.save(state);
      return { status: "ALLOW", decision_id, command_id: d.command_id };
    });
  }
}
