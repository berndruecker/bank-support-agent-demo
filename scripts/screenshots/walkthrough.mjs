// Runs the demo scenarios against the REAL stack (bank website + Camunda + LLM) and takes screenshots of
// the chat and of the process instance in Operate. Output: ../../pics/walkthrough/*.png
//
//   WEBSITE_URL=http://localhost:9400 OPERATE_URL=http://localhost:8080/operate node walkthrough.mjs [scenario ...]
//
// Scenarios: account, card, loan, clarify, fraud, block   (default: all)
// Needs: the stack from HOWTO_RUN.md running, processes deployed, a valid LLM key. Costs a few LLM calls.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../pics/walkthrough");
const WEBSITE = process.env.WEBSITE_URL ?? "http://localhost:9400";
const OPERATE = (process.env.OPERATE_URL ?? "http://localhost:8080/operate").replace(/\/$/, "");
const TASKLIST = process.env.TASKLIST_URL ?? OPERATE.replace(/\/operate$/, "/tasklist");
const USER = process.env.CAMUNDA_USERNAME ?? "demo";
const PASS = process.env.CAMUNDA_PASSWORD ?? "demo";
const REPLY_TIMEOUT = Number(process.env.REPLY_TIMEOUT_MS ?? 180000);

mkdirSync(OUT, { recursive: true });
const wanted = process.argv.slice(2);
const run = (name) => wanted.length === 0 || wanted.includes(name);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1.5 });
ctx.on("dialog", (d) => d.accept()); // the admin page asks for confirmation
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Camunda login (basic-auth form of the Docker/c8run distribution) ----------
async function loginIfNeeded(page) {
  const pw = page.locator('input[type="password"]').first();
  const needed = await pw.waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
  if (needed) {
    await page.locator('input[name="username"], input[type="text"]').first().fill(USER);
    await pw.fill(PASS);
    await page.keyboard.press("Enter");
    await page.waitForLoadState("networkidle");
  }
}

// ---------- customer chat ----------
async function openChat(fresh = true) {
  const page = await ctx.newPage();
  await page.goto(WEBSITE);
  if (fresh) {
    await page.evaluate(() => localStorage.clear());
    await page.reload();
  }
  await page.click("#chat-fab");
  await page.click("#trace-toggle");
  return page;
}

const agentTexts = (page) =>
  page.$$eval(".msg.agent:not(.thinking) .msg-bubble", (els) => els.map((e) => e.innerText.trim()));

async function say(page, text, { expect } = {}) {
  const before = (await agentTexts(page)).length;
  await page.fill("#chat-text", text);
  await page.press("#chat-text", "Enter");
  const deadline = Date.now() + REPLY_TIMEOUT;
  while (Date.now() < deadline) {
    await sleep(2000);
    const texts = await agentTexts(page);
    const fresh = texts.slice(before).filter((t) => !/^Thank you for your message/.test(t));
    const busy = await page.locator(".msg.thinking").count();
    if (fresh.length && !busy && (!expect || fresh.some((t) => expect.test(t)))) {
      await sleep(4000); // let the trace panel catch up (polls every 1.5s)
      return fresh;
    }
  }
  throw new Error(`no reply to "${text}" within ${REPLY_TIMEOUT / 1000}s`);
}

async function piKey(page) {
  const t = await page.locator("#trace-pi").innerText();
  const m = t.match(/\d{10,}/);
  return m ? m[0] : null;
}

// ---------- Operate ----------
async function dismissPopups(page) {
  // one-time "what moved in Operate" style dialogs
  for (const name of [/^Got it$/i, /^Close$/i, /^Skip$/i]) {
    const b = page.getByRole("button", { name }).first();
    if (await b.waitFor({ state: "visible", timeout: 2500 }).then(() => true, () => false)) {
      await b.click().catch(() => {});
      await sleep(500);
    }
  }
}

