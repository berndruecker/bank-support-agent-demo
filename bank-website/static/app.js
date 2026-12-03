// Camunda Bank — chat widget + live trace panel

(() => {
  // Persist conversationUUID across page reloads so demo + back-and-forth survive refresh.
  const CID_KEY = "bank.conversationUUID";

  function initConversationUUID() {
    let cid = localStorage.getItem(CID_KEY);
    if (!cid) {
      cid = crypto.randomUUID();
      localStorage.setItem(CID_KEY, cid);
      console.log("[bank] initialized new conversationUUID", cid);
    }
    return cid;
  }

  let conversationUUID = initConversationUUID();
  console.log("[bank] conversationUUID =", conversationUUID);

  const fab = document.getElementById("chat-fab");
  const chat = document.getElementById("chat");
  const closeBtn = document.getElementById("chat-close");
  const resetBtn = document.getElementById("chat-reset");
  const traceBtn = document.getElementById("trace-toggle");
  const tracePanel = document.getElementById("trace");
  const tracePiLabel = document.getElementById("trace-pi");
  const traceList = document.getElementById("trace-events");
  const messagesEl = document.getElementById("messages");
  const initialMessagesMarkup = messagesEl ? messagesEl.innerHTML : "";
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-text");
  const statusEl = document.querySelector("#chat .status");
  const statusDot = document.querySelector("#chat .status .dot");

  const seenMessageIds = new Set();
  const seenTraceKeys = new Map();
  let processInstanceKey = null;
  let pendingThinkingEl = null;
  let traceStream = null;
  let messageStream = null;
  let connectionState = "connecting"; // connecting | online | reconnecting

  function closeStreams() {
    if (messageStream) {
      messageStream.close();
      messageStream = null;
    }
    if (traceStream) {
      traceStream.close();
      traceStream = null;
    }
  }

  function clearConversationUi() {
    hideThinking();
    if (messagesEl) {
      messagesEl.innerHTML = initialMessagesMarkup;
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    if (traceList) {
      traceList.innerHTML = "";
    }
    if (tracePiLabel) {
      tracePiLabel.textContent = "no instance";
    }
    processInstanceKey = null;
    seenMessageIds.clear();
    seenTraceKeys.clear();
    setStatus("connecting");
  }

  function resetConversation() {
    const previousConversationUUID = conversationUUID;
    const nextConversationUUID = crypto.randomUUID();

    localStorage.setItem(CID_KEY, nextConversationUUID);
    conversationUUID = nextConversationUUID;

    closeStreams();
    clearConversationUi();
    ensureMessageStream();
    if (!tracePanel.classList.contains("hidden")) {
      ensureTraceStream();
    }

    console.log(
      "[bank] conversation reset succeeded",
      {
        from: previousConversationUUID,
        to: nextConversationUUID,
      }
    );
  }

  // ---------- connection status badge ----------
  function setStatus(state) {
    connectionState = state;
    if (!statusEl) return;
    statusEl.classList.remove("status-online", "status-reconnect", "status-connecting");
    if (state === "online") {
      statusEl.classList.add("status-online");
      statusEl.lastChild.nodeValue = " Online · Powered by Camunda Agentic Orchestration";
    } else if (state === "reconnecting") {
      statusEl.classList.add("status-reconnect");
      statusEl.lastChild.nodeValue = " Reconnecting…";
    } else {
      statusEl.classList.add("status-connecting");
      statusEl.lastChild.nodeValue = " Connecting…";
    }
  }

  // ---------- UI plumbing ----------
  fab.addEventListener("click", () => {
    chat.classList.remove("hidden");
    fab.classList.add("hidden");
    setTimeout(() => input.focus(), 120);
  });

  closeBtn.addEventListener("click", () => {
    chat.classList.add("hidden");
    fab.classList.remove("hidden");
  });

  traceBtn.addEventListener("click", () => {
    const showing = !tracePanel.classList.contains("hidden");
    if (showing) {
      tracePanel.classList.add("hidden");
      chat.classList.remove("with-trace");
      traceBtn.classList.remove("active");
    } else {
      tracePanel.classList.remove("hidden");
      chat.classList.add("with-trace");
      traceBtn.classList.add("active");
      ensureTraceStream();
    }
  });

  // Explicit reset action: start a fresh conversation UUID and reload
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      resetConversation();
    });
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";

    appendMessage({ role: "user", text });
    showThinking();

    try {
      const r = await fetch("/api/chat/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationUUID, text }),
      });
      const data = await r.json();
      if (data.processInstanceKey) {
        switchProcessInstance(String(data.processInstanceKey));
      }
    } catch (err) {
      console.error("[bank] send error", err);
      hideThinking();
      appendMessage({
        role: "agent",
        text: "Sorry, I couldn't reach the support service. Please try again.",
      });
    }
  });

  // ---------- trace panel resets when a new instance starts ----------
  function switchProcessInstance(pi) {
    if (processInstanceKey === pi) return;
    processInstanceKey = pi;
    tracePiLabel.textContent = "PI " + pi;
    // Clear stale trace items from prior instances
    traceList.innerHTML = "";
    seenTraceKeys.clear();
    // Re-subscribe trace stream so backend's polling task picks up the new PI
    if (traceStream) {
      traceStream.close();
      traceStream = null;
      if (!tracePanel.classList.contains("hidden")) ensureTraceStream();
    }
  }

  // ---------- message stream ----------
  function ensureMessageStream() {
    if (messageStream) return;
    setStatus("connecting");
    messageStream = new EventSource(`/api/chat/${conversationUUID}/stream`);

    messageStream.addEventListener("open", () => setStatus("online"));

    messageStream.addEventListener("history", (e) => {
      const m = JSON.parse(e.data);
      if (m.role === "user") {
        appendMessage({ role: "user", text: m.text });
      } else if (m.role === "agent" && !m.thinking && m.text) {
        if (m.messageId) seenMessageIds.add(m.messageId);
        appendMessage({ role: "agent", text: m.text, sender: m.sender });
      }
    });

    messageStream.addEventListener("agent-message", (e) => {
      const m = JSON.parse(e.data);
      if (m.messageId && seenMessageIds.has(m.messageId)) return;
      if (m.messageId) seenMessageIds.add(m.messageId);
      if (m.thinking) return;
      hideThinking();
      appendMessage({ role: "agent", text: m.text, sender: m.sender });
    });

    messageStream.addEventListener("user-message", () => {
      // already rendered optimistically
    });

    messageStream.addEventListener("ping", () => {
      if (connectionState !== "online") setStatus("online");
    });

    messageStream.onerror = () => {
      setStatus("reconnecting");
      console.warn("[bank] message stream error — browser will auto-retry");
    };
  }

  // ---------- trace stream ----------
  function ensureTraceStream() {
    if (traceStream) return;
    traceStream = new EventSource(`/api/chat/${conversationUUID}/trace`);
    traceStream.addEventListener("trace", (e) => {
      const evt = JSON.parse(e.data);
      renderTraceEvent(evt);
    });
    traceStream.onerror = (err) => {
      console.warn("[bank] trace stream error", err);
    };
  }

  function renderTraceEvent(evt) {
    // If event belongs to a different PI than the one we're tracking, switch.
    if (evt.processInstanceKey && evt.processInstanceKey !== processInstanceKey) {
      switchProcessInstance(evt.processInstanceKey);
    }
    const key = evt.key;
    let li = seenTraceKeys.get(key);
    const stateClass = (evt.state || "").toLowerCase();
    if (!li) {
      li = document.createElement("li");
      li.dataset.key = key;
      seenTraceKeys.set(key, li);
      traceList.appendChild(li);
    }
    li.className = stateClass;
    const name = evt.elementName || evt.elementId || "(unnamed)";
    li.innerHTML = `
      <span class="trace-elname">${escapeHtml(name)}</span>
      <span class="trace-state ${stateClass}">${escapeHtml(evt.state || "")}</span>
      <span class="trace-elid">${escapeHtml(evt.elementId || "")}</span>
    `;
    traceList.scrollTop = traceList.scrollHeight;
  }

  // ---------- rendering ----------
  function appendMessage({ role, text, sender }) {
    const div = document.createElement("div");
    const isSecurity = role === "agent" && sender === "Security";
    div.className = `msg ${role}${isSecurity ? " security" : ""}`;
    const initials = role === "user" ? "BR" : (isSecurity ? "🔒" : (sender ? sender.slice(0, 2).toUpperCase() : "AI"));
    const safeText = escapeHtml(text).replace(/\n/g, "<br>");
    div.innerHTML = `
      <div class="msg-avatar">${escapeHtml(initials)}</div>
      <div class="msg-bubble">${safeText}</div>
    `;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  function showThinking() {
    if (pendingThinkingEl) return;
    const div = document.createElement("div");
    div.className = "msg agent thinking";
    div.innerHTML = `
      <div class="msg-avatar">AI</div>
      <div class="msg-bubble">
        <span class="thinking-dots"><span></span><span></span><span></span></span>
      </div>
    `;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    pendingThinkingEl = div;
  }

  function hideThinking() {
    if (pendingThinkingEl) {
      pendingThinkingEl.remove();
      pendingThinkingEl = null;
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

  ensureMessageStream();
})();
