# How to run the demo

This gets you from a fresh clone to a working chat with the banking support agent, running locally on **Camunda 8.10**.

```
Browser ── bank website (:9400) ── Camunda 8.10 (c8run :8080) ──┬── Mock MCP server  (:9201)  account tools
                                    banking-support-agent.bpmn  ├── Card agent (A2A)   (:8000)  Python / LangChain
                                    + AI Agent connector        └── Anthropic API (Claude)      LLM
```

## 1. Prerequisites

| Tool | Version | Used for |
|------|---------|----------|
| Node.js | 22.18+ | `c8ctl` (Camunda CLI), screenshots |
| `c8ctl` | 4.6.1+ | start the local cluster, deploy the models (`npm install -g @camunda8/cli`) |
| Java | 21+ | needed by c8run (started via `c8ctl`) |
| Python | 3.11+ | bank website, mock MCP server, card agent |
| Anthropic API key | | the LLM used by the agents (other providers: see below) |

## 2. Configure secrets

```shell
cp .env.example .env     # then fill in ANTHROPIC_API_KEY
```

The variables in `.env` are used as connector secrets (`{{secrets.NAME}}` in the BPMN). The connector runtime only exposes environment variables that start with `SECRET_`, so they must be passed on **with that prefix, in the environment of the process that starts the cluster**. The helper script in the next step does that for you.

## 3. Start Camunda 8.10

```shell
node scripts/start-cluster.mjs      # reads .env, adds the SECRET_ prefix, runs: c8ctl cluster start 8.10
```

Operate: <http://localhost:8080/operate> (login `demo` / `demo`). Check with `c8ctl cluster status`.

