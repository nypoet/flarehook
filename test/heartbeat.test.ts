import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseHeartbeatConfig } from "../src/adapters/heartbeat";
import { invalidateConfig } from "../src/engine/config";
import { formatDuration } from "../src/engine/heartbeat";
import { FREQUENT_CRON, runScheduled } from "../src/engine/scheduler";
import { app } from "../src/index";
import { encryptJson, sha256Hex } from "../src/lib/crypto";

const TOKEN = "heartbeat-test-token";
const DISCORD = "https://discord.com/api/webhooks/1/abc";
const MINUTE = 60_000;

let fetchSpy: ReturnType<typeof vi.spyOn>;

async function seed(config: Record<string, unknown> = {}, cooldown = 300) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM heartbeats"),
    env.DB.prepare("DELETE FROM sources"),
    env.DB.prepare("DELETE FROM destinations"),
    env.DB.prepare("DELETE FROM routing_rules"),
    env.DB.prepare("DELETE FROM alert_state"),
    env.DB.prepare("DELETE FROM alert_logs"),
    env.DB.prepare("DELETE FROM digest_queue"),
    env.DB.prepare("DELETE FROM delivery_retries"),
    env.DB.prepare("DELETE FROM settings"),
    env.DB.prepare(
      `INSERT INTO sources (id, slug, name, adapter_type, token_hash, config_json, created_at, updated_at)
       VALUES (1, 'home', 'Homelab', 'heartbeat', ?, ?, ?, ?)`,
    ).bind(await sha256Hex(TOKEN), JSON.stringify(config), now, now),
    env.DB.prepare(
      `INSERT INTO destinations (id, name, type, encrypted_config, created_at, updated_at)
       VALUES (1, 'Discord', 'discord', ?, ?, ?)`,
    ).bind(await encryptJson({ webhookUrl: DISCORD }, env.CHANNEL_SECRET_KEY), now, now),
    env.DB.prepare(
      `INSERT INTO routing_rules (id, name, destination_ids_json, cooldown_seconds, created_at, updated_at)
       VALUES (1, 'Everything', '[1]', ?, ?, ?)`,
    ).bind(cooldown, now, now),
  ]);
  invalidateConfig();
}

