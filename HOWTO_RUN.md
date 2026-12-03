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
| OpenAI API key | | only for the Python card agent |

## 2. Configure secrets

```shell
cp .env.example .env     # then fill in ANTHROPIC_API_KEY (and OPENAI_API_KEY for the card agent)
```

All variables in `.env` become connector secrets (`{{secrets.NAME}}` in the BPMN). They must be in the environment **of the process that starts the cluster** – see the header of [.env.example](.env.example).

## 3. Start Camunda 8.10

```shell
# bash / zsh
set -a; . ./.env; set +a; c8ctl cluster start 8.10
```

```powershell
# PowerShell
Get-Content .env | ForEach-Object { if ($_ -match '^\s*([^#=]+)=(.*)$') { Set-Item "env:$($matches[1].Trim())" $matches[2].Trim() } }; c8ctl cluster start 8.10
```

Operate: <http://localhost:8080/operate> (login `demo` / `demo`). Check with `c8ctl cluster status`.

*Prefer Docker?* Use the official [Camunda 8.10 Docker Compose distribution](https://docs.camunda.io/docs/self-managed/quickstart/developer-quickstart/docker-compose/install-start/) and pass the secrets from `.env` to the `connectors` service. In that case set `CHAT_BACKEND_BASE_URL=http://host.docker.internal:9400` and the other two URLs accordingly. (c8run is the path tested for this repo.)

## 4. Start the services (one terminal each)

**Bank website** – the fake bank with chat widget, live process trace and admin page:

```shell
cd bank-website
pip install -r requirements.txt
python main.py                      # http://localhost:9400   (admin: /admin)
```

Optional settings: `CAMUNDA_REST_ADDRESS` (default `http://localhost:8080`), `CAMUNDA_USERNAME` / `CAMUNDA_PASSWORD` (default `demo`/`demo`), `PORT`.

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
export OPENAI_API_KEY=...           # PowerShell: $env:OPENAI_API_KEY = "..."
uvicorn credit_card_loss_agent:app --host 0.0.0.0 --port 8000
```

Check it: `curl http://localhost:8000/a2a/.well-known/agent-card.json`

> Camunda's A2A Client currently speaks A2A protocol **0.3**, so `a2a-sdk` is pinned to `0.3.x`.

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
| `I'd like to apply for a personal loan of €5,000 for 24 months` | loan support agent (long-term memory and vector search are stubbed with `noop`) |
| `Hi` | ambiguous → agent asks a clarifying question and waits for your answer |

Open <http://localhost:9400/admin> to see running conversations and to **flag fraud** or **block a customer**: this interrupts the AI agent from the outside through BPMN event subprocesses, with a manual review step in Tasklist.

## Local chat only

The only channel this guide uses is the **chat on the local bank website**. The email channel (Gmail), the phone/RPA/loan-underwriting side paths and the third-party webhook in the communication sub-processes are not needed; their secrets are placeholders in `.env.example`.

## Use a different LLM provider

The model **key and name** are secrets (`ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`), so you can change those without touching the models. The **provider** itself is a fixed choice in the AI Agent element template and cannot be switched through a secret. To use OpenAI, Bedrock, Gemini, etc., open these four elements in the Modeler and change the *Model provider* (re-enter the key/model there, ideally as secrets again):

- `banking-support-agent`: *Customer Support Agent*
- `account-support-agent`: *Account Support*
- `loan-support-agent`: the AI Agent subprocess (`Subprocess_AvailableTools`) and the *Agent as a Judge* task

Set the provider fields on the AI Agent element in the Modeler (model provider dropdown), then redeploy with `c8ctl deploy camunda-solution`. See the [model providers](https://docs.camunda.io/docs/components/connectors/out-of-the-box-connectors/agentic-ai-aiagent-model-providers/) documentation. The card agent (Python) uses OpenAI via `langchain-openai`; change it in `credit_card_loss_agent.py` if you prefer another provider.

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