async function operateShot(pi, file, { waitMs = 2500 } = {}) {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${OPERATE}/processes/${pi}`);
  await loginIfNeeded(page);
  if (!page.url().includes(`/processes/${pi}`)) await page.goto(`${OPERATE}/processes/${pi}`);
  await page.waitForSelector(".djs-element", { state: "attached", timeout: 60000 });
  await dismissPopups(page);
  await sleep(waitMs);
  await page.screenshot({ path: `${OUT}/${file}` });
  await page.close();
}

async function chatShot(page, file) {
  await page.bringToFront();
  await page.screenshot({ path: `${OUT}/${file}` });
}

const results = {};

if (run("account")) {
  const p = await openChat();
  await say(p, "What are my account details? Customer id 42", { expect: /CHK042|Checking/i });
  await chatShot(p, "01-account-chat.png");
  const pi = await piKey(p);
  results.account = pi;
  if (pi) await operateShot(pi, "01-account-operate.png");
  await p.close();
}

if (run("card")) {
  const p = await openChat();
  await say(p, "Please report my credit card 5664 as stolen and send me a replacement as quickly as possible.", { expect: /5664/ });
  await chatShot(p, "02-card-chat.png");
  const pi = await piKey(p);
  results.card = pi;
  if (pi) await operateShot(pi, "02-card-operate.png");
  await p.close();
}

// ---------- Camunda REST (to find and complete user tasks) ----------
const CAMUNDA_REST = (process.env.CAMUNDA_REST_ADDRESS ?? OPERATE.replace(/\/operate$/, "")).replace(/\/$/, "");
const authHeader = { Authorization: "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64"), "Content-Type": "application/json" };
async function rest(method, url, body) {
  const r = await fetch(CAMUNDA_REST + url, { method, headers: authHeader, body: body ? JSON.stringify(body) : undefined });
  return r.status === 204 ? {} : r.json().catch(() => ({}));
}
const taskKeys = async (name) =>
  new Set(((await rest("POST", "/v2/user-tasks/search", { filter: { state: "CREATED", name } })).items ?? []).map((t) => t.userTaskKey));
async function waitForUserTask(name, ignore = new Set(), timeoutMs = 240000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await rest("POST", "/v2/user-tasks/search", { filter: { state: "CREATED", name } });
    const t = res.items?.find((x) => !ignore.has(x.userTaskKey));
    if (t) return t;
    await sleep(3000);
  }
  throw new Error(`user task "${name}" did not appear`);
}

if (run("loan")) {
  // The loan agent starts the loan-application process, which waits for a human underwriter (user task).
  const p = await openChat();
  const old = await taskKeys("Loan approval");
  await p.fill("#chat-text", "I'd like to apply for a personal loan of €5,000 for 24 months. My customer id is 42.");
  await p.press("#chat-text", "Enter");
  const task = await waitForUserTask("Loan approval", old);
  await sleep(4000);
  await chatShot(p, "03-loan-1-chat.png");
  const pi = await piKey(p);
  results.loan = pi;
  if (pi) await operateShot(pi, "03-loan-2-operate.png");
  // Tasklist with the pending approval
  const tl = await ctx.newPage();
  await tl.setViewportSize({ width: 1600, height: 1000 });
  await tl.goto(TASKLIST);
  await loginIfNeeded(tl);
  await dismissPopups(tl);
  await sleep(4000);
  await tl.screenshot({ path: `${OUT}/03-loan-3-tasklist.png` });
  await tl.close();
  // Approve as the underwriter and let the process continue
  const before = (await agentTexts(p)).length;
  await rest("POST", `/v2/user-tasks/${task.userTaskKey}/completion`, { variables: { approved: true } });
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    await sleep(3000);
    if ((await agentTexts(p)).length > before && !(await p.locator(".msg.thinking").count())) break;
  }
  await sleep(4000);
  await chatShot(p, "03-loan-4-chat-after-approval.png");
  if (pi) await operateShot(pi, "03-loan-5-operate-after-approval.png");
  await p.close();
}

if (run("other")) {
  // A request no tool can handle -> the agent hands over to a human (user task in Tasklist)
  const p = await openChat();
  await p.fill("#chat-text", "Could you please store my tax documents somewhere safe for me? I will send them tomorrow.");
  await p.press("#chat-text", "Enter");
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const lis = await p.$$eval("#trace-events li", (els) => els.map((e) => e.innerText));
    if (lis.some((t) => /Handle other|Other inquiries/i.test(t) && /ACTIVE/.test(t))) break;
    await sleep(2000);
  }
  await sleep(3000);
  await chatShot(p, "07-other-chat.png");
  const pi = await piKey(p);
  results.other = pi;
  if (pi) await operateShot(pi, "07-other-operate.png");
  await p.close();
}

if (run("clarify")) {
  const p = await openChat();
  await say(p, "Hi");
  await chatShot(p, "04-clarify-1-question.png");
  await say(p, "I would like to know the balance of my checking account. My customer id is 42.", { expect: /5,?000/ });
  await chatShot(p, "04-clarify-2-answer.png");
  const pi = await piKey(p);
  results.clarify = pi;
  if (pi) await operateShot(pi, "04-clarify-operate.png");
  await p.close();
}

async function override(kind, label, expect, prefix) {
  // Start a loan request: the agent then waits for a human underwriter, i.e. it is still running when the override arrives
  const p = await openChat();
  const old = await taskKeys("Loan approval");
  await p.fill("#chat-text", "I'd like to apply for a personal loan of €5,000 for 24 months. My customer id is 42.");
  await p.press("#chat-text", "Enter");
  await waitForUserTask("Loan approval", old);
  await sleep(3000);
  const pi = await piKey(p);
  const admin = await ctx.newPage();
  await admin.goto(`${WEBSITE}/admin`);
  await admin.waitForSelector(".instance-card");
  await sleep(1500);
  await admin.screenshot({ path: `${OUT}/${prefix}-1-admin.png` });
  await admin.locator(`.instance-card[data-key="${pi}"] .btn-${kind}`).click();
  await sleep(1500);
  await admin.screenshot({ path: `${OUT}/${prefix}-2-admin-fired.png` });
  await admin.close();
  await p.bringToFront();
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if ((await agentTexts(p)).some((t) => expect.test(t))) break;
    await sleep(2000);
  }
  await sleep(4000);
  await chatShot(p, `${prefix}-3-chat.png`);
  results[label] = pi;
  await operateShot(pi, `${prefix}-4-operate.png`);
  await p.close();
}

if (run("fraud")) await override("fraud", "fraud", /Suspicious activity/i, "05-fraud");
if (run("block")) await override("block", "block", /blocked/i, "06-block");

if (run("tasklist")) {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(TASKLIST);
  await loginIfNeeded(page);
  await dismissPopups(page);
  await sleep(4000);
  await page.screenshot({ path: `${OUT}/08-tasklist.png` });
  await page.close();
}

console.log("process instances:", JSON.stringify(results, null, 2));
await browser.close();
