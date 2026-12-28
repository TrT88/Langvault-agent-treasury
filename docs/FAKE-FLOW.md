# Telegram → Ledger → Executor — FAKE-ONLY offline flow

Sếp approval 28/12/2026: fake-only offline implementation, stop for
approval before any trial run. This branch builds on the PR #4
approval-core prototype (`28d24ee0`, [BE6] PASS scoped) and wires the
missing B4 boundaries with fakes only.

**Hard boundary:** no Telegram API/webhook/polling, no network, no
production callback, no wallet, no transaction signing, no funding, no
mainnet, no live executor, no AI1/AI2, no merge/deploy. External Telegram
checks are SKIP, explicitly.

## What is implemented (`src/fake-flow.mjs`, `test/fake-flow.test.mjs`)
- **Presenter → pending registry:** only allowlisted presenter ids, scopes
  (machine-checkable allowlist), approver, chat; TTL bounded by `maxTtlMs`;
  command must carry `command_id` + `action`; reserved ids
  (`constructor`/`__proto__`/…) rejected. The approver-facing summary is
  derived from the stored command (WYSIWYS), and `callback_data` is
  `lv1:<decision_id>:<action>:<nonce>` with only `sha256(nonce)` stored.
- **Fake Telegram intake:** plain-object `callback_query` updates only.
  Numeric immutable `from.id` required (string id = malformed), chat +
  message binding, constant-time nonce check, expiry, `update_id` replay
  dedupe (same payload = DUPLICATE, different payload = BLOCK), malformed
  input = BLOCK without throwing.
- **Proof:** the injected `signer` simulates an approver device signing
  the decision; the ledger verifies Ed25519 at intake and re-verifies at
  claim. Signing payload now carries the domain tag
  `langvault-approval-v1` (cross-domain signatures BLOCK). A Telegram tap
  alone is **not** a signature — the production signing path is still
  undecided and BLOCKED.
- **Ledger:** unchanged PR #4 core (HMAC state, O_EXCL lock, strict
  schema, consume-once claim) plus a read-only `decisionStatus` for the
  pre-effect re-check.
- **Fake executor:** idempotency key = `decision_id`; same key + same
  command runs the effect once, same key + different command BLOCKs.
  `executeApproved` claims via the ledger, re-checks revoke/expiry
  immediately before the effect (revoke between claim and effect BLOCKs
  with zero effect), then records `DONE`. Executor crash/uncertainty is
  `OUTCOME_UNKNOWN`: never auto-retried, only manual `reconcileOutcome`.
- **Flow store:** durable JSON + HMAC + atomic rename + fsync + lockfile
  (same pattern as the ledger); tamper/corrupt/unknown schema BLOCKs.
  Hash-chained, bounded evidence (`maxEvidence`, fail-closed when full);
  `verifyEvidence()` recomputes the chain. Clock rollback beyond
  `clockSkewMs` BLOCKs. Restart preserves pending, replay protection and
  outcomes.

## Still NOT proven / not claimed
- Production Telegram authenticity (webhook secret, update offset/ack,
  account compromise), real approver signing device + per-approver keys +
  rotation/revocation, presenter authentication beyond an id allowlist.
- Ledger rollback/fork anchor outside the file; multi-host transactional
  store; stale-lock recovery; exactly-once against a real external
  executor (only at-most-one claim + fake idempotency here).
- Any live/provider/wallet behaviour. Mia review + Bé 6 nghiệm thu next;
  merge/deploy/live each need Sếp's separate approval.
