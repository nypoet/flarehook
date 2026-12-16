#!/usr/bin/env node
// Sets up Cloudflare Access for a deployed Flarehook Worker.
//
//   CLOUDFLARE_API_TOKEN=... pnpm run setup:access -- --email you@example.com
//
// Options:
//   --email <address>    Who may sign in to the dashboard. Repeat for several.
//   --hostname <host>    Flarehook's hostname. Default: <worker>.<subdomain>.workers.dev
//   --worker <name>      Worker name. Default: "name" in wrangler.jsonc
//   --dry-run            Show what would change without changing anything.
//
// The API token needs these permissions:
//   Account > Access: Apps and Policies > Edit
//   Account > Access: Organizations, Identity Providers, and Groups > Read
//   Account > Workers Scripts > Edit
// Set CLOUDFLARE_ACCOUNT_ID if the token can access more than one account.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { setupAccess } from "./lib/access-setup.mjs";

const API = "https://api.cloudflare.com/client/v4";

function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

// pnpm passes a leading "--" through to the script.
const args = process.argv.slice(2);
if (args[0] === "--") args.shift();

let values;
try {
  ({ values } = parseArgs({
    args,
    options: {
      email: { type: "string", multiple: true, default: [] },
      hostname: { type: "string" },
      worker: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  }));
} catch (err) {
  fail(`${err.message}\nRun with --help to see the options.`);
}

if (values.help) {
  const header = readFileSync(new URL(import.meta.url), "utf8")
    .split("\n")
    .slice(1);
  const usage = header.slice(
    0,
    header.findIndex((line) => !line.startsWith("//")),
  );
  console.log(usage.map((line) => line.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(0);
}

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) {
  fail(
    "Set CLOUDFLARE_API_TOKEN to an API token with the permissions listed in scripts/setup-access.mjs.\n" +
      "Create one under My Profile > API Tokens > Create Token > Create Custom Token.",
  );
}

async function request(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const errors = (data.errors ?? []).map((e) => `${e.code}: ${e.message}`).join("; ");
    const hint =
      res.status === 403 || res.status === 401
        ? " The API token is missing a permission listed in scripts/setup-access.mjs."
        : "";
    throw new Error(`${method} ${path} failed (${res.status}) ${errors}.${hint}`);
  }
  return data.result;
}

async function accountId() {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID;
  const accounts = await request("GET", "/accounts");
  if (accounts.length === 1) return accounts[0].id;
  fail(
    `The token can access ${accounts.length} accounts. Set CLOUDFLARE_ACCOUNT_ID to one of:\n` +
      accounts.map((a) => `  ${a.id}  ${a.name}`).join("\n"),
  );
}

function workerName() {
  if (values.worker) return values.worker;
  try {
    const config = readFileSync("wrangler.jsonc", "utf8");
    const match = config.match(/^\s*"name"\s*:\s*"([^"]+)"/m);
    if (match) return match[1];
  } catch {
    // Fall through to the error below.
  }
  fail("Could not read the Worker name from wrangler.jsonc. Pass it with --worker.");
}

try {
  const account = await accountId();
  const api = (method, path, body) => request(method, `/accounts/${account}${path}`, body);
  const worker = workerName();

  let hostname = values.hostname;
  if (!hostname) {
    const { subdomain } = await api("GET", "/workers/subdomain");
    hostname = `${worker}.${subdomain}.workers.dev`;
  }
  console.log(`Setting up Cloudflare Access for https://${hostname}`);

  const result = await setupAccess({
    api,
    hostname,
    worker,
    emails: values.email,
    dryRun: values["dry-run"],
    log: (line) => console.log(`  ${line}`),
  });

  for (const warning of result.warnings) console.warn(`\nWarning: ${warning}`);
  if (!values["dry-run"]) {
    console.log(`\nDone. Open https://${hostname} and sign in with ${values.email.join(" or ")}.`);
    console.log("Changes can take a minute to apply.");
  }
} catch (err) {
  fail(err.message);
}
