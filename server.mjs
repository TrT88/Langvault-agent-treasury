// LangVault backend — Node 24, no framework.
//
// Serves the dashboard from public/ and a small JSON API. The NEAR
// partner key (env only) stays on this server; the browser only ever
// talks to these routes.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { getState, getAgent, recordActivity, applyAllowedDemoCheck } from "./src/store.mjs";
import { audit } from "./src/audit.mjs";
import { checkPayment } from "./src/policy.mjs";
import { nearHealth, nearConfigured } from "./src/near.mjs";

const root = fileURLToPath(new URL("./public/", import.meta.url));
const port = Number(process.env.PORT || 4173);
// Local-only by construction: bind loopback by default. The Host header
// is client-supplied and is NOT a security boundary or authentication;
// it is kept below only as DNS-rebinding defense-in-depth. Binding a
// non-loopback address is an explicit operator choice
// (LANGVAULT_BIND_HOST) and requires real auth before public exposure —
// e.g. behind a reverse proxy, loopback bind only limits who can reach
// this process directly, it does not authenticate proxied users.
const bindHost = process.env.LANGVAULT_BIND_HOST || "127.0.0.1";
const loopbackBind = ["127.0.0.1", "::1", "localhost"].includes(bindHost);
// Kill switch: live writes are OFF unless explicitly enabled, and no
// live write routes exist yet regardless. Gates B-D need owner approval.
const liveWritesEnabled = process.env.LANGVAULT_LIVE_WRITES_ENABLED === "true";
const MAX_BODY = 16 * 1024;
const hits = new Map();
function rateLimited(req) {
  const key = req.socket.remoteAddress || "local"; const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < 60000);
  list.push(now); hits.set(key, list); return list.length > 60;
}
function hostAllowed(req) {
  if (!loopbackBind) return true; // operator explicitly bound elsewhere; auth required, see above
  const host = String(req.headers.host || "").split(":")[0].toLowerCase();
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
};

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 }); chunks.push(chunk); }
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Object.assign(new Error("JSON object required"), { status: 400 });
  return parsed;
}
function strictKeys(body, allowed) { return Object.keys(body).every((k) => allowed.includes(k)); }

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") {
    return sendJson(res, 200, { app: "langvault", ok: true, demo: true, liveWritesEnabled, near: await nearHealth() });
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    const s = getState();
    return sendJson(res, 200, {
      demo: true,
      liveWritesEnabled,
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
    if (!strictKeys(body, ["agentId", "recipient", "amountUsd", "note"]) || typeof body.agentId !== "string" || typeof body.recipient !== "string" || typeof body.amountUsd !== "number" || (body.note !== undefined && typeof body.note !== "string" || (body.note || "").length > 200))
      return sendJson(res, 400, { error: "invalid payment check schema" });
    const agent = getAgent(body.agentId);
    if (!agent) return sendJson(res, 404, { error: "unknown agent" });
    const payment = { recipient: body.recipient, amountUsd: body.amountUsd, note: body.note || "" };
    const verdict = checkPayment(agent.policy, payment, agent.spentTodayUsd);
    // Audit first, fail closed: if the audit record cannot be written,
    // the check is not applied or reported as successful.
    await audit({ actor: "demo-agent", agentId: agent.id, policyRevision: agent.policyRevision, request: { recipient: verdict.recipient, amountUsd: payment.amountUsd }, outcome: verdict.allowed ? "demo_check_allowed_counted" : "demo_check_blocked", reason: verdict.reasons.join(" ") || null });
    if (verdict.allowed) applyAllowedDemoCheck(agent, payment.amountUsd);
    recordActivity({
      agentId: agent.id,
      type: verdict.allowed ? "payment_allowed" : "payment_blocked",
      summary:
        `${verdict.allowed ? "Allowed" : "Blocked"} $${payment.amountUsd} ` +
        `to ${payment.recipient || "(no recipient)"} (demo check)` +
        (verdict.allowed ? "" : ` — ${verdict.reasons.join(" ")}`),
    });
    return sendJson(res, 200, { demo: true, submitted: false, liveWritesEnabled, spentTodayUsd: agent.spentTodayUsd, ...verdict });
  }

  // Owner freeze/unfreeze toggle (demo state; live freeze is an
  // owner-signed policy update on the Agent API).
  if (req.method === "POST" && url.pathname === "/api/agents/freeze") {
    const body = await readJson(req);
    if (!strictKeys(body, ["agentId", "frozen"]) || typeof body.agentId !== "string" || typeof body.frozen !== "boolean")
      return sendJson(res, 400, { error: "invalid freeze schema" });
    const agent = getAgent(body.agentId);
    if (!agent) return sendJson(res, 404, { error: "unknown agent" });
    await audit({ actor: "demo-owner", agentId: agent.id, policyRevision: agent.policyRevision, request: { frozen: body.frozen }, outcome: body.frozen ? "demo_freeze" : "demo_unfreeze", reason: "in-memory demo state only; not a provider freeze" });
    agent.policy.frozen = body.frozen;
    recordActivity({
      agentId: agent.id,
      type: agent.policy.frozen ? "policy_frozen" : "policy_unfrozen",
      summary: `Owner ${agent.policy.frozen ? "froze" : "unfroze"} ${agent.name} (demo only, in-memory)`,
    });
    return sendJson(res, 200, { demo: true, authoritative: false, agent });
  }

  return sendJson(res, 404, { error: "not found" });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (!hostAllowed(req)) return sendJson(res, 403, { error: "demo server is local-only (loopback bind)" });
    if (req.method === "POST" && rateLimited(req)) return sendJson(res, 429, { error: "rate limit exceeded" });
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
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'",
    });
    res.end(data);
  } catch (err) {
    if (url.pathname.startsWith("/api/")) {
      if (err.code === "AUDIT_WRITE_FAILED") return sendJson(res, 500, { error: "audit log unavailable; action not applied" });
      return sendJson(res, err.status || 400, { error: err.status === 413 ? "request body too large" : "invalid request" });
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }
});

server.listen(port, bindHost, () => {
  console.log(`LangVault demo running at http://${bindHost}:${port} (bind: ${bindHost})`);
  console.log(
    nearConfigured()
      ? "NEAR partner key found in env (read-only whoami enabled)."
      : "No NEAR partner key in env — demo mode with sample data."
  );
});
