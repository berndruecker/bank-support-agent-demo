// Regenerates the README screenshots in ../../pics/screenshots
//
//   npm install && npm run install-browser
//   npm run capture              # website (mocked backend) + Operate (needs a cluster)
//   npm run capture:website      # only the website – deterministic, needs NO Camunda and NO LLM
//   npm run capture:operate      # only Operate – needs the cluster with the processes deployed
//
// Website shots: the bank website (python main.py, port 9400) must be running. The chat and admin API
// calls are answered by canned responses (see MOCK below), so the pictures look the same on every run
// and do not depend on an LLM. Operate shots: real UI of the running cluster (default demo/demo).
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../pics/screenshots");
const WEBSITE = process.env.WEBSITE_URL ?? "http://localhost:9400";
const OPERATE = process.env.OPERATE_URL ?? "http://localhost:8080/operate";
const USER = process.env.CAMUNDA_USERNAME ?? "demo";
const PASS = process.env.CAMUNDA_PASSWORD ?? "demo";
const only = (process.argv.find((a) => a.startsWith("--only=")) ?? "").split("=")[1];

mkdirSync(OUT, { recursive: true });

// ---------- canned data for the website ----------
const sse = (events) =>
  events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");

const MOCK = {
  history: [
    ["history", { role: "user", text: "Please report my credit card 5664 as stolen for quick replacement." }],
    [
      "history",
      {
        role: "agent",
        messageId: "m1",
        sender: "Support",
        text:
          "I have frozen your card ending in 5664, filed a loss report and ordered an express replacement.\n" +
          "It should arrive within 2 business days. Is there anything else I can help you with?",
      },
    ],
    ["ping", {}],
  ],
  trace: [
    ["Customer support chat started", "StartEvent_Chat", "COMPLETED"],
    ["Update status (\"Thinking...\")", "Task_ChatThinkingUpdate", "COMPLETED"],
    ["Customer Support Agent", "AI_CustomerSupportAgent", "ACTIVE"],
    ["Card Support Agent (A2A Client)", "Tool_A2A_CreditCardAgent", "COMPLETED"],
    ["Inform customer", "Tool_InformCustomer", "ACTIVE"],
  ].map(([elementName, elementId, state], i) => [
    "trace",
    { key: `22517998${i}`, processInstanceKey: "2251799813999999", elementName, elementId, state },
  ]),
  instances: {
    instances: [
      { key: "2251799813999999", conversationUUID: "c0ffee00-1111-2222-3333-444455556666", customerName: "Bernd Ruecker", customerId: "42", startDate: new Date().toISOString(), lastAgentMessage: "Your card ending in 5664 is frozen and a replacement is on its way." },
      { key: "2251799813999888", conversationUUID: "c0ffee00-9999-8888-7777-666655554444", customerName: "Maria Santos", customerId: "17", startDate: new Date().toISOString(), lastAgentMessage: "Could you tell me the amount you would like to borrow?" },
    ],
  },
};

async function mockBackend(page) {
  // A fake EventSource that replays the canned events and then stays "open" (a real SSE response
  // that ends would make the UI show "Reconnecting...").
  await page.addInitScript(({ history, trace }) => {
    window.EventSource = class {
      constructor(url) {
        this.listeners = {};
        const events = url.endsWith("/trace") ? trace : history;
        setTimeout(() => {
          (this.listeners.open || []).forEach((f) => f({}));
          for (const [name, data] of events)
            (this.listeners[name] || []).forEach((f) => f({ data: JSON.stringify(data) }));
        }, 50);
      }
      addEventListener(n, f) { (this.listeners[n] ||= []).push(f); }
      close() {}
    };
  }, { history: MOCK.history, trace: MOCK.trace });
  await page.route("**/api/chat/send", (r) =>
    r.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, processInstanceKey: "2251799813999999" }) }));
  await page.route("**/api/admin/instances", (r) =>
    r.fulfill({ contentType: "application/json", body: JSON.stringify(MOCK.instances) }));
}

async function website(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await mockBackend(page);

  await page.goto(WEBSITE);
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${OUT}/01-bank-dashboard.png` });

  await page.click("#chat-fab");
  await page.waitForSelector("#messages .msg.agent");
  await page.screenshot({ path: `${OUT}/02-chat.png` });

  await page.click("#trace-toggle");
  await page.waitForSelector("#trace-events li");
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/03-chat-with-process-trace.png` });

  await page.goto(`${WEBSITE}/admin`);
  await page.waitForSelector(".instance-card");
  await page.screenshot({ path: `${OUT}/04-admin-overrides.png` });
  await ctx.close();
}

async function operate(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 });
  const page = await ctx.newPage();
  await page.goto(OPERATE);
  await page.waitForTimeout(2000);
  if (new URL(page.url()).origin !== new URL(OPERATE).origin) {
    console.warn(`Operate redirected to an external login (${new URL(page.url()).origin}); skipping Operate screenshots.`);
    await ctx.close();
    return;
  }
  // c8run uses a login form; with auth disabled we land directly on the dashboard.
  if (await page.locator('input[name="username"], input[type="text"]').first().isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.fill('input[name="username"], input[type="text"]', USER);
    await page.fill('input[type="password"]', PASS);
    await page.keyboard.press("Enter");
  }
  for (const [id, file] of [
    ["banking-support-agent", "05-operate-banking-support-agent.png"],
    ["loan-support-agent", "06-operate-loan-support-agent.png"],
    ["account-support-agent", "07-operate-account-support-agent.png"],
  ]) {
    await page.goto(`${OPERATE}/processes?process=${id}&version=all`);
    await page.waitForSelector("svg .djs-element, .bjs-container svg", { timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${OUT}/${file}` });
  }
  await ctx.close();
}

const browser = await chromium.launch();
try {
  if (!only || only === "website") await website(browser);
  if (!only || only === "operate") await operate(browser);
  console.log(`Screenshots written to ${OUT}`);
} finally {
  await browser.close();
}
