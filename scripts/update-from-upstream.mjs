#!/usr/bin/env node
// Updates a copy of Flarehook (for example one made by the Deploy to
// Cloudflare button) to the latest release, as one commit on top of the copy's
// own history. Run by .github/workflows/update-flarehook.yml in the copy.
//
// Kept from the copy:
//   - the Worker "name" and the DB binding's "database_name" and "database_id"
//     in wrangler.jsonc, so the update deploys to the same Worker and database;
//   - the "name" in package.json;
//   - everything under .github/workflows, which the workflow's token may not
//     change.
// Every other file is replaced with the release's version.
//
// Environment:
//   FLAREHOOK_UPSTREAM  Git remote with the releases (default: "upstream").
//   FLAREHOOK_NO_PUSH   Set to commit without pushing (for testing).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const upstream = process.env.FLAREHOOK_UPSTREAM || "upstream";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

/** Removes // and /* *\/ comments and trailing commas outside strings. */
export function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "");
  return m ? m.slice(1).map(Number) : undefined;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** Settings of the copy that the update keeps. */
export function readKept(wranglerText, packageText) {
  const config = parseJsonc(wranglerText);
  const db = config.d1_databases?.find((d) => d.binding === "DB") ?? {};
  return {
    workerName: config.name,
    databaseName: db.database_name,
    databaseId: db.database_id,
    packageName: packageText ? JSON.parse(packageText).name : undefined,
  };
}

/** Writes the kept settings into the release's wrangler.jsonc text. */
export function applyKept(wranglerText, kept) {
  let text = wranglerText;
  const set = (pattern, value, label) => {
    if (!pattern.test(text)) throw new Error(`Could not find ${label} in the new wrangler.jsonc`);
    text = text.replace(pattern, (_m, before) => `${before}${JSON.stringify(value)}`);
  };
  if (kept.workerName) set(/^(\s*"name"\s*:\s*)"[^"]*"/m, kept.workerName, "the Worker name");
  if (kept.databaseName) set(/("database_name"\s*:\s*)"[^"]*"/, kept.databaseName, "database_name");
  if (kept.databaseId) {
    if (/"database_id"\s*:/.test(text)) {
      set(/("database_id"\s*:\s*)"[^"]*"/, kept.databaseId, "database_id");
    } else {
      const binding = /^(\s*)"binding"\s*:\s*"DB",?[^\n]*\n/m;
      const match = binding.exec(text);
      if (!match) throw new Error('Could not find the "DB" binding in the new wrangler.jsonc');
      const line = match[0].trimEnd().endsWith(",") ? match[0] : `${match[0].trimEnd()},\n`;
      text = text.replace(
        binding,
        `${line}${match[1]}"database_id": ${JSON.stringify(kept.databaseId)},\n`,
      );
    }
  }
  // Check the result before it is committed.
  const check = readKept(text);
  for (const key of ["workerName", "databaseName", "databaseId"]) {
    if (kept[key] && check[key] !== kept[key]) {
      throw new Error(`wrangler.jsonc would not keep ${key} after the update`);
    }
  }
  return text;
}

function latestRelease() {
  const tags = git("tag", "--list", "v*")
    .split("\n")
    .map((t) => ({ tag: t, version: parseVersion(t) }))
    .filter((t) => t.version);
  if (tags.length === 0)
    throw new Error(`No releases found. Fetch the tags from "${upstream}" first.`);
  return tags.sort((a, b) => compareVersions(b.version, a.version))[0];
}

function main() {
  if (git("status", "--porcelain")) throw new Error("The working tree has uncommitted changes.");
  const release = latestRelease();
  const current = parseVersion(JSON.parse(readFileSync("package.json", "utf8")).version);
  if (current && compareVersions(current, release.version) >= 0) {
    console.log(`Already on ${release.tag} or newer. Nothing to update.`);
    return;
  }
  console.log(
    `Updating from ${current ? `v${current.join(".")}` : "an unknown version"} to ${release.tag}`,
  );

  const kept = readKept(
    readFileSync("wrangler.jsonc", "utf8"),
    readFileSync("package.json", "utf8"),
  );
  console.log(
    `Keeping Worker "${kept.workerName}" and database "${kept.databaseName ?? "default"}"`,
  );

  // Replace the tracked files with the release, then put back the copy's
  // workflows, which the workflow token is not allowed to change.
  git("read-tree", "-u", "--reset", release.tag);
  git("rm", "-r", "-q", "--cached", "--ignore-unmatch", ".github/workflows");
  execFileSync("rm", ["-rf", ".github/workflows"]);
  if (git("ls-tree", "-d", "HEAD", ".github/workflows"))
    git("checkout", "HEAD", "--", ".github/workflows");

  writeFileSync("wrangler.jsonc", applyKept(readFileSync("wrangler.jsonc", "utf8"), kept));
  if (kept.packageName && existsSync("package.json")) {
    const pkg = readFileSync("package.json", "utf8");
    writeFileSync(
      "package.json",
      pkg.replace(/("name"\s*:\s*)"[^"]*"/, `$1${JSON.stringify(kept.packageName)}`),
    );
  }

  git("add", "-A");
  if (!git("diff", "--cached", "--name-only")) {
    console.log("No file changes. Nothing to commit.");
    return;
  }
  git(
    "commit",
    "-q",
    "-m",
    `Update Flarehook to ${release.tag}`,
    "-m",
    `Release notes: https://github.com/nypoet/flarehook/releases/tag/${release.tag}`,
  );
  console.log(`Committed the update to ${release.tag}`);
  if (process.env.FLAREHOOK_NO_PUSH) return;
  git("push", "origin", "HEAD");
  console.log("Pushed. Workers Builds deploys the update and applies database migrations.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (err) {
    console.error(`Update failed: ${err.message}`);
    process.exit(1);
  }
}
