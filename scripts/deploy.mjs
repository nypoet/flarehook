#!/usr/bin/env node
// Deploys a built Flarehook: resolves the D1 database, applies migrations and
// runs `wrangler deploy` with the build output in dist/. Run `vite build` first;
// `pnpm run deploy` does both.
//
// The committed wrangler.jsonc has no database_id. If the build output has
// none either, the database is looked up by name and created if it does not
// exist, and its ID is written into dist/<worker>/wrangler.json only.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const wrangler = path.resolve("node_modules/.bin/wrangler");
const capture = (args) =>
  execFileSync(wrangler, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const run = (args) => execFileSync(wrangler, args, { stdio: "inherit" });

const workerDir = readdirSync("dist", { withFileTypes: true }).find(
  (d) => d.isDirectory() && d.name !== "client",
);
if (!workerDir) throw new Error("No Worker build found in dist/. Run `pnpm build` first.");
const configPath = path.join("dist", workerDir.name, "wrangler.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const binding = config.d1_databases?.find((d) => d.binding === "DB");
if (!binding) throw new Error("The DB binding is missing from the build output.");

if (binding.database_id) {
  console.log(`Using D1 database ${binding.database_id} from the config`);
} else {
  const name = process.env.D1_DATABASE_NAME || binding.database_name;
  const find = () => JSON.parse(capture(["d1", "list", "--json"])).find((db) => db.name === name);
  let db = find();
  if (!db) {
    console.log(`Creating D1 database "${name}"`);
    capture(["d1", "create", name]);
    db = find();
  }
  if (!db?.uuid) throw new Error(`Could not resolve D1 database "${name}".`);
  binding.database_name = name;
  binding.database_id = db.uuid;
  writeFileSync(configPath, JSON.stringify(config));
  console.log(`Using D1 database "${name}"`);
}

run(["d1", "migrations", "apply", "DB", "--remote", "--config", configPath]);
run(["deploy", "--config", configPath]);
