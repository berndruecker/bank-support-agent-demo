# Screenshots

Regenerates the images in `pics/screenshots/` with [Playwright](https://playwright.dev).

```shell
cd scripts/screenshots
npm install
npm run install-browser

# website screenshots – needs only the bank website running (python main.py), no Camunda, no LLM
npm run capture:website

# Operate screenshots – needs a cluster with the processes deployed (login demo/demo, plain c8run)
npm run capture:operate
```

The website shots use **canned data** (see `MOCK` in `capture.mjs`), so they look the same on every run.
Operate shots are taken from the live cluster; if Operate redirects to an external login the step is skipped.
Env overrides: `WEBSITE_URL`, `OPERATE_URL`, `CAMUNDA_USERNAME`, `CAMUNDA_PASSWORD`.

## Walkthrough screenshots

`walkthrough.mjs` runs the scenarios of [WALKTHROUGH.md](../../WALKTHROUGH.md) against the **real** stack (website, Camunda, card agent, MCP server and a valid LLM key; it costs a few LLM calls) and writes `pics/walkthrough/*.png`:

```shell
WEBSITE_URL=http://localhost:9400 OPERATE_URL=http://localhost:8080/operate node walkthrough.mjs [account card loan clarify other fraud block tasklist]
```

Without arguments it runs all scenarios. It completes the *Loan approval* user task through the API; the admin override scenarios fire while the loan agent is still waiting. Start from a clean cluster so Tasklist only shows this run's tasks.
