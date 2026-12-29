import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateConfig } from "../src/engine/config";
import { app } from "../src/index";
import { encryptJson, sha256Hex } from "../src/lib/crypto";
import { extractToken } from "../src/middleware/ingestAuth";
import kumaDown from "./fixtures/uptime-kuma-down.json";
import kumaUp from "./fixtures/uptime-kuma-up.json";

const TOKEN = "test-token-value";
const DISCORD = "https://discord.com/api/webhooks/1/abc";

async function seed() {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sources"),
    env.DB.prepare("DELETE FROM destinations"),
    env.DB.prepare("DELETE FROM routing_rules"),
    env.DB.prepare("DELETE FROM alert_state"),
    env.DB.prepare("DELETE FROM alert_logs"),
    env.DB.prepare("DELETE FROM digest_queue"),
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

async function post(
  body: unknown,
  init: { token?: string; headers?: Record<string, string> } = {},
) {
  const ctx = createExecutionContext();
  const headers: Record<string, string> = { "content-type": "application/json", ...init.headers };
  if (init.token !== undefined) headers["x-webhook-token"] = init.token;
  const res = await app.fetch(
    new Request("https://flarehook.test/ingest/kuma", {
      method: "POST",
      headers,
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
    "SELECT action_taken, status, destinations_notified_json FROM alert_logs ORDER BY id",
  ).all<{ action_taken: string; status: string; destinations_notified_json: string }>();
  return results;
}

describe("POST /ingest/:sourceSlug", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    await seed();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("rejects missing and wrong tokens without writing", async () => {
    expect((await post(kumaDown)).status).toBe(401);
    expect((await post(kumaDown, { token: "wrong" })).status).toBe(401);
    expect(await logs()).toEqual([]);
  });

  it("delivers, deduplicates and resolves", async () => {
    const first = await post(kumaDown, { token: TOKEN });
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({ action: "sent" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(DISCORD);

    const repeat = await post(kumaDown, { token: TOKEN });
    expect(await repeat.json()).toMatchObject({ action: "deduplicated" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const up = await post(kumaUp, { token: TOKEN });
    expect(await up.json()).toMatchObject({ action: "sent" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const init = fetchSpy.mock.calls[1]?.[1] as RequestInit | undefined;
    const body = JSON.parse(String(init?.body));
    expect(body.embeds[0].description).toContain("1 repeat notification suppressed");

    expect((await logs()).map((l) => l.action_taken)).toEqual(["sent", "deduplicated", "sent"]);
  });

  it("holds a quick re-fire after recovery", async () => {
    await post(kumaDown, { token: TOKEN });
    await post(kumaUp, { token: TOKEN });
    const again = await post(kumaDown, { token: TOKEN });
    expect(await again.json()).toMatchObject({ action: "deduplicated" });
    const row = await env.DB.prepare("SELECT pending_json, pending_due_at FROM alert_state").first<{
      pending_json: string | null;
      pending_due_at: number | null;
    }>();
    expect(row?.pending_json).toContain("Jellyfin is down");
    expect(row?.pending_due_at).toBeGreaterThan(Date.now());
  });

  it("records failed deliveries", async () => {
    fetchSpy.mockResolvedValue(new Response("nope", { status: 500 }));
    await post(kumaDown, { token: TOKEN });
    const [log] = await logs();
    expect(log?.action_taken).toBe("failed");
    expect(log?.destinations_notified_json).toContain("Discord returned 500");
  });

  it("logs alerts no rule matches", async () => {
    await env.DB.prepare("UPDATE routing_rules SET match_source = 'other'").run();
    invalidateConfig();
    const res = await post(kumaDown, { token: TOKEN });
    expect(await res.json()).toMatchObject({ action: "no_route" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("accepts multipart form bodies with a data field", async () => {
    const form = new FormData();
    form.set("data", JSON.stringify(kumaDown));
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request("https://flarehook.test/ingest/kuma", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: form,
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(202);
  });

  it("does not treat alerts dropped by quiet hours as delivered", async () => {
    const hh = (offset: number) =>
      `${String((new Date().getUTCHours() + offset + 24) % 24).padStart(2, "0")}:00`;
    await env.DB.prepare(
      `UPDATE routing_rules SET quiet_hours_start = ?, quiet_hours_end = ?,
         quiet_hours_action = 'drop', quiet_hours_allow_critical = 0`,
    )
      .bind(hh(-1), hh(2))
      .run();
    invalidateConfig();
    expect(await (await post(kumaDown, { token: TOKEN })).json()).toMatchObject({
      action: "dropped",
    });
    expect(await (await post(kumaUp, { token: TOKEN })).json()).toMatchObject({
      action: "deduplicated",
    });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM alert_state").first("n")).toBe(0);
  });

  it("queues the recovery of a queued warning instead of sending it", async () => {
    const hh = (offset: number) =>
      `${String((new Date().getUTCHours() + offset + 24) % 24).padStart(2, "0")}:00`;
    await env.DB.prepare(
      `UPDATE routing_rules SET quiet_hours_start = ?, quiet_hours_end = ?,
         quiet_hours_action = 'digest', quiet_hours_allow_critical = 1`,
    )
      .bind(hh(-1), hh(2))
      .run();
    invalidateConfig();
    const pending = { ...kumaDown, heartbeat: { ...kumaDown.heartbeat, status: 2 } };
    expect(await (await post(pending, { token: TOKEN })).json()).toMatchObject({
      action: "queued_digest",
    });
    expect(await (await post(kumaUp, { token: TOKEN })).json()).toMatchObject({
      action: "queued_digest",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects requests over the rate limit before checking the token", async () => {
    const keys: string[] = [];
    const limited = {
      ...env,
      INGEST_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: false };
        },
      },
    };
    const res = await app.fetch(
      new Request("https://flarehook.test/ingest/kuma", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" },
        body: JSON.stringify(kumaDown),
      }),
      limited,
      createExecutionContext(),
    );
    expect(res.status).toBe(429);
    expect(keys).toEqual(["kuma:203.0.113.7"]);
    expect(await logs()).toEqual([]);
  });

  it("returns 400 for bodies that are not JSON", async () => {
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request("https://flarehook.test/ingest/kuma", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: "not json",
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(400);
  });

  describe("rejected requests", () => {
    async function send(body: string, token = TOKEN) {
      const ctx = createExecutionContext();
      const res = await app.fetch(
        new Request("https://flarehook.test/ingest/kuma", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body,
        }),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res;
    }
    const rejected = async () =>
      (
        await env.DB.prepare(
          "SELECT title, message, action_taken, raw_json FROM alert_logs ORDER BY id",
        ).all()
      ).results;

    it("logs the reason once, and explains the missing Proxmox body", async () => {
      await env.DB.prepare("UPDATE sources SET adapter_type = 'proxmox'").run();
      invalidateConfig();
      const res = await send("");
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/empty.*template into Body/);
      await send("");
      expect(await rejected()).toEqual([
        {
          title: "Webhook from Uptime Kuma could not be read",
          message: expect.stringContaining("template into Body"),
          action_taken: "failed",
          raw_json: null,
        },
      ]);
      // A different problem is logged as well.
      await send("{ broken");
      expect(await rejected()).toHaveLength(2);
    });

    it("keeps the body only for sources that store payloads", async () => {
      await env.DB.prepare("UPDATE sources SET store_raw = 1").run();
      invalidateConfig();
      await send("not json");
      expect(await rejected()).toMatchObject([{ raw_json: '"not json"' }]);
    });

    it("does not log requests with a wrong token", async () => {
      expect((await send("", "wrong")).status).toBe(401);
      expect(await rejected()).toEqual([]);
    });
  });
});

describe("extractToken", () => {
  const req = (headers: Record<string, string>, qs = "") =>
    new Request(`https://x/ingest/a${qs}`, { headers });

  it("accepts every supported location", () => {
    expect(extractToken(req({ authorization: "Bearer abc" }))).toBe("abc");
    expect(extractToken(req({ authorization: `Basic ${btoa("sonarr:abc")}` }))).toBe("abc");
    expect(extractToken(req({ "x-webhook-token": "abc" }))).toBe("abc");
    expect(extractToken(req({}, "?token=abc"))).toBe("abc");
    expect(extractToken(req({}))).toBeUndefined();
  });
});
