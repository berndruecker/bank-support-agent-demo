"""Bank-website backend — FastAPI on port 9400.

Bridges the fake bank website to Camunda c8run for the bank-support-agent demo.

Endpoints:
- GET  /                                              → serves static/index.html
- GET  /static/*                                      → static assets
- POST /api/chat/send                                 → publishes message to Camunda
- GET  /api/chat/{cid}/stream                         → SSE: agent replies
- GET  /api/chat/{cid}/trace                          → SSE: live BPMN element-instance events
- POST /api/channels/{ch}/conversations/{cid}/messages/{mid}
                                                      → BPMN reply task POSTs here
- GET  /healthz
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
import uuid
from collections import defaultdict
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse

logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(name)s | %(message)s")
log = logging.getLogger("bank-website")

# Configurable via environment (defaults match a local c8run cluster)
CAMUNDA_REST = os.getenv("CAMUNDA_REST_ADDRESS", "http://localhost:8080")
CAMUNDA_AUTH = (os.getenv("CAMUNDA_USERNAME", "demo"), os.getenv("CAMUNDA_PASSWORD", "demo"))
CHANNEL_UUID = "2afef382-db76-4151-a6a3-079b58f0205f"
CHAT_MESSAGE_NAME = f"io.camunda.chat.message.{CHANNEL_UUID}"
STATIC_DIR = Path(__file__).parent / "static"


class ChatMessage(BaseModel):
    conversationUUID: str
    text: str


class AgentReplyPayload(BaseModel):
    subject: str | None = None
    text: str | None = None
    message: str | None = None


CONVERSATIONS: dict[str, list[dict[str, Any]]] = defaultdict(list)
MESSAGE_QUEUES: dict[str, asyncio.Queue] = {}
TRACE_QUEUES: dict[str, asyncio.Queue] = {}
CID_TO_PI: dict[str, str] = {}
TRACE_TASKS: dict[str, asyncio.Task] = {}


def _msg_queue(cid: str) -> asyncio.Queue:
    if cid not in MESSAGE_QUEUES:
        MESSAGE_QUEUES[cid] = asyncio.Queue(maxsize=256)
    return MESSAGE_QUEUES[cid]


def _trace_queue(cid: str) -> asyncio.Queue:
    if cid not in TRACE_QUEUES:
        TRACE_QUEUES[cid] = asyncio.Queue(maxsize=512)
    return TRACE_QUEUES[cid]


async def publish_chat_message(conversation_uuid: str, text: str) -> dict[str, Any]:
    message_id = str(uuid.uuid4())
    variables = {
        "channelUUID": CHANNEL_UUID,
        "conversationUUID": conversation_uuid,
        "message": {
            "id": message_id,
            "parts": [{"content": text}],
        },
    }
    body = {
        "name": CHAT_MESSAGE_NAME,
        "correlationKey": conversation_uuid,
        "variables": variables,
        "timeToLive": 0,
    }
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(
            f"{CAMUNDA_REST}/v2/messages/publication",
            json=body,
            auth=CAMUNDA_AUTH,
        )
    if r.status_code >= 300:
        log.error("Camunda publish failed: %s %s", r.status_code, r.text)
        raise HTTPException(status_code=502, detail=f"Camunda publish failed: {r.text}")
    data = r.json() if r.text else {}
    log.info("Published message cid=%s id=%s pi=%s", conversation_uuid, message_id, data.get("processInstanceKey"))
    return {"messageId": message_id, **data}


async def search_process_instance(conversation_uuid: str) -> str | None:
    """Find latest process instance with matching conversationUUID variable."""
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(
            f"{CAMUNDA_REST}/v2/variables/search",
            json={
                "filter": {"name": "conversationUUID", "value": f'"{conversation_uuid}"'},
                "sort": [{"field": "scopeKey", "order": "DESC"}],
                "page": {"limit": 5},
            },
            auth=CAMUNDA_AUTH,
        )
    if r.status_code >= 300:
        return None
    items = r.json().get("items", [])
    for v in items:
        pi = v.get("processInstanceKey")
        if pi:
            return str(pi)
    return None


async def wait_for_process_instance(
    conversation_uuid: str,
    timeout_seconds: float = 8.0,
    interval_seconds: float = 0.8,
) -> str | None:
    """Wait briefly for exported/searchable variables to catch up after publication."""
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        pi_key = await search_process_instance(conversation_uuid)
        if pi_key:
            return pi_key
        await asyncio.sleep(interval_seconds)
    return None


async def message_correlation_diagnostics(conversation_uuid: str) -> dict[str, Any]:
    diagnostics: dict[str, Any] = {
        "messageName": CHAT_MESSAGE_NAME,
        "conversationUUID": conversation_uuid,
        "matchingConversationVariables": 0,
        "messageSubscriptionsForConversation": 0,
        "messageSubscriptionsTotal": 0,
        "deployedStartProcessVersions": [],
    }
    async with httpx.AsyncClient(timeout=10.0) as client:
        try:
            vars_resp = await client.post(
                f"{CAMUNDA_REST}/v2/variables/search",
                json={
                    "filter": {"name": "conversationUUID", "value": f'"{conversation_uuid}"'},
                    "page": {"limit": 10},
                },
                auth=CAMUNDA_AUTH,
            )
            if vars_resp.status_code < 300:
                diagnostics["matchingConversationVariables"] = len(vars_resp.json().get("items", []))
        except Exception:
            pass

        try:
            subs_resp = await client.post(
                f"{CAMUNDA_REST}/v2/message-subscriptions/search",
                json={
                    "filter": {"messageName": CHAT_MESSAGE_NAME, "correlationKey": conversation_uuid},
                    "page": {"limit": 20},
                },
                auth=CAMUNDA_AUTH,
            )
            if subs_resp.status_code < 300:
                diagnostics["messageSubscriptionsForConversation"] = len(subs_resp.json().get("items", []))
        except Exception:
            pass

        try:
            subs_all_resp = await client.post(
                f"{CAMUNDA_REST}/v2/message-subscriptions/search",
                json={"filter": {"messageName": CHAT_MESSAGE_NAME}, "page": {"limit": 20}},
                auth=CAMUNDA_AUTH,
            )
            if subs_all_resp.status_code < 300:
                diagnostics["messageSubscriptionsTotal"] = len(subs_all_resp.json().get("items", []))
        except Exception:
            pass

        try:
            defs_resp = await client.post(
                f"{CAMUNDA_REST}/v2/process-definitions/search",
                json={"filter": {"processDefinitionId": "banking-support-agent"}, "page": {"limit": 10}},
                auth=CAMUNDA_AUTH,
            )
            if defs_resp.status_code < 300:
                versions = [
                    item.get("version")
                    for item in defs_resp.json().get("items", [])
                    if item.get("processDefinitionId") == "banking-support-agent"
                ]
                diagnostics["deployedStartProcessVersions"] = sorted(v for v in versions if v is not None)
        except Exception:
            pass

    return diagnostics


async def poll_trace(cid: str, pi_key: str) -> None:
    seen: set[str] = set()
    queue = _trace_queue(cid)
    log.info("Trace start cid=%s pi=%s", cid, pi_key)
    deadline = time.monotonic() + 300
    async with httpx.AsyncClient(timeout=10.0) as client:
        while time.monotonic() < deadline:
            try:
                r = await client.post(
                    f"{CAMUNDA_REST}/v2/element-instances/search",
                    json={
                        "filter": {"processInstanceKey": pi_key},
                        "sort": [{"field": "startDate", "order": "ASC"}],
                        "page": {"limit": 200},
                    },
                    auth=CAMUNDA_AUTH,
                )
                if r.status_code < 300:
                    items = r.json().get("items", [])
                    for it in items:
                        key = str(it.get("elementInstanceKey", ""))
                        sig = f"{key}:{it.get('state')}"
                        if sig in seen:
                            continue
                        seen.add(sig)
                        evt = {
                            "key": key,
                            "elementId": it.get("elementId"),
                            "elementName": it.get("elementName"),
                            "type": it.get("type"),
                            "state": it.get("state"),
                            "startDate": it.get("startDate"),
                            "endDate": it.get("endDate"),
                            "processInstanceKey": str(it.get("processInstanceKey", "")),
                            "processDefinitionId": it.get("processDefinitionId"),
                        }
                        try:
                            queue.put_nowait(evt)
                        except asyncio.QueueFull:
                            pass
                    pi_done = any(
                        str(it.get("elementInstanceKey")) == pi_key
                        and it.get("state") in ("COMPLETED", "TERMINATED")
                        for it in items
                    )
                    if pi_done:
                        log.info("Trace stop cid=%s pi=%s reason=terminal", cid, pi_key)
                        break
            except Exception as e:
                log.warning("Trace poll error cid=%s: %s", cid, e)
            await asyncio.sleep(1.5)



# ---------------------------------------------------------------------------
# Mock job workers for the demo's `noop` and `echo` service tasks
# ---------------------------------------------------------------------------
# Several tasks in the BPMN models (customer master data, loan knowledge base, ...) are mocked with the
# job type "noop" (completed as-is); the loan risk assessment uses "echo" (returns its input). Set NOOP_WORKER=false to run your own worker instead.
NOOP_WORKER_ENABLED = os.getenv("NOOP_WORKER", "true").lower() != "false"


async def noop_worker(job_type: str = "noop") -> None:
    # "noop" completes without output; "echo" returns its `input` variable as `output`
    log.info("mock job worker started (job type '%s')", job_type)
    async with httpx.AsyncClient(timeout=30.0) as client:
        while True:
            try:
                resp = await client.post(
                    f"{CAMUNDA_REST}/v2/jobs/activation",
                    json={"type": job_type, "worker": f"bank-website-{job_type}", "timeout": 30000,
                          "maxJobsToActivate": 20, "requestTimeout": 10000},
                    auth=CAMUNDA_AUTH,
                )
                resp.raise_for_status()
                for job in resp.json().get("jobs", []):
                    variables = {"output": job.get("variables", {}).get("input")} if job_type == "echo" else {}
                    await client.post(f"{CAMUNDA_REST}/v2/jobs/{job['jobKey']}/completion",
                                      json={"variables": variables}, auth=CAMUNDA_AUTH)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # cluster not up yet, etc.
                log.warning("noop worker: %s - retrying in 3s", exc)
                await asyncio.sleep(3)


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("bank-website up on port 9400; CAMUNDA_REST=%s", CAMUNDA_REST)
    mock_tasks = [asyncio.create_task(noop_worker(t)) for t in ("noop", "echo")] if NOOP_WORKER_ENABLED else []
    yield
    for t in mock_tasks:
        t.cancel()
    for t in TRACE_TASKS.values():
        t.cancel()


app = FastAPI(title="Camunda Bank — Demo", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
def root():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/healthz")
def healthz():
    return {"ok": True, "conversations": len(CONVERSATIONS), "trace_tasks": len(TRACE_TASKS)}


@app.post("/api/chat/send")
async def chat_send(msg: ChatMessage):
    user_record = {
        "role": "user",
        "text": msg.text,
        "timestamp": time.time(),
    }
    CONVERSATIONS[msg.conversationUUID].append(user_record)

    queue = _msg_queue(msg.conversationUUID)
    queue.put_nowait({"event": "user-message", **user_record})

    result = await publish_chat_message(msg.conversationUUID, msg.text)
    pi_key = result.get("processInstanceKey")
    if not pi_key:
        pi_key = await wait_for_process_instance(msg.conversationUUID)
    if not pi_key:
        # Follow-up messages may correlate to the same running conversation instance.
        pi_key = CID_TO_PI.get(msg.conversationUUID)
    if not pi_key:
        diagnostics = await message_correlation_diagnostics(msg.conversationUUID)
        log.error(
            "No process instance correlated cid=%s messageKey=%s diagnostics=%s",
            msg.conversationUUID,
            result.get("messageKey"),
            diagnostics,
        )
        raise HTTPException(
            status_code=502,
            detail={
                "error": "message-not-correlated",
                "message": (
                    "Camunda accepted the message, but it neither started a new process nor "
                    "correlated to a known instance for this conversationUUID."
                ),
                "messageKey": result.get("messageKey"),
                "diagnostics": diagnostics,
            },
        )

    if pi_key:
        pi_key = str(pi_key)
        CID_TO_PI[msg.conversationUUID] = pi_key
        if msg.conversationUUID not in TRACE_TASKS or TRACE_TASKS[msg.conversationUUID].done():
            TRACE_TASKS[msg.conversationUUID] = asyncio.create_task(
                poll_trace(msg.conversationUUID, pi_key)
            )

    return {"ok": True, "messageId": result.get("messageId"), "processInstanceKey": pi_key}


@app.get("/api/chat/{cid}/stream")
async def chat_stream(cid: str, request: Request):
    queue = _msg_queue(cid)

    async def gen():
        for past in CONVERSATIONS.get(cid, []):
            yield {"event": "history", "data": json.dumps(past)}
        while True:
            if await request.is_disconnected():
                break
            try:
                evt = await asyncio.wait_for(queue.get(), timeout=15.0)
                yield {"event": evt.get("event", "message"), "data": json.dumps(evt)}
            except asyncio.TimeoutError:
                yield {"event": "ping", "data": "{}"}

    return EventSourceResponse(gen())


@app.get("/api/chat/{cid}/trace")
async def chat_trace(cid: str, request: Request):
    queue = _trace_queue(cid)

    async def gen():
        while True:
            if await request.is_disconnected():
                break
            try:
                evt = await asyncio.wait_for(queue.get(), timeout=15.0)
                yield {"event": "trace", "data": json.dumps(evt)}
            except asyncio.TimeoutError:
                yield {"event": "ping", "data": "{}"}

    return EventSourceResponse(gen())


@app.post("/api/channels/{channel_uuid}/conversations/{conversation_uuid}/messages/{message_id}")
@app.put("/api/channels/{channel_uuid}/conversations/{conversation_uuid}/messages/{message_id}")
async def agent_reply(channel_uuid: str, conversation_uuid: str, message_id: str, request: Request):
    raw = await request.body()
    try:
        body = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        body = {"text": raw.decode("utf-8", errors="replace")}

    parts = body.get("parts") or []
    text = ""
    msg_type = "text"
    if parts and isinstance(parts, list):
        text = parts[0].get("content", "") if isinstance(parts[0], dict) else str(parts[0])
        msg_type = parts[0].get("type", "text") if isinstance(parts[0], dict) else "text"
    if not text:
        text = body.get("text") or body.get("message") or body.get("content") or ""
    sender = body.get("senderUsername") or "Camunda"
    is_thinking = msg_type == "thinking"

    record = {
        "role": "agent",
        "sender": sender,
        "type": msg_type,
        "text": text,
        "messageId": message_id,
        "timestamp": time.time(),
        "thinking": is_thinking,
    }
    CONVERSATIONS[conversation_uuid].append(record)
    queue = _msg_queue(conversation_uuid)
    try:
        queue.put_nowait({"event": "agent-message", **record})
    except asyncio.QueueFull:
        pass

    log.info(
        "Agent reply cid=%s type=%s text=%r len=%d",
        conversation_uuid,
        msg_type,
        text[:80],
        len(text),
    )
    return JSONResponse({"ok": True})


@app.get("/api/chat/{cid}/messages")
def get_messages(cid: str):
    return {"messages": CONVERSATIONS.get(cid, [])}


# ---------------------------------------------------------------------------
# Admin: list active instances + override events (fraud / customer-block)
# ---------------------------------------------------------------------------

@app.get("/admin")
def admin_page():
    return FileResponse(str(STATIC_DIR / "admin.html"))


class AdminTrigger(BaseModel):
    conversationUUID: str
    event: str  # "fraud" | "block"


async def _camunda_post(client: httpx.AsyncClient, path: str, body: dict) -> dict:
    r = await client.post(f"{CAMUNDA_REST}{path}", json=body, auth=CAMUNDA_AUTH)
    if r.status_code >= 300:
        raise HTTPException(status_code=502, detail=f"Camunda {path}: {r.status_code} {r.text}")
    return r.json() if r.text else {}


@app.get("/api/admin/instances")
async def admin_instances():
    """List active banking-support-agent process instances + their conversationUUIDs."""
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(
            f"{CAMUNDA_REST}/v2/process-instances/search",
            json={
                "filter": {
                    "processDefinitionId": "banking-support-agent",
                    "state": "ACTIVE",
                },
                "sort": [{"field": "startDate", "order": "DESC"}],
                "page": {"limit": 50},
            },
            auth=CAMUNDA_AUTH,
        )
        if r.status_code >= 300:
            raise HTTPException(status_code=502, detail=f"Camunda search: {r.text}")
        items = r.json().get("items", [])

        out = []
        for it in items:
            pi_key = str(it.get("processInstanceKey", ""))
            if not pi_key:
                continue
            vr = await client.post(
                f"{CAMUNDA_REST}/v2/variables/search",
                json={
                    "filter": {"processInstanceKey": pi_key},
                    "page": {"limit": 50},
                },
                auth=CAMUNDA_AUTH,
            )
            cid = customer_name = customer_id = None
            if vr.status_code < 300:
                for v in vr.json().get("items", []):
                    name = v.get("name")
                    val = v.get("value", "")
                    if name == "conversationUUID":
                        cid = val.strip('"') if isinstance(val, str) else val
                    elif name == "supportCase" and isinstance(val, str):
                        try:
                            sc = json.loads(val)
                            cust = sc.get("customer", {})
                            customer_name = cust.get("name")
                            customer_id = cust.get("id")
                        except json.JSONDecodeError:
                            pass

            last_agent = None
            if cid and cid in CONVERSATIONS:
                agents = [
                    m for m in CONVERSATIONS[cid]
                    if m.get("role") == "agent" and not m.get("thinking") and m.get("text")
                ]
                if agents:
                    last_agent = agents[-1]["text"][:140]

            out.append({
                "key": pi_key,
                "conversationUUID": cid,
                "customerName": customer_name,
                "customerId": customer_id,
                "startDate": it.get("startDate"),
                "lastAgentMessage": last_agent,
            })
        return {"instances": out}


@app.post("/api/admin/trigger")
async def admin_trigger(payload: AdminTrigger):
    if payload.event not in ("fraud", "block"):
        raise HTTPException(status_code=400, detail="event must be 'fraud' or 'block'")
    msg_name = "fraud-alert" if payload.event == "fraud" else "customer-block-alert"
    async with httpx.AsyncClient(timeout=10.0) as client:
        await _camunda_post(
            client,
            "/v2/messages/publication",
            {
                "name": msg_name,
                "correlationKey": payload.conversationUUID,
                "variables": {
                    "adminTriggeredAt": time.time(),
                    "triggeredEvent": payload.event,
                },
                "timeToLive": 0,
            },
        )
    log.info("Admin trigger event=%s cid=%s", payload.event, payload.conversationUUID)
    return {"ok": True, "messageName": msg_name}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "9400")), log_level="info")
