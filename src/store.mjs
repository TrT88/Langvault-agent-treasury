// In-memory demo store.
//
// Everything here is SAMPLE DATA for the hackathon skeleton. No live
// agent exists yet: creating one needs the owner (nearformia.near) to
// sign an agent_create intent, which is a later step. The UI labels
// this data as demo wherever it appears.

export const OWNER_ACCOUNT = "nearformia.near";

const state = {
  owner: { account: OWNER_ACCOUNT, network: "mainnet" },
  agents: [
    {
      id: "demo-agent-1",
      name: "Payroll Agent (demo)",
      role: "Pays collaborators for completed tasks",
      status: "demo",
      policyRevision: 1,
      balanceUsd: 42.5,
      spentTodayUsd: 12,
      policy: {
        frozen: false,
        perPaymentCapUsd: 25,
        dailyCapUsd: 60,
        allowedRecipients: ["alice.near", "bob.near", "carol.near"],
        confidential: true,
      },
    },
    {
      id: "demo-agent-2",
      name: "Ops Agent (demo)",
      role: "Pays for tools and subscriptions",
      status: "demo",
      policyRevision: 1,
      balanceUsd: 18.2,
      spentTodayUsd: 0,
      policy: {
        frozen: true,
        perPaymentCapUsd: 10,
        dailyCapUsd: 30,
        allowedRecipients: ["tools.near"],
        confidential: true,
      },
    },
  ],
  activity: [
    {
      id: "demo-act-3",
      at: "2026-12-22T09:40:00Z",
      agentId: "demo-agent-1",
      type: "payment_blocked",
      summary: "Blocked $40 to alice.near — over the $25 per-payment cap (demo)",
    },
    {
      id: "demo-act-2",
      at: "2026-12-22T09:15:00Z",
      agentId: "demo-agent-1",
      type: "payment_allowed",
      summary: "Allowed $12 to bob.near for a completed design task (demo)",
    },
    {
      id: "demo-act-1",
      at: "2026-12-22T08:50:00Z",
      agentId: "demo-agent-2",
      type: "policy_frozen",
      summary: "Owner froze Ops Agent (demo)",
    },
  ],
};

export function getState() {
  return state;
}

export function getAgent(id) {
  return state.agents.find((a) => a.id === id) ?? null;
}

export function recordActivity(entry) {
  const item = {
    id: `act-${Date.now()}`,
    at: new Date().toISOString(),
    ...entry,
  };
  state.activity.unshift(item);
  return item;
}

// Demo accounting: an allowed local check counts toward today's demo
// total so repeated requests cannot evade the cumulative cap. This is
// not a payment and does not move funds.
export function applyAllowedDemoCheck(agent, amountUsd) {
  agent.spentTodayUsd = Math.round((agent.spentTodayUsd + amountUsd) * 1e6) / 1e6;
  return agent.spentTodayUsd;
}
