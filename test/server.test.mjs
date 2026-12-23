import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, networkInterfaces } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
let nextPort = 44173;

async function startServer(extraEnv = {}) {
  const port = nextPort++;
  const dir = mkdtempSync(join(tmpdir(), "langvault-test-"));
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      LANGVAULT_AUDIT_LOG: join(dir, "audit.log.jsonl"),
      NEAR_INTENTS_AGENT_API_KEY: "",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start: " + out)), 10000);
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("LangVault demo running")) { clearTimeout(timer); resolve(); }
    });
    child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${out}`)); });
  });
  return { child, port, dir, banner: out };
}

function post(port, path, body) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("demo server binds loopback only by default", async () => {
  const { child, port, banner } = await startServer();
  try {
    assert.match(banner, /bind: 127\.0\.0\.1/);
    const ok = await fetch(`http://127.0.0.1:${port}/api/state`);
    assert.equal(ok.status, 200);
  } finally {
    child.kill();
  }
});

test("non-loopback interface cannot reach the demo server", async (t) => {
  // A non-loopback interface address must refuse the connection:
  // loopback bind, not the client-supplied Host header, is the boundary.
  // Without such an interface this check cannot run: report an explicit
  // SKIP instead of silently passing as if external reachability was tested.
  const external = Object.values(networkInterfaces()).flat()
    .find((i) => i && i.family === "IPv4" && !i.internal);
  if (!external) {
    t.skip("no non-loopback IPv4 interface in this environment; external-interface assertion NOT run");
    return;
  }
  t.diagnostic(`external-interface assertion running against ${external.address}`);
  const { child, port } = await startServer();
  try {
    await assert.rejects(
      fetch(`http://${external.address}:${port}/api/state`, { signal: AbortSignal.timeout(3000) }),
      "non-loopback interface must not reach the demo server"
    );
  } finally {
    child.kill();
  }
});

test("audit write failure fails closed: no success, no state change", async () => {
  // Parent of the audit log is a regular file, so mkdir/append must fail.
  const dir = mkdtempSync(join(tmpdir(), "langvault-audit-fail-"));
  const blocker = join(dir, "blocker");
  writeFileSync(blocker, "not a directory");
  const { child, port } = await startServer({ LANGVAULT_AUDIT_LOG: join(blocker, "audit.log.jsonl") });
  try {
    const before = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    const agentBefore = before.agents.find((a) => a.id === "demo-agent-1");

    const check = await post(port, "/api/payments/check", {
      agentId: "demo-agent-1", recipient: "alice.near", amountUsd: 12,
    });
    assert.equal(check.status, 500);
    const checkBody = await check.json();
    assert.match(checkBody.error, /audit log unavailable/);
    assert.ok(!JSON.stringify(checkBody).includes(blocker), "error must not leak filesystem path");

    const freeze = await post(port, "/api/agents/freeze", { agentId: "demo-agent-1", frozen: true });
    assert.equal(freeze.status, 500);
    assert.match((await freeze.json()).error, /audit log unavailable/);

    const after = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    const agentAfter = after.agents.find((a) => a.id === "demo-agent-1");
    assert.equal(agentAfter.spentTodayUsd, agentBefore.spentTodayUsd, "spend must not be counted");
    assert.equal(agentAfter.policy.frozen, agentBefore.policy.frozen, "freeze must not be applied");
    assert.equal(after.activity.length, before.activity.length, "no activity recorded");
  } finally {
    child.kill();
  }
});

test("audited actions still succeed when the audit log is writable", async () => {
  const { child, port } = await startServer();
  try {
    const check = await post(port, "/api/payments/check", {
      agentId: "demo-agent-1", recipient: "alice.near", amountUsd: 12,
    });
    assert.equal(check.status, 200);
    const body = await check.json();
    assert.equal(body.allowed, true);
    assert.equal(body.submitted, false);
    assert.equal(body.spentTodayUsd, 24);
  } finally {
    child.kill();
  }
});
