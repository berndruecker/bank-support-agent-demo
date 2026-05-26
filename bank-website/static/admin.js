// Admin view — list active banking-support-agent instances + fraud/block overrides

(() => {
  const list = document.getElementById("instances");
  const countEl = document.getElementById("instance-count");
  const refreshBtn = document.getElementById("refresh-btn");
  const firedBadges = new Map(); // pi-key -> { event, ts }
  const removedKeys = new Set();

  refreshBtn.addEventListener("click", refresh);

  async function refresh() {
    try {
      const r = await fetch("/api/admin/instances");
      const data = await r.json();
      render(data.instances || []);
    } catch (err) {
      console.error("[admin] refresh failed", err);
    }
  }

  function render(instances) {
    const visible = instances.filter(i => !removedKeys.has(i.key));
    countEl.textContent = visible.length + " active";
    if (visible.length === 0) {
      list.innerHTML = `
        <div class="empty-state">
          <p>No active conversations. Open the <a href="/">customer view</a> and send a message to start one.</p>
        </div>
      `;
      return;
    }
    list.innerHTML = visible.map(renderRow).join("");
    visible.forEach(i => {
      const card = document.querySelector(`[data-key="${i.key}"]`);
      if (!card) return;
      card.querySelector(".btn-fraud")?.addEventListener("click", () => trigger(i, "fraud", card));
      card.querySelector(".btn-block")?.addEventListener("click", () => trigger(i, "block", card));
    });
  }

  function renderRow(i) {
    const customer = escapeHtml(i.customerName || "Customer #" + (i.customerId || "?"));
    const cid = i.conversationUUID ? `<code>${escapeHtml(i.conversationUUID.slice(0, 8))}…</code>` : "<em>no cid</em>";
    const last = i.lastAgentMessage ? `<div class="last-msg">${escapeHtml(i.lastAgentMessage)}</div>` : "";
    const started = i.startDate ? new Date(i.startDate).toLocaleTimeString() : "?";
    const badge = firedBadges.get(i.key);
    const badgeHtml = badge
      ? `<span class="badge-fired">${badge.event === "fraud" ? "🚨 Fraud" : "🚫 Block"} fired ${new Date(badge.ts).toLocaleTimeString()}</span>`
      : "";

    const disable = badge ? "disabled" : "";
    const operateUrl = `http://localhost:8080/operate/processes/${i.key}`;
    const cidQuery = i.conversationUUID || "";
    return `
      <article class="instance-card" data-key="${escapeHtml(i.key)}">
        <div class="row1">
          <div>
            <span class="customer">${customer}</span>
            ${badgeHtml}
          </div>
          <div class="meta">PI <strong>${escapeHtml(i.key)}</strong> · started ${escapeHtml(started)}</div>
        </div>
        <div class="meta">conversation ${cid}</div>
        ${last}
        <div class="actions">
          <button class="btn-action btn-fraud" ${disable} data-cid="${escapeHtml(cidQuery)}">🚨 Flag fraud</button>
          <button class="btn-action btn-block" ${disable} data-cid="${escapeHtml(cidQuery)}">🚫 Block customer</button>
          <a class="btn-action btn-trace" href="${operateUrl}" target="_blank" rel="noopener">Open in Operate ↗</a>
        </div>
      </article>
    `;
  }

  async function trigger(instance, event, card) {
    if (!instance.conversationUUID) {
      alert("No conversationUUID for this instance — can't correlate the message.");
      return;
    }
    const label = event === "fraud" ? "fraud alert" : "customer block";
    if (!confirm(`Trigger ${label} for ${instance.customerName || "this customer"}?\n\nThis will interrupt the agent and run the BPMN event subprocess.`)) {
      return;
    }
    try {
      const r = await fetch("/api/admin/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationUUID: instance.conversationUUID, event }),
      });
      if (!r.ok) {
        const t = await r.text();
        throw new Error(t);
      }
      firedBadges.set(instance.key, { event, ts: Date.now() });
      card.classList.add("terminating");
      // hide row after a moment so the demo feel is clean
      setTimeout(() => {
        removedKeys.add(instance.key);
        refresh();
      }, 8000);
      refresh();
    } catch (err) {
      console.error("[admin] trigger failed", err);
      alert(`Trigger failed: ${err.message || err}`);
    }
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  refresh();
  setInterval(refresh, 4000);
})();
