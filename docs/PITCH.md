# LangVault — pitch draft

> **DRAFT.** Awaiting review and ideas from the project owner and a second AI
> reviewer before anything is recorded or posted. Nothing here is final, and
> no live payment has been made yet — the demo flow below is the target
> script once the first real agent is funded with a small amount.

BNB Privacy Hackathon · NEAR Intents track ("Confidential agents, DeFi and
payments") · Owner: `nearformia.near`

## 60-second pitch script (outline)

- **0:00–0:10 — Hook.** "AI agents can write code, run shops, and manage
  teams. The moment they need to pay someone, we hand them a hot wallet with
  no limits — and publish our payroll to the whole internet."
- **0:10–0:25 — Problem.** Agent teams need to pay collaborators,
  freelancers, and tool providers. Human approval on every small payment
  kills the automation; an unlimited agent wallet kills the safety; public
  amounts and recipients kill the privacy.
- **0:25–0:40 — Solution.** "LangVault: the owner signs a spending policy
  once — per-payment cap, daily cap, allowed recipients, freeze switch.
  Inside the rules, the agent pays on its own from a confidential balance on
  NEAR Intents. Outside the rules, the payment is blocked before it runs."
- **0:40–0:55 — Proof.** Show the demo flow live (below): one payment
  allowed, one over-limit payment blocked with the reason, one freeze.
  "No owner signature per payment. No public payroll. Owner keeps control."
- **0:55–1:00 — Close.** "LangVault — private payroll for agent teams,
  built on NEAR confidential intents."

## Demo flow (target, ~90 seconds on screen)

1. Open the dashboard: owner `nearformia.near`, agent with its signed policy
   (caps, recipient list, confidential balance).
2. **Allowed payment:** agent pays a small amount (e.g. $1) to an allowed
   recipient. Show it land in the activity log; note the confidential-balance design and its documented limits; do not claim invisibility to the provider.
3. **Blocked over-limit payment:** agent attempts a payment above the
   per-payment cap. LangVault blocks it before execution and shows the
   reason. Repeat with a recipient who is not on the allowed list.
4. **Freeze:** owner flips the freeze switch; the next payment attempt is
   blocked. Unfreeze to restore.
5. Close on the activity log: every attempt, allowed or blocked, is recorded in the owner audit trail.

Until the live agent exists, the same flow runs in clearly labelled demo
mode with sample data (see README "Demo flow").

## Judging criteria mapping (NEAR Intents track)

- **Originality.** Not another wallet or swap UI: LangVault is a policy
  layer for agent payroll — owner-signed spending rules plus confidential
  balances, aimed at the moment agent teams start paying people. The
  blocked-payment and freeze moments are the product, not an afterthought.
- **Real-world applicability / clear target user.** Small teams running AI
  agents that pay freelancers, collaborators, and API/tool providers.
  Target user: the team owner who wants automation without an unlimited hot
  wallet or public payroll. Vietnamese command input is on the roadmap for
  local teams.
- **Production readiness.** Official NEAR Intents Agent SDK, backend-only
  partner key, owner keys never leave the owner's wallet, policy checks covered by tests (10/10 after Gate A), deploy note in README (Node 24, env vars, health
  check), dedicated owner account and small-amount testing because the
  Agent API beta is mainnet-only.

## X post draft

> AI agents can do the work — but paying people means an unlimited hot
> wallet and public payroll. 🔐
>
> LangVault fixes that: the owner signs a spending policy once (caps,
> allowed recipients, freeze switch), and the agent pays privately from a
> confidential balance on @NEARProtocol Intents. Over the limit? Blocked
> before it runs.
>
> Built for the BNB Privacy Hackathon. Demo below 👇
> [demo video link] [repo link]

Draft only — post after the demo video exists and the owner approves the
final wording.
