import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateConfig } from "../src/engine/config";
import { fingerprintHash } from "../src/engine/deduplicate";
import { buildDigest } from "../src/engine/digest";
import { actionFor, MAX_ATTEMPTS, patchEntries, retryDelay } from "../src/engine/retry";
import { DAILY_CRON, FREQUENT_CRON, runScheduled } from "../src/engine/scheduler";
import { app } from "../src/index";
import { encryptJson, sha256Hex } from "../src/lib/crypto";
import kumaDown from "./fixtures/uptime-kuma-down.json";
import { alert } from "./helpers";

const TOKEN = "scheduler-test-token";
const DISCORD = "https://discord.com/api/webhooks/1/abc";
const MINUTE = 60_000;
const DAY = 86_400_000;

async function seed() {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sources"),
    env.DB.prepare("DELETE FROM destinations"),
    env.DB.prepare("DELETE FROM routing_rules"),
    env.DB.prepare("DELETE FROM alert_state"),
    env.DB.prepare("DELETE FROM alert_logs"),
    env.DB.prepare("DELETE FROM digest_queue"),
    env.DB.prepare("DELETE FROM delivery_retries"),
    env.DB.prepare(
      `INSERT INTO sources (id, slug, name, adapter_type, token_hash, created_at, updated_at)
       VALUES (1, 'kuma', 'Uptime Kuma', 'uptime-kuma', ?, ?, ?)`,
    ).bind(await sha256Hex(TOKEN), now, now),
    env.DB.prepare(
      `INSERT INTO destinations (id, name, type, encrypted_config, created_at, updated_at)
       VALUES (1, 'Discord', 'discord', ?, ?, ?)`,
    ).bind(await encryptJson({ webhookUrl: DISCORD }, env.CHANNEL_SECRET_KEY), now, now),
    env.DB.prepare(
      `INSERT INTO routing_rules (id, name, destination_ids_json, cooldown_seconds, created_at, updated_at)
       VALUES (1, 'Everything', '[1]', 300, ?, ?)`,
    ).bind(now, now),
  ]);
  invalidateConfig();
}

