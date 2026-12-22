// NEAR Intents Agent API integration layer (backend only).
//
// The partner API key is read from the environment and never leaves
// this server: it is not sent to the browser, not logged, and not
// stored in the repo. Without a key the app still runs in demo mode
// and the health route reports "not configured" instead of failing.
//
// This skeleton performs NO writes against the Agent API: no agent
// creation, no funding, no payments. The only live call is the
// read-only whoami check. The Agent API beta is mainnet-only with
// real funds, so write steps wait for explicit owner approval.

let client = null;
let clientError = null;

function apiKey() {
  return (
    process.env.NEAR_INTENTS_AGENT_API_KEY ||
    process.env.NEAR_INTENTS_API_KEY ||
    null
  );
}

export function nearConfigured() {
  return Boolean(apiKey());
}

async function getClient() {
  if (client || clientError) return client;
  try {
    const { createAgentApi } = await import("@near-intents-agent-api/sdk");
    client = createAgentApi({ apiKey: apiKey() });
  } catch (err) {
    clientError = err;
  }
  return client;
}

export async function nearHealth() {
  if (!nearConfigured()) {
    return {
      configured: false,
      ok: false,
      mode: "demo",
      detail:
        "No partner API key in environment. Running in demo mode with sample data.",
    };
  }
  const api = await getClient();
  if (!api) {
    return {
      configured: true,
      ok: false,
      mode: "demo",
      detail: `SDK failed to load: ${clientError?.message ?? "unknown error"}`,
    };
  }
  try {
    const me = await api.whoami();
    return {
      configured: true,
      ok: true,
      mode: "live-readonly",
      // whoami returns partner identity ids, never the key itself.
      partner: { apiKeyId: me.api_key_id ?? null, tenantId: me.tenant_id ?? null },
      detail: "Partner key accepted by the Agent API (read-only check).",
    };
  } catch (err) {
    return {
      configured: true,
      ok: false,
      mode: "demo",
      detail: `whoami failed: ${err?.message ?? "unknown error"}`,
    };
  }
}
