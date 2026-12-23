# Telegram Approval → Ledger → Executor (isolated)

Issue #3. Fake callbacks, test Ed25519 keys, temp durable storage only.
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

## Limits
- Single-process mutex + atomic file replace; multi-process production
  needs a transactional store with unique constraints (documented, not
  claimed here).
- Production approver identity must come from verified Telegram sender id
  + real ledger signing key; test keys only here.
- External Telegram checks: SKIP (no production Telegram used).