*Prefer Docker?* Use the official [Camunda 8.10 Docker Compose distribution](https://docs.camunda.io/docs/self-managed/quickstart/developer-quickstart/docker-compose/install-start/) (this is how the [walkthrough](WALKTHROUGH.md) was recorded). Give the `connectors` service the secrets from `.env` with the `SECRET_` prefix (e.g. in its `connector-secrets.txt` or environment), and because the connectors run in a container, point them at the host:

- `CHAT_BACKEND_BASE_URL=http://host.docker.internal:9400`
- `ACCOUNT_MCP_URL=http://host.docker.internal:9201/sse`
- `CARD_AGENT_A2A_URL=http://host.docker.internal:8000/a2a/`

Also start the card agent with `A2A_PUBLIC_URL=http://host.docker.internal:8000/a2a/`: the A2A client calls the URL that the agent card advertises, not the one you configured. The bank website then needs `CAMUNDA_REST_ADDRESS` pointing at the orchestration container (default login `demo`/`demo`).

## 4. Start the services (one terminal each)

**Bank website** – the fake bank with chat widget, live process trace and admin page:

```shell
cd bank-website
pip install -r requirements.txt
python main.py                      # http://localhost:9400   (admin: /admin)
```

Optional settings: `CAMUNDA_REST_ADDRESS` (default `http://localhost:8080`), `CAMUNDA_USERNAME` / `CAMUNDA_PASSWORD` (default `demo`/`demo`), `PORT`.

The website also runs two tiny **mock job workers** in the background: `noop` (completes the placeholder tasks) and `echo` (loan risk assessment). Set `NOOP_WORKER=false` to disable them.

**Mock MCP server** – account management tools with hard-coded customer data:

```shell
cd python-agents/account-management-mcp
pip install -r requirements.txt
python mock_mcp_server.py           # SSE endpoint http://localhost:9201/sse
```

**Card agent (A2A)** – Python/LangChain agent called through Camunda's **A2A Client connector**:

```shell
cd python-agents/credit-card-support-a2a
pip install -r requirements.txt
export ANTHROPIC_API_KEY=...        # PowerShell: $env:ANTHROPIC_API_KEY = "..."  (or OPENAI_API_KEY, see below)
python credit_card_loss_agent.py    # http://localhost:8000
```

Check it: `curl http://localhost:8000/a2a/.well-known/agent-card.json`

> Camunda's A2A Client currently speaks A2A protocol **0.3**, so `a2a-sdk` is pinned to `0.3.x` (and LangChain to `0.3.x`). The agent runs uvicorn with `--http h11`; with `httptools` the Java HTTP client's request body gets lost.

## 5. Deploy the processes

```shell
c8ctl deploy camunda-solution
```

If you have several `c8ctl` profiles, add `--profile=<local profile>` so you don't deploy to the wrong cluster.

## 6. Try it

Open <http://localhost:9400>, click **Need help?** and try (toggle the process trace with the grid icon):

| Message | What happens |
|---------|--------------|
| `What are my account details? Customer id 42` | agent calls the account support agent, which uses MCP tools |
| `Please report my credit card 5664 as stolen for quick replacement` | agent calls the card agent via A2A |
| `I'd like to apply for a personal loan of €5,000 for 24 months. My customer id is 42.` | loan support agent starts the loan application, which waits for a *Loan approval* user task in Tasklist (long-term memory and vector search are stubbed with `noop`) |
| `Hi` | ambiguous → agent asks a clarifying question and waits for your answer |

Open <http://localhost:9400/admin> to see running conversations and to **flag fraud** or **block a customer**: this interrupts the AI agent from the outside through BPMN event subprocesses, with a manual review step in Tasklist.

See the [walkthrough](WALKTHROUGH.md) for what each scenario looks like, with screenshots from Operate.

## Local chat only

The only channel this guide uses is the **chat on the local bank website**. The email channel (Gmail), the phone/RPA/loan-underwriting side paths and the third-party webhook in the communication sub-processes are not needed; their secrets are placeholders in `.env.example`.

## Use a different LLM provider

The model **key and name** are secrets (`ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`), so you can change those without touching the models. The **provider** itself is a fixed choice in the AI Agent element template and cannot be switched through a secret. To use OpenAI, Bedrock, Gemini, etc., open these four elements in the Modeler and change the *Model provider* (re-enter the key/model there, ideally as secrets again):

- `banking-support-agent`: *Customer Support Agent*
- `account-support-agent`: *Account Support*
- `loan-support-agent`: the AI Agent subprocess (`Subprocess_AvailableTools`) and the *Agent as a Judge* task

Set the provider fields on the AI Agent element in the Modeler (model provider dropdown), then redeploy with `c8ctl deploy camunda-solution`. See the [model providers](https://docs.camunda.io/docs/components/connectors/out-of-the-box-connectors/agentic-ai-aiagent-model-providers/) documentation. The card agent (Python) uses Anthropic when `ANTHROPIC_API_KEY` is set and OpenAI otherwise (`LLM_PROVIDER`, `LLM_MODEL` override this).

> **Claude tip:** do not ask Claude models to write out their chain of thought in the system prompt (e.g. a `<thinking>` output format). Current models can answer such prompts with `stopReason=refusal`, which the agent connector reports as *"Model response was blocked by provider content filtering"*. The loan agent prompt therefore asks for tool calls or the final answer only.

## What is real and what is mocked

| Real | Mocked |
|------|--------|
| Camunda 8.10, AI Agent, MCP Client and A2A Client connectors | Customer data and accounts (`mock_mcp_server.py`) |
| LLM calls (Anthropic API) | `Load customer master data` (database) → `noop` job worker |
| Message correlation and process trace (Camunda REST) | Loan knowledge base / memory → `noop` returning `[]` |

## Troubleshooting

- **Chat gets no answer / `message-not-correlated`** – the website logs correlation diagnostics. Check that `banking-support-agent` is deployed and the cluster was started with the secrets.
- **Incident on the AI agent** – check `ANTHROPIC_API_KEY` and that `ANTHROPIC_MODEL` is a model your key can use.
- **Incident on a connector with `secrets.X` missing** – the variable wasn't in the environment when the cluster started. Restart the cluster from a shell where `.env` is loaded.
- **MCP / A2A errors** – verify `http://localhost:9201/sse` and `http://localhost:8000/a2a/.well-known/agent-card.json` respond.

## Regenerate the screenshots

See [scripts/screenshots](scripts/screenshots/README.md).
