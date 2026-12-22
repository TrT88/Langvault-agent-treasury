const $ = (id) => document.getElementById(id);

async function loadState() {
  const res = await fetch("/api/state");
  const s = await res.json();
  $("ownerChip").textContent = `Owner: ${s.owner.account} · ${s.owner.network}`;

  $("agents").innerHTML = s.agents.map((a) => `
    <article class="agent">
      <h3>${a.name}
        <span class="badge demo">DEMO</span>
        <span class="badge ${a.policy.frozen ? "frozen" : "active"}">
          ${a.policy.frozen ? "FROZEN" : "ACTIVE"}
        </span>
      </h3>
      <p class="muted small">${a.role}</p>
      <dl>
        <dt>Confidential balance</dt><dd>$${a.balanceUsd.toFixed(2)}</dd>
        <dt>Spent today</dt><dd>$${a.spentTodayUsd.toFixed(2)}</dd>
        <dt>Per-payment cap</dt><dd>$${a.policy.perPaymentCapUsd}</dd>
        <dt>Daily cap</dt><dd>$${a.policy.dailyCapUsd}</dd>
        <dt>Allowed recipients</dt><dd>${a.policy.allowedRecipients.join(", ")}</dd>
        <dt>Confidential</dt><dd>${a.policy.confidential ? "Yes" : "No"}</dd>
      </dl>
      <button class="ghost" data-freeze="${a.id}" data-frozen="${a.policy.frozen}">
        ${a.policy.frozen ? "Unfreeze agent" : "Freeze agent"}
      </button>
    </article>`).join("");

  $("payAgent").innerHTML = s.agents
    .map((a) => `<option value="${a.id}">${a.name}</option>`).join("");

  $("activity").innerHTML = s.activity.map((item) => `
    <li><time>${new Date(item.at).toLocaleString()}</time>${item.summary}</li>
  `).join("");

  document.querySelectorAll("[data-freeze]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await fetch("/api/agents/freeze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          agentId: btn.dataset.freeze,
          frozen: btn.dataset.frozen !== "true",
        }),
      });
      loadState();
    });
  });
}

async function loadHealth() {
  const res = await fetch("/api/health");
  const h = await res.json();
  $("health").innerHTML = h.near.configured
    ? `<strong>NEAR Intents Agent API:</strong> ${h.near.detail}`
    : `<strong>NEAR Intents Agent API:</strong> not configured on this server — demo mode. ` +
      `Set <code>NEAR_INTENTS_AGENT_API_KEY</code> in the backend environment to enable the read-only connection check.`;
}

$("payForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await fetch("/api/payments/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      agentId: $("payAgent").value,
      recipient: $("payRecipient").value.trim(),
      amountUsd: Number($("payAmount").value),
      note: $("payNote").value.trim(),
    }),
  });
  const v = await res.json();
  const box = $("payResult");
  box.hidden = false;
  box.className = `result ${v.allowed ? "ok" : "bad"}`;
  box.innerHTML = v.allowed
    ? `<strong>Allowed by policy.</strong> In the live flow this payment would now ` +
      `run through NEAR confidential intents. Demo mode: nothing was sent.`
    : `<strong>Blocked by policy.</strong><ul>` +
      v.reasons.map((r) => `<li>${r}</li>`).join("") + `</ul>`;
  loadState();
});

loadState();
loadHealth();
