# Telegram Approval → Ledger → Executor — approval-CORE PROTOTYPE (isolated)

Issue #3. This PR is the **approval-core prototype only**: library class +
unit tests. There is **no** Telegram adapter (no authenticated sender-id
intake, no callback handler), **no** server wiring and **no** live
executor/handoff. End-to-end integration is a separate phase after core
review and Sếp approval — it is not added here (review B4).

Fake callbacks, test Ed25519 keys, temp durable storage only.
No production Telegram, no AI2 access/change, no deploy/merge, Gate A
pending, Gate B BLOCKED.

## Reuse / minimal scope
- LangVault had no approval/ledger code (`src/audit.mjs` is a fail-closed
  demo audit log; reused its fail-closed principle, not duplicated).
- AOS approval-binding prototype (aos-ember-be6 PR #6, Rust) supplied the
  binding rules: canonical content hash, length-prefixed signing payload,
  callback fingerprint dedupe, expiry `now >= expires_at`, consume-once.
- New: `src/approval.mjs` + `test/approval.test.mjs` only. No server wiring.

## Contract
`Telegram callback → sender allowlist (numeric id) → Ed25519 verify-proof
→ durable ledger (atomic JSON replace) → executor re-verify + claim once
→ evidence entries`. Any mismatch/expired/revoked/replay = BLOCK.

## Review fixes (BE6 CHƯA PASS, PR #4)
- **B1 integrity at executor boundary:** the decision record stores the
  approver signature; `claimForExecution` re-verifies the Ed25519
  signature, approver allowlist and exact binding before ALLOW. The whole
  stored state (decisions incl. `revoked`, callbacks, claims, evidence)
  is authenticated with HMAC-SHA256 (`integrityKey`, ≥16 bytes, test key
  here). Corrupt JSON, unknown `schema_version`/shape or MAC mismatch
  fail closed with BLOCK and the file is never overwritten. ALLOW is
  returned only after the consume-once claim is durably saved.
- **B2 cross-instance/process concurrency:** in-process queue plus an
  inter-process O_EXCL lockfile (`<ledger>.lock`) around every
  load-modify-save; unique temp filenames (`pid` + random) remove the
  temp-file race. Lock timeout fails closed (BLOCK, never ALLOW).
  Tested with independent instances and with separate node processes
  racing one decision: at most one ALLOW. A crashed lock holder wedges
  the ledger closed until manual lock removal; production still needs a
  transactional store with unique constraints (not claimed here).
- **B3 strict schema:** exact key sets and typed constraints for
  callback/decision/command/claim (id/scope charset+length, lowercase
  hex content hash, safe-integer expiry, strict canonical base64 64-byte
  signature, JSON-only canonical values — NaN/Infinity/undefined/cycles
  rejected). Malformed input returns BLOCK; public methods never throw.
- **B4 naming/scope:** kept and labelled as approval-core prototype (see
  top). No production Telegram/AI2/live executor added.
- BLOCK produces no executor side effect: proven with a fake executor
  spy in tests; there is still no real executor adapter.

## Limits
- File lock + atomic replace is single-host only; multi-host/production
  needs a transactional store with unique constraints (documented, not
  claimed here).
- Production approver identity must come from verified Telegram sender id
  + real ledger signing/integrity keys; test keys only here.
- External Telegram checks: SKIP (no production Telegram used).
