# LangVault threat model (Gate A/E, demo scope)

Status: demo only. No live agent, no funds, no signatures, no mainnet
writes. Live writes are disabled by default
(`LANGVAULT_LIVE_WRITES_ENABLED=false`) and no live write routes exist.

## Assets
Owner wallet keys/seed (never held by LangVault), partner API key
(backend env only), future grant tokens, agent balances, policy
integrity, audit trail, recipient/amount metadata.

## Trust boundaries
Browser → LangVault backend → NEAR Intents Agent API / wallet provider.
The local policy check is UX/preflight only. The security boundary for
live money is the owner-signed provider policy, verified by read-back
(`status: APPLIED` and `provider_policy_synced: true`).

## Risks and mitigations
- Backend compromise: partner key alone cannot move funds; a grant is
  also required. Keep key in host secret store, rotate on suspicion,
  least-privilege policy, freeze first. Residual risk remains until
  Gate B/C verification.
- Malicious agent requests: provider policy caps actions, assets,
  destinations, budgets, rate, schedule, timelock, owner approval.
  Local checks explain, provider enforces.
- Replay / uncertain outcome: future writes must use a stable
  idempotency key stored before sending; on timeout, query provider
  state before any retry; never blindly resubmit.
- Policy drift: show exact policy preview before signing, check
  `expected_revision`, read back applied policy and sync flag, fail
  closed with `policy_not_ready` semantics.
- DOM injection: frontend builds nodes with `textContent`; no
  `innerHTML` interpolation of dynamic values (grep-verified).
- State-changing routes: the server binds loopback (`127.0.0.1`) by
  default — that bind, not the client-supplied Host header, is the
  local-only boundary (Host check kept only as DNS-rebinding
  defense-in-depth; neither is authentication). Binding a non-loopback
  address via `LANGVAULT_BIND_HOST` is an explicit operator choice:
  behind a reverse proxy, loopback bind only limits direct access to
  this process and does not authenticate proxied users. 16 KiB body
  limit, strict schema, rate limit, no CORS allowance. Authentication,
  authorization and CSRF protection are REQUIRED before any public
  exposure; the demo freeze endpoint has no auth boundary and must
  not be exposed publicly.
- Audit failure: payment checks and freeze/unfreeze write the demo
  audit record before applying any state change; if the write fails
  the API returns a generic 500 and applies nothing (fail closed,
  tested in `test/server.test.mjs`). The log is a local demo record,
  not tamper-proof and not a provider audit trail.
- Daily-cap evasion in demo: allowed demo checks increment counted
  spend; cumulative/boundary/repeat tests cover this.
- Provider/API unavailability: fail closed, label state unconfirmed,
  do not present local approval as submission or completion.
- Freeze: demo freeze is in-memory and non-authoritative. Live freeze
  must be owner-signed (`agent_freeze`), confirmed by provider
  read-back with timestamp. Docs note freeze has no cooldown, while
  unfreeze and ordinary policy changes have 10-minute cooldowns.

## Out of scope for now
Native NEAR/EVM/Solana key methods (not enabled in target policy),
multi-tenant hosting, custody, and any guarantee about provider
internals beyond official docs. Items marked unverified in
PROVIDER-POLICY-MAPPING.md must be confirmed in Gates B-D.
