# LangVault

**Private payment assistant for AI agent teams, built on NEAR confidential intents.**

BNB Privacy Hackathon · NEAR Intents track · Owner account: `nearformia.near`

![LangVault logo](public/logo.svg)

## Problem

AI agent teams need to pay people: collaborators, freelancers, tool providers,
other agents. Today that means either a human approves every small payment, or
an agent holds a hot wallet with no limits and every amount and recipient is
public on-chain. Payroll and team budgets are exactly the data a team does not
want the whole internet to read, and an unlimited agent wallet is exactly what
no owner should hand out.

## Solution

LangVault gives each agent its own account on NEAR Intents with a spending
policy the owner signs **once**:

- per-payment cap and daily cap (USD),
- an allowed-recipient list,
- a freeze switch the owner can flip at any time,
- a confidential balance, intended to keep balances confidential rather than public (limits below).

Inside those rules the agent pays on its own — no owner signature per payment,
no public payroll. Outside those rules the payment is blocked before it runs.
The owner keeps control; the agent keeps moving; public on-chain payroll is avoided by design (see privacy limits below).

## How NEAR confidential intents are used

LangVault is built on the [NEAR Intents Agent API](https://docs.near-intents.org/)
and its official TypeScript SDK
[`@near-intents-agent-api/sdk`](https://www.npmjs.com/package/@near-intents-agent-api/sdk):

- **Backend** authenticates with a partner API key (`X-API-Key`) and prepares
  owner actions. The key never reaches the browser.
- **Owner** (`nearformia.near`) signs the agent-creation intent and the
  spending policy in their wallet, once per change. The backend never holds
  the owner's keys.
- **Agent** acts with a grant token and can only swap, transfer, or withdraw
  inside the signed policy. The policy sets `confidential: true`, so the
  agent's account is its confidential balance on NEAR Intents.
- **Freeze** is an owner-signed policy update that stops all agent actions.

The Agent API beta is **mainnet-only with real funds**, so LangVault is
developed against a dedicated owner account and tested with small amounts.

## Architecture

```
Browser dashboard (public/)
        │  JSON over /api/*
        ▼
Node 24 backend (server.mjs)
        ├── src/policy.mjs   policy checks (caps, recipients, freeze)
        ├── src/store.mjs    demo state (sample data, clearly labelled)
        └── src/near.mjs     NEAR Intents SDK layer (backend only,
                             partner key from environment)
                                  │
                                  ▼
                     api.agentsonintents.com
```

The dashboard shows the owner, each agent with its policy, a payment-request
form that checks a payment against the policy (allowed vs blocked, with
reasons), a freeze/unfreeze toggle, an activity log, and the NEAR connection
status.

## Feature evidence

| Feature | State | Evidence |
|---|---|---|
| Dashboard + demo agents/policies | Implemented (demo data) | `public/`, `src/store.mjs` |
| Local policy preflight + cumulative demo accounting | Implemented, simulated | `src/policy.mjs`, `npm test` |
| DOM-injection-safe rendering | Implemented | no `innerHTML` in `public/app.js` (grep) |
| Demo audit log (append-only JSONL, git-ignored `data/`; write failure fails closed — action not applied, HTTP 500) | Implemented (local demo) | `src/audit.mjs`, `test/server.test.mjs` |
| Local-only demo server (binds `127.0.0.1` by default; Host header is not auth) | Implemented | `server.mjs`, `test/server.test.mjs` |
| Live-write kill switch, default off | Implemented | `LANGVAULT_LIVE_WRITES_ENABLED=false` |
| Partner-key read-only whoami check | Implemented; verified by owner setup | `src/near.mjs`, `/api/health` |
| Provider-enforced policy | Not implemented | Gate C, owner signature + read-back |
| Live agent, funding, payment, freeze | Not implemented | Gates C-D, owner approval required |
| Privacy of confidential actions | Documented design, not verified live | `docs/PROVIDER-POLICY-MAPPING.md` |

## Privacy limits

LangVault does not claim that only the owner can see payment data.
The backend and NEAR Intents provider process requests, and deposit/
withdrawal edges, timing and account metadata may be visible to
relevant parties. See `docs/PROVIDER-POLICY-MAPPING.md` and
`docs/THREAT-MODEL.md`. Stronger claims wait for Gate D evidence.

## Current status

Skeleton + policy demo. The app runs with clearly labelled **sample data**:
no live agent exists yet, and no payment is submitted to NEAR. The only live
Agent API call wired up is the read-only `whoami` connection check, enabled
when a partner key is present in the backend environment.

Next steps, in order:

1. Owner signs the `agent_create` intent with the LangVault policy
   (confidential balance, caps, allowed recipients).
2. Fund the agent with a small amount.
3. Run one real low-value payment and one over-limit payment that must be
   blocked, and record both in the activity log.
4. Record the demo video and publish the launch post.

## Setup

Requires Node.js 24+.

```sh
npm install
cp .env.example .env   # then put your partner API key in .env
npm start              # http://localhost:4173
```

Without a key the app still runs in demo mode; `/api/health` reports the
NEAR connection as not configured instead of failing.

Run the tests:

```sh
npm test
```

The external-interface loopback check needs a non-loopback IPv4 interface:
when one exists the test output names the address it probed; when none
exists that test reports an explicit SKIP and external reachability was
not verified in that environment.

## Deploy

Any host that runs Node.js 24+ works; there is no build step.

- Install: `npm install --omit=dev`
- Start: `npm start` (runs `node server.mjs`)
- Environment variables:
  - `NEAR_INTENTS_AGENT_API_KEY` — partner API key from
    [partners.near-intents.org](https://partners.near-intents.org/).
    Backend only; set it in the host's secret store, never in the repo or
    the browser. Without it the app runs in demo mode and `/api/health`
    reports the NEAR connection as not configured.
  - `PORT` — optional, defaults to `4173`. Most hosts inject this.
- Health check: `GET /api/health`.
- No database is required for the current skeleton; demo state is in memory
  and resets on restart.

## Demo flow

1. Open the dashboard. Two demo agents are shown with their policies; the
   Ops Agent starts frozen.
2. In **New payment request**, send **$12 to alice.near** with the Payroll
   Agent — allowed by policy.
3. Send **$40 to alice.near** — blocked by the $25 per-payment cap, with the
   reason shown and logged.
4. Send **$5 to mallory.near** — blocked: not on the allowed list.
5. Freeze the Payroll Agent and retry — everything is blocked until the
   owner unfreezes it.

## Security notes

- The partner API key lives only in the backend environment
  (`NEAR_INTENTS_AGENT_API_KEY`). It is never committed, never sent to the
  browser, and never logged. `.env` is git-ignored; `.env.example` holds a
  placeholder only.
- The key alone cannot move funds. Moving an agent's funds also needs a
  grant the owner signed, and the signed policy caps what any grant may do.
- The owner signs policy changes and freezes in their own wallet; LangVault
  never holds owner keys or seed phrases.
- Mainnet beta, real funds: dedicated owner account, small test amounts,
  freeze first if anything looks wrong.

## Roadmap

- [x] Dashboard skeleton with policy checks, freeze, activity log (demo data)
- [x] NEAR Intents SDK layer with read-only connection check
- [ ] Owner-signed agent creation with confidential policy
- [ ] Small-amount funding and first live payment + blocked over-limit payment
- [ ] Vietnamese command input ("trả cho Alice 12 đô") parsed into payment requests
- [ ] Multi-agent budgets: split group funds across agent teams
- [ ] Demo video, launch post, hackathon submission