async function checkIn(method = "GET", url = "https://flarehook.test/ingest/home", token = TOKEN) {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request(url, {
      method,
      headers: { authorization: `Bearer ${token}` },
    }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

async function setRow(fields: Record<string, number | null>) {
  const entries = Object.entries(fields);
  const assignments = entries.map(([key]) => `${key} = ?`).join(", ");
  await env.DB.prepare(`UPDATE heartbeats SET ${assignments} WHERE source_id = 1`)
    .bind(...entries.map(([, value]) => value))
    .run();
}

function age(minutes: number) {
  return Date.now() - minutes * MINUTE;
}

async function markRun() {
  await env.DB.prepare(
    "INSERT OR REPLACE INTO settings (key, value) VALUES ('heartbeats_checked_at', ?)",
  )
    .bind(String(Date.now() - 5 * MINUTE))
    .run();
}

async function run() {
  await runScheduled(env, FREQUENT_CRON, Date.now());
}

async function admin(method: string, path: string, body?: unknown) {
  return app.fetch(
    new Request(`http://localhost/api/admin${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...env, DEV_BYPASS_AUTH: "true" },
    createExecutionContext(),
  );
}

function titles() {
  return fetchSpy.mock.calls.map((call: unknown[]) => {
    const init = call[1] as RequestInit;
    return JSON.parse(String(init.body)).embeds[0].title;
  });
}

describe("heartbeat", () => {
  beforeEach(async () => {
    await seed();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 204 }));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("accepts GET and POST check-ins with the right token and rejects a wrong token", async () => {
    let res = await checkIn("GET");
    expect(res.status).toBe(200);
    let row = await env.DB.prepare("SELECT COUNT(*) AS count FROM heartbeats").first<{
      count: number;
    }>();
    expect(row?.count).toBe(1);

    await seed();
    res = await checkIn("POST");
    expect(res.status).toBe(200);
    row = await env.DB.prepare("SELECT COUNT(*) AS count FROM heartbeats").first<{
      count: number;
    }>();
    expect(row?.count).toBe(1);

    await seed();
    res = await checkIn("GET", "https://flarehook.test/ingest/home", "wrong-token");
    expect(res.status).toBe(401);
    row = await env.DB.prepare("SELECT COUNT(*) AS count FROM heartbeats").first<{
      count: number;
    }>();
    expect(row?.count).toBe(0);
  });

  it("sends nothing when a source never checked in", async () => {
    await markRun();
    await run();
    expect(titles()).toEqual([]);
  });

  it("sends one offline alert after 11 minutes of silence and no second message", async () => {
    await checkIn();
    await setRow({ last_seen_at: age(9), watched_from: age(9) });
    await markRun();
    await run();
    expect(titles()).toEqual([]);

    await setRow({ last_seen_at: age(11), watched_from: age(11) });
    await markRun();
    await run();
    expect(titles()).toEqual(["Homelab is offline"]);

    await markRun();
    await run();
    expect(titles()).toEqual(["Homelab is offline"]);
  });

  it("sends a recovery after an offline alert and nothing on another check-in", async () => {
    await checkIn();
    await setRow({ last_seen_at: age(11), watched_from: age(11) });
    await markRun();
    await run();
    expect(titles()).toEqual(["Homelab is offline"]);

    await checkIn();
    expect(titles()).toEqual(["Homelab is offline", "Homelab is back online"]);

    await checkIn();
    expect(titles()).toEqual(["Homelab is offline", "Homelab is back online"]);
  });

  it("sends nothing on the first run after an interruption", async () => {
    await checkIn();
    await setRow({ last_seen_at: age(60), watched_from: age(60) });
    await run();
    expect(titles()).toEqual([]);
  });

  it("sends the recovery when a check-in arrives while the offline alert is being sent", async () => {
    await checkIn();
    await setRow({ last_seen_at: age(11), watched_from: age(11) });
    // Stands in for a check-in right after the scheduler marked it offline.
    await env.DB.prepare(
      `CREATE TRIGGER early_check_in AFTER UPDATE OF down_since ON heartbeats
         WHEN NEW.down_since IS NOT NULL
       BEGIN
         UPDATE heartbeats SET down_since = NULL, last_seen_at = ${Date.now()} WHERE source_id = 1;
       END`,
    ).run();
    try {
      await markRun();
      await run();
    } finally {
      await env.DB.prepare("DROP TRIGGER early_check_in").run();
    }
    expect(titles()).toEqual(["Homelab is offline", "Homelab is back online"]);
  });

  it("waits for a new check-in after being disabled and enabled", async () => {
    await checkIn();
    await setRow({ last_seen_at: age(30), watched_from: age(30) });
    for (const enabled of [false, true]) {
      const res = await admin("PATCH", "/sources/1", { enabled });
      expect(res.status).toBe(200);
    }
    await markRun();
    await run();
    expect(titles()).toEqual([]);
    const list = (await (await admin("GET", "/sources")).json()) as {
      items: { heartbeat?: { state: string } }[];
    };
    expect(list.items[0]?.heartbeat).toEqual({ state: "waiting" });
  });

  it("does not record a check-in for a source that was just disabled", async () => {
    await checkIn();
    await env.DB.batch([
      env.DB.prepare("UPDATE sources SET enabled = 0"),
      env.DB.prepare("DELETE FROM heartbeats"),
    ]);
    await checkIn();
    const row = await env.DB.prepare("SELECT * FROM heartbeats").first();
    expect(row).toBeNull();
  });

  it("refuses GET for other sources and the reserved slug for heartbeats", async () => {
    await env.DB.prepare("UPDATE sources SET adapter_type = 'generic'").run();
    invalidateConfig();
    expect((await checkIn("GET")).status).toBe(405);
    const res = await admin("POST", "/sources", { name: "Check", adapter_type: "heartbeat" });
    expect(res.status).toBe(400);
  });

  it("sends a reminder even when the rule cooldown is long", async () => {
    await seed({ reminderHours: 1 }, 86_400);
    await checkIn();
    await setRow({ last_seen_at: age(11), watched_from: age(11) });
    await markRun();
    await run();
    expect(titles()).toEqual(["Homelab is offline"]);

    await setRow({ reminded_at: Date.now() - 61 * MINUTE });
    await markRun();
    await run();
    expect(titles()).toEqual(["Homelab is offline", "Homelab is still offline"]);
  });
});

describe("formatDuration", () => {
  it("formats durations in the two largest units", () => {
    expect(formatDuration(12 * MINUTE)).toBe("12 minutes");
    expect(formatDuration(1 * MINUTE)).toBe("1 minute");
    expect(formatDuration(65 * MINUTE)).toBe("1 hour 5 minutes");
    expect(formatDuration(1500 * MINUTE)).toBe("1 day 1 hour");
    expect(formatDuration(120 * MINUTE)).toBe("2 hours");
  });
});

describe("parseHeartbeatConfig", () => {
  it("applies defaults and validates values", () => {
    expect(parseHeartbeatConfig({})).toEqual({
      timeoutMinutes: 10,
      severity: "critical",
      reminderHours: 0,
    });
    expect(() => parseHeartbeatConfig({ timeoutMinutes: 4 })).toThrow();
    expect(() => parseHeartbeatConfig({ severity: "bad" })).toThrow();
    expect(() => parseHeartbeatConfig({ timeoutMinutes: 7.5 })).toThrow();
  });
});
