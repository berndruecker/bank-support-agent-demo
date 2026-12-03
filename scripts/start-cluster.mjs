// Starts a local Camunda 8.10 cluster (c8run via c8ctl) with the values of .env available as connector secrets.
// The connector runtime only exposes environment variables that start with SECRET_, so ANTHROPIC_API_KEY
// becomes SECRET_ANTHROPIC_API_KEY, which the models read as {{secrets.ANTHROPIC_API_KEY}}.
//
//   node scripts/start-cluster.mjs [extra c8ctl args]
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.env");
const env = { ...process.env };
let n = 0;
for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (!m || line.trim().startsWith("#") || m[2] === "") continue;
  env[`SECRET_${m[1]}`] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  n++;
}
console.log(`Loaded ${n} secrets from .env, starting Camunda 8.10 ...`);
spawn("c8ctl", ["cluster", "start", "8.10", ...process.argv.slice(2)], { stdio: "inherit", env, shell: true })
  .on("exit", (code) => process.exit(code ?? 0));
