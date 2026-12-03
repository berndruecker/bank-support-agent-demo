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
