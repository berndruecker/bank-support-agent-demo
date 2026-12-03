# How to run the demo

This gets you from a fresh clone to a working chat with the banking support agent, running locally on **Camunda 8.10**.

```
Browser ── bank website (:9400) ── Camunda 8.10 (c8run :8080) ──┬── Mock MCP server  (:9201)  account tools
                                    banking-support-agent.bpmn  ├── Card agent (A2A)   (:8000)  Python / LangChain
                                    + AI Agent connector        └── AWS Bedrock (Claude)        LLM
```

## 1. Prerequisites

| Tool | Version | Used for |
|------|---------|----------|
| Node.js | 22.18+ | `c8ctl` (Camunda CLI), screenshots |
| `c8ctl` | 4.6.1+ | start the local cluster, deploy the models (`npm install -g @camunda8/cli`) |
| Java | 21+ | needed by c8run (started via `c8ctl`) |
| Python | 3.11+ | bank website, mock MCP server, card agent |
| AWS account with Bedrock | Claude model access enabled in `us-east-1` | the LLM used by the agents |
| OpenAI API key | | only for the Python card agent |

> The agents use AWS Bedrock by default. You can switch the model provider in the AI Agent elements (Anthropic, OpenAI, ...) in the Modeler.

## 2. Configure secrets

```shell
cp .env.example .env     # then fill in the AWS keys (and OPENAI_API_KEY)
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

## What is real and what is mocked

| Real | Mocked |
|------|--------|
| Camunda 8.10, AI Agent, MCP Client and A2A Client connectors | Customer data and accounts (`mock_mcp_server.py`) |
| LLM calls (Bedrock) | `Load customer master data` (database) → `noop` job worker |
| Message correlation and process trace (Camunda REST) | Loan knowledge base / memory → `noop` returning `[]` |

## Troubleshooting

- **Chat gets no answer / `message-not-correlated`** – the website logs correlation diagnostics. Check that `banking-support-agent` is deployed and the cluster was started with the secrets.
- **Incident on the AI agent** – check the Bedrock keys and that Claude model access is enabled in the region used in the BPMN.
- **Incident on a connector with `secrets.X` missing** – the variable wasn't in the environment when the cluster started. Restart the cluster from a shell where `.env` is loaded.
- **MCP / A2A errors** – verify `http://localhost:9201/sse` and `http://localhost:8000/a2a/.well-known/agent-card.json` respond.

## Regenerate the screenshots

See [scripts/screenshots](scripts/screenshots/README.md).
