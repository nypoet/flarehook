#!/usr/bin/env node
// Finds the D1 database named in the build output (creating it if needed) and
// writes its ID into dist/<worker>/wrangler.json. Used by the deploy workflow so
// the committed wrangler.jsonc never has to contain an account-specific ID.
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const wrangler = path.resolve("node_modules/.bin/wrangler");
const run = (args) =>
  execFileSync(wrangler, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const workerDir = readdirSync("dist", { withFileTypes: true }).find(
  (d) => d.isDirectory() && d.name !== "client",
);
if (!workerDir) throw new Error("No Worker build found in dist/. Run the build first.");
const configPath = path.join("dist", workerDir.name, "wrangler.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const binding = config.d1_databases?.find((d) => d.binding === "DB");
if (!binding) throw new Error("DB binding is missing from the build output");

const name = process.env.D1_DATABASE_NAME || binding.database_name;
const find = () => JSON.parse(run(["d1", "list", "--json"])).find((db) => db.name === name);

let db = find();
if (!db) {
  console.log(`Creating D1 database "${name}"`);
  run(["d1", "create", name]);
  db = find();
}
if (!db?.uuid) throw new Error(`Could not resolve D1 database "${name}"`);

binding.database_name = name;
binding.database_id = db.uuid;
writeFileSync(configPath, JSON.stringify(config));
console.log(`Using D1 database "${name}"`);
console.log(`Wrote database ID to ${configPath}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `config=${configPath}\n`);
