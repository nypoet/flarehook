import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyKept, parseJsonc, readKept } from "./update-from-upstream.mjs";

const release = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");

test("parses JSONC with comments, URLs in strings and trailing commas", () => {
  const value = parseJsonc('{\n  // comment\n  "a": "https://x/y", /* block */ "b": [1, 2,],\n}');
  assert.deepEqual(value, { a: "https://x/y", b: [1, 2] });
});

test("keeps the names and database ID the deploy button wrote", () => {
  const copy = release
    .replace('"name": "flarehook"', '"name": "my-hook"')
    .replace('"database_name": "flarehook",', '"database_name": "my-db",')
    .replace(
      /"migrations_dir": "migrations"\n/,
      '"migrations_dir": "migrations","database_id": "abc-123"\n',
    );
  const kept = readKept(copy, '{"name":"my-hook"}');
  assert.deepEqual(kept, {
    workerName: "my-hook",
    databaseName: "my-db",
    databaseId: "abc-123",
    packageName: "my-hook",
  });

  const updated = parseJsonc(applyKept(release, kept));
  assert.equal(updated.name, "my-hook");
  const db = updated.d1_databases.find((d) => d.binding === "DB");
  assert.equal(db.database_name, "my-db");
  assert.equal(db.database_id, "abc-123");
  assert.equal(db.migrations_dir, "migrations");
  assert.deepEqual(updated.triggers, parseJsonc(release).triggers);
});

test("replaces a database ID that the release already has", () => {
  const withId = release.replace(
    '"binding": "DB",',
    '"binding": "DB",\n      "database_id": "old",',
  );
  const updated = parseJsonc(applyKept(withId, { databaseId: "new" }));
  assert.equal(updated.d1_databases[0].database_id, "new");
});

test("leaves the release unchanged when the copy has no custom values", () => {
  assert.equal(applyKept(release, {}), release);
});
