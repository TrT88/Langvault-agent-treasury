// LangVault backend — Node 24, no framework.
//
// Serves the dashboard from public/ and a small JSON API. The NEAR
// partner key (env only) stays on this server; the browser only ever
// talks to these routes.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { getState, getAgent, recordActivity } from "./src/store.mjs";
import { checkPayment } from "./src/policy.mjs";
import { nearHealth, nearConfigured } from "./src/near.mjs";

const root = fileURLToPath(new URL("./public/", import.meta.url));
const port = Number(process.env.PORT || 4173);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
};

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") {
    return sendJson(res, 200, { app: "langvault", ok: true, near: await nearHealth() });
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    const s = getState();
    return sendJson(res, 200, {
      demo: true,
      nearConfigured: nearConfigured(),
      owner: s.owner,
      agents: s.agents,
      activity: s.activity,
    });
  }

  // Policy check for a payment request. Demo only: an "allowed"
  // result means the request fits the owner's signed rules; nothing
  // is submitted to NEAR in this skeleton.
  if (req.method === "POST" && url.pathname === "/api/payments/check") {
    const body = await readJson(req);
    const agent = getAgent(body.agentId);
    if (!agent) return sendJson(res, 404, { error: "unknown agent" });
    const payment = {
      recipient: String(body.recipient || ""),
      amountUsd: Number(body.amountUsd),
      note: String(body.note || ""),
    };
    const verdict = checkPayment(agent.policy, payment, agent.spentTodayUsd);
    recordActivity({
      agentId: agent.id,
      type: verdict.allowed ? "payment_allowed" : "payment_blocked",
      summary:
        `${verdict.allowed ? "Allowed" : "Blocked"} $${payment.amountUsd} ` +
        `to ${payment.recipient || "(no recipient)"} (demo check)` +
        (verdict.allowed ? "" : ` — ${verdict.reasons.join(" ")}`),
    });
    return sendJson(res, 200, { demo: true, ...verdict });
  }

  // Owner freeze/unfreeze toggle (demo state; live freeze is an
  // owner-signed policy update on the Agent API).
  if (req.method === "POST" && url.pathname === "/api/agents/freeze") {
    const body = await readJson(req);
    const agent = getAgent(body.agentId);
    if (!agent) return sendJson(res, 404, { error: "unknown agent" });
    agent.policy.frozen = Boolean(body.frozen);
    recordActivity({
      agentId: agent.id,
      type: agent.policy.frozen ? "policy_frozen" : "policy_unfrozen",
      summary: `Owner ${agent.policy.frozen ? "froze" : "unfroze"} ${agent.name}`,
    });
    return sendJson(res, 200, { demo: true, agent });
  }

  return sendJson(res, 404, { error: "not found" });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);

    const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const filePath = normalize(join(root, rel));
    if (!filePath.startsWith(root)) {
      res.writeHead(403);
      return res.end("forbidden");
    }
    const data = await readFile(filePath);
    res.writeHead(200, {
      "content-type": MIME[extname(filePath)] || "application/octet-stream",
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }
});

server.listen(port, () => {
  console.log(`LangVault demo running at http://localhost:${port}`);
  console.log(
    nearConfigured()
      ? "NEAR partner key found in env (read-only whoami enabled)."
      : "No NEAR partner key in env — demo mode with sample data."
  );
});
