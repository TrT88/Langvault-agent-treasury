# Provider policy mapping

Verified against official NEAR Intents docs on 2026-12-22:
- https://docs.near-intents.org/integration/agent-api/policies-and-limits
- https://docs.near-intents.org/integration/agent-api/sdk
- https://docs.near-intents.org/integration/agent-api/authentication

The local demo controls are preflight/UX only. Live enforcement is by
the Agent API and wallet provider under the owner-signed policy.

| LangVault demo control | Provider equivalent | Enforced by | Status |
|---|---|---|---|
| Per-payment USD cap | `limits.per_transaction` per asset (atomic units); no direct per-payment USD field documented | Wallet provider (API also counts windows) | Mapping needs asset choice; unverified live |
| Daily USD cap | `budget.daily_usd` (also weekly/monthly), fixed periods from activation | Agent API | Documented; unverified live |
| Allowed recipients | `destinations: {mode:"only", list:[...]}`; transfer entries need `confidential:true` | Agent API | Documented; unverified live |
| Freeze toggle (demo, in-memory) | Owner-signed `agent_freeze` / `agent_unfreeze`; freeze no cooldown, unfreeze 10-min cooldown | API + wallet provider | Documented; demo freeze is NOT authoritative |
| Confidential balance flag | `confidential:true` required in newly signed policies | API + provider | Documented; unverified live |
| Actions allowed | `actions`: swap/transfer/withdraw/limit_order | Wallet provider, API pre-checks | Documented |
| Assets allowed | `assets`: `"any"` or exact asset_id list | Wallet provider | Documented |
| Rate limit | `max_actions_per_hour` | Provider + API counting | Documented |
| Schedule / timelock / owner approval | `schedule`, `timelock_ms`, `owner_approval` | API (schedule/timelock), provider (approval) | Documented |
| Policy in force | Read policy: `status: APPLIED` and `provider_policy_synced:true`; otherwise `policy_not_ready` | Provider read-back | Documented; Gate C must verify |
| Idempotency | Stable `Idempotency-Key` per write; replay same key/body; query status on uncertainty | Agent API / SDK | Documented; not implemented (no writes yet) |

## Privacy: what is and is not claimed
- Claimed (target design, documented): with `confidential:true`, the
  agent uses confidential balances/actions on NEAR Intents instead of
  a public hot wallet for every payment.
- Not claimed: that "only the owner sees" everything, that amounts or
  recipients are invisible to the provider, or that no metadata
  exists. The backend, Agent API and wallet provider necessarily
  process requests; on-chain settlement, deposit/withdrawal edges,
  timing, IP/account metadata and the owner's own audit log may be
  visible to relevant parties. Exact visibility must be verified
  against provider docs and the Gate D proof before stronger claims.
- LangVault audit log is local demo evidence, not a privacy proof.

## Assumptions still to verify (Gates B-D)
Exact asset_id and atomic-unit conversion for the chosen asset,
per-payment cap expression, destination entry format for the chosen
recipient type, grant issuance flow, freeze read-back fields, and
confidential transfer visibility. No live claim is made until then.
