# LangVault — policy presets for the first real agent

> **DRAFT for owner decision.** No agent has been created, nothing has been
> signed, and no money has moved. The owner picks one preset (or edits the
> numbers), fills in the recipient list, and only then do we prepare the
> signing payload. The Agent API beta is mainnet-only with real funds, so
> the first agent is funded with a small amount regardless of preset.

All presets share: confidential balance on, freeze switch available to the
owner at any time, every attempt (allowed or blocked) written to the
activity log.

## Preset A — Conservative (first live test)

- Per-payment cap: **$2**
- Daily cap: **$5**
- Allowed recipients: `<recipient-1.near>` only (one account the owner
  controls, so the test payment comes back)
- Suggested funding: **$5**
- Fits: proving the full loop — one allowed payment, one blocked
  over-limit payment, one freeze — with almost no money at risk.

## Preset B — Balanced (small team payroll)

- Per-payment cap: **$25**
- Daily cap: **$50**
- Allowed recipients: `<collaborator-1.near>`, `<collaborator-2.near>`,
  `<tool-provider.near>` (owner replaces with real accounts)
- Suggested funding: **$50**
- Fits: paying a few collaborators or tool bills without owner approval
  per payment, while a compromised agent can lose at most the daily cap
  before the owner freezes it.

## Preset C — Demo-friendly (video recording)

- Per-payment cap: **$10**
- Daily cap: **$20**
- Allowed recipients: `<demo-recipient.near>` (owner-controlled), plus the
  demo deliberately attempts one payment to an unlisted account to show the
  block
- Suggested funding: **$10**
- Fits: recording the pitch demo — allowed payment, over-limit block,
  unlisted-recipient block, and freeze all visible in one take, with round
  numbers that read well on screen.

## Owner-signing steps (later, after the owner picks a preset)

1. Owner confirms: preset, exact caps, exact recipient list, funding amount.
2. Backend prepares the `agent_create` intent with the chosen policy
   (confidential balance, caps, allowed recipients) via the NEAR Intents
   Agent API. Nothing is signed by the backend.
3. Owner reviews the policy summary in the dashboard — caps, recipients,
   confidential balance — and checks it matches the chosen preset.
4. Owner signs the intent in their own wallet (`nearformia.near`, e.g.
   Meteor Wallet). Seed phrase and keys never leave the wallet; LangVault
   never sees them.
5. Backend submits the signed intent and shows the created agent in the
   dashboard with its policy and deposit address.
6. Owner funds the agent with the small agreed amount from their wallet.
7. Run the verification sequence: one allowed low-value payment, one
   over-limit payment that must be blocked, freeze and retry. Record all
   three in the activity log before recording the demo video.

Policy changes and freezes after creation follow the same pattern: backend
prepares, owner reviews and signs in their wallet, backend submits.
