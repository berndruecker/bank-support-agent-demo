# Bank website

A fake retail bank with an embedded support chat, wired to the `banking-support-agent` process running on a local Camunda 8 cluster.

- **Customer view** `http://localhost:9400/`: dashboard and chat widget. A message is published as a Camunda message (`io.camunda.chat.message.<channelUUID>`, correlation key = conversation UUID). The agent's replies arrive via the REST connector (`PUT /api/channels/.../messages/...`) and are pushed to the browser by Server-Sent Events.
- **Process trace** (grid icon in the chat header): live element-instance events from `POST /v2/element-instances/search`.
- **Admin view** `http://localhost:9400/admin`: running conversations, buttons to flag fraud or block a customer. They publish messages that trigger the event subprocesses of the BPMN model.

Run it as described in [../HOWTO_RUN.md](../HOWTO_RUN.md). Settings (environment): `CAMUNDA_REST_ADDRESS`, `CAMUNDA_USERNAME`, `CAMUNDA_PASSWORD`, `PORT`.

Limitations: customer data is hard-coded, conversation state is in memory, and there is no authentication on port 9400 - do not expose it publicly.