async function ingest(body: unknown) {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request("https://flarehook.test/ingest/kuma", {
      method: "POST",
      headers: { "content-type": "application/json", "x-webhook-token": TOKEN },
      body: JSON.stringify(body),
    }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

async function logs() {
  const { results } = await env.DB.prepare(
    "SELECT source_slug, action_taken, title, destinations_notified_json FROM alert_logs ORDER BY id",
  ).all<{
    source_slug: string;
    action_taken: string;
    title: string;
    destinations_notified_json: string;
  }>();
  return results.map((r) => ({ ...r, destinations: JSON.parse(r.destinations_notified_json) }));
}

function sentBodies(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.map((call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)));
}

function hh(offsetHours: number) {
  return `${String((new Date().getUTCHours() + offsetHours + 24) % 24).padStart(2, "0")}:00`;
}

describe("scheduled runs", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    await seed();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  describe("held flap alerts", () => {
    async function holdAlert(dueAt: number) {
      const held = alert({
        fingerprint: "kuma:held",
        sourceInstance: "kuma",
        title: "NAS is down",
      });
      const hash = await fingerprintHash(held.fingerprint);
      await env.DB.prepare(
        `INSERT INTO alert_state
           (fingerprint_hash, fingerprint, source_slug, last_status, last_severity,
            last_notified_at, suppressed_count, pending_json, pending_due_at, updated_at)
         VALUES (?, ?, 'kuma', 'resolved', 'warning', ?, 1, ?, ?, ?)`,
      )
        .bind(
          hash,
          held.fingerprint,
          Date.now() - 4 * MINUTE,
          JSON.stringify(held),
          dueAt,
          Date.now(),
        )
        .run();
      return hash;
    }

    it("delivers a held alert once it is due", async () => {
      const hash = await holdAlert(Date.now() - 1000);
      await runScheduled(env, FREQUENT_CRON);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(sentBodies(fetchSpy)[0].embeds[0].title).toContain("NAS is down");
      const state = await env.DB.prepare("SELECT * FROM alert_state WHERE fingerprint_hash = ?")
        .bind(hash)
        .first<{ last_status: string; pending_json: string | null; suppressed_count: number }>();
      expect(state).toMatchObject({
        last_status: "firing",
        pending_json: null,
        suppressed_count: 0,
      });
      expect(await logs()).toMatchObject([{ action_taken: "sent", title: "NAS is down" }]);
    });

    it("leaves alerts that are not due yet", async () => {
      await holdAlert(Date.now() + 2 * MINUTE);
      await runScheduled(env, FREQUENT_CRON);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await logs()).toEqual([]);
    });
  });

  describe("digests", () => {
    async function queue(title: string, ruleId = 1) {
      await env.DB.prepare(
        "INSERT INTO digest_queue (rule_id, destination_id, alert_json, created_at) VALUES (?, 1, ?, ?)",
      )
        .bind(ruleId, JSON.stringify(alert({ title, sourceInstance: "kuma" })), Date.now())
        .run();
    }

    it("sends one message per destination after quiet hours", async () => {
      await queue("NAS is down");
      await queue("Backup failed");
      await runScheduled(env, FREQUENT_CRON);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const embed = sentBodies(fetchSpy)[0].embeds[0];
      expect(embed.title).toContain("Quiet hours digest: 2 alerts");
      expect(embed.description).toContain("[Warning] NAS is down (kuma");
      expect(embed.description).toContain("Backup failed");
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM digest_queue").first("n")).toBe(0);
      expect(await logs()).toMatchObject([{ source_slug: "digest", action_taken: "sent" }]);
    });

    it("waits while the rule is still in quiet hours", async () => {
      await env.DB.prepare(
        "UPDATE routing_rules SET quiet_hours_start = ?, quiet_hours_end = ? WHERE id = 1",
      )
        .bind(hh(-1), hh(2))
        .run();
      await queue("NAS is down");
      await runScheduled(env, FREQUENT_CRON);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM digest_queue").first("n")).toBe(1);
    });

    it("sends the digest of a deleted rule", async () => {
      await queue("NAS is down", 99);
      await runScheduled(env, FREQUENT_CRON);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("lists at most 30 alerts", () => {
      const alerts = Array.from({ length: 32 }, (_, i) => alert({ title: `Alert ${i}` }));
      const n = buildDigest(alerts, "Night", "UTC", Date.now(), { rule_id: 1, destination_id: 1 });
      expect(n.alert.message.split("\n")).toHaveLength(31);
      expect(n.alert.message).toContain("…and 2 more.");
      expect(n.alert.tags).toEqual({ rule: "Night" });
    });
  });

  describe("delivery retries", () => {
    it("retries a failed delivery and records the result in the log", async () => {
      fetchSpy.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
      await ingest(kumaDown);

      let [entry] = await logs();
      expect(entry).toMatchObject({ action_taken: "failed" });
      expect(entry?.destinations[0]).toMatchObject({ ok: false, retrying: true });
      const retry = await env.DB.prepare("SELECT * FROM delivery_retries").first<{
        attempts: number;
        next_attempt_at: number;
      }>();
      expect(retry?.attempts).toBe(1);

      // Not due yet.
      await runScheduled(env, FREQUENT_CRON);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      await runScheduled(env, FREQUENT_CRON, (retry?.next_attempt_at ?? 0) + 1);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      [entry] = await logs();
      expect(entry).toMatchObject({ action_taken: "sent" });
      expect(entry?.destinations[0]).toEqual({
        id: 1,
        name: "Discord",
        type: "discord",
        ok: true,
        attempts: 2,
      });
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM delivery_retries").first("n")).toBe(0);
    });

    it("gives up after the last attempt", async () => {
      fetchSpy.mockResolvedValue(new Response("unavailable", { status: 503 }));
      await ingest(kumaDown);
      await env.DB.prepare("UPDATE delivery_retries SET attempts = ?, next_attempt_at = 0")
        .bind(MAX_ATTEMPTS - 1)
        .run();
      await runScheduled(env, FREQUENT_CRON);

      const [entry] = await logs();
      expect(entry).toMatchObject({ action_taken: "failed" });
      expect(entry?.destinations[0]).toMatchObject({ ok: false, attempts: MAX_ATTEMPTS });
      expect(entry?.destinations[0].retrying).toBeUndefined();
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM delivery_retries").first("n")).toBe(0);
    });

    it("does not retry permanent failures", async () => {
      fetchSpy.mockResolvedValueOnce(new Response("unknown webhook", { status: 404 }));
      await ingest(kumaDown);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM delivery_retries").first("n")).toBe(0);
    });

    it("backs off exponentially", () => {
      expect([1, 2, 3, 4].map(retryDelay)).toEqual([5, 10, 20, 40].map((m) => m * MINUTE));
    });

    it("recomputes the log outcome from delivery entries", () => {
      const entries = patchEntries(
        JSON.stringify([
          { id: 1, ok: true },
          { id: 2, ok: false, retrying: true, error: "503" },
          { id: 3, queued: true },
        ]),
        2,
        { ok: true, attempts: 2 },
      );
      expect(entries[1]).toEqual({ id: 2, ok: true, attempts: 2 });
      expect(actionFor(entries, "partial")).toBe("sent");
      expect(actionFor(entries, "queued_digest")).toBe("queued_digest");
    });
  });

  describe("daily cleanup", () => {
    it("removes old logs, stale state and abandoned queue rows", async () => {
      const now = Date.now();
      const insertLog = (createdAt: number) =>
        env.DB.prepare(
          `INSERT INTO alert_logs (fingerprint, source_slug, status, severity, title, message,
             action_taken, created_at) VALUES ('f', 'kuma', 'firing', 'warning', 't', 'm', 'sent', ?)`,
        ).bind(createdAt);
      const insertState = (key: string, status: string, updatedAt: number) =>
        env.DB.prepare(
          `INSERT INTO alert_state (fingerprint_hash, fingerprint, source_slug, last_status,
             last_severity, last_notified_at, updated_at) VALUES (?, ?, 'kuma', ?, 'warning', ?, ?)`,
        ).bind(key, key, status, updatedAt, updatedAt);
      await env.DB.batch([
        insertLog(now - 31 * DAY),
        insertLog(now - DAY),
        insertState("old-resolved", "resolved", now - 40 * DAY),
        insertState("old-firing", "firing", now - 40 * DAY),
        insertState("ancient-firing", "firing", now - 400 * DAY),
        insertState("recent", "resolved", now - DAY),
        env.DB.prepare(
          "INSERT INTO digest_queue (rule_id, destination_id, alert_json, created_at) VALUES (1, 1, '{}', ?)",
        ).bind(now - 8 * DAY),
        env.DB.prepare(
          `INSERT INTO delivery_retries (destination_id, payload_json, next_attempt_at, created_at)
           VALUES (1, '{}', ?, ?)`,
        ).bind(now, now - 3 * DAY),
      ]);

      await runScheduled(env, DAILY_CRON, now);

      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM alert_logs").first("n")).toBe(1);
      const { results } = await env.DB.prepare(
        "SELECT fingerprint FROM alert_state ORDER BY fingerprint",
      ).all<{ fingerprint: string }>();
      expect(results.map((r) => r.fingerprint)).toEqual(["old-firing", "recent"]);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM digest_queue").first("n")).toBe(0);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM delivery_retries").first("n")).toBe(0);
    });
  });
});
