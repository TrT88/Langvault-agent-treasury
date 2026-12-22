// Append-only demo audit log (JSONL, git-ignored data/).
//
// Fail closed: audit() throws if the record cannot be written, and
// callers must not apply or report success for an audited action when
// it throws. The thrown error carries no filesystem path or secret, so
// it is safe to map to a generic API error. This is a local demo log,
// not a tamper-proof or provider audit trail.
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

const path = process.env.LANGVAULT_AUDIT_LOG || join(process.cwd(), "data", "audit.log.jsonl");

export async function audit(event) {
  const requestHash = createHash("sha256").update(JSON.stringify(event.request ?? {})).digest("hex");
  const row = {
    eventId: randomUUID(),
    at: new Date().toISOString(),
    actor: event.actor,
    agentId: event.agentId,
    policyRevision: event.policyRevision ?? null,
    requestHash,
    outcome: event.outcome,
    reason: event.reason ?? null,
    scope: "demo-local",
  };
  try {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, JSON.stringify(row) + "\n", { mode: 0o600 });
  } catch {
    throw Object.assign(new Error("audit log unavailable"), { code: "AUDIT_WRITE_FAILED", status: 500 });
  }
  return row;
}
