import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateConfig } from "../src/engine/config";
import { app } from "../src/index";
import { MASK } from "../src/routes/admin";
import type { Env } from "../src/types";

const devEnv: Env = { ...env, DEV_BYPASS_AUTH: "true" };

async function call(
  method: string,
  path: string,
  body?: unknown,
  opts: { env?: Env; host?: string; headers?: Record<string, string> } = {},
) {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request(`${opts.host ?? "http://localhost:5173"}${path}`, {
      method,
      headers: { "content-type": "application/json", ...opts.headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    opts.env ?? devEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

beforeEach(async () => {
  await env.DB.batch(
    ["sources", "destinations", "routing_rules", "alert_logs", "alert_state", "digest_queue"].map(
      (t) => env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
  invalidateConfig();
});

describe("admin auth", () => {
  it("ignores DEV_BYPASS_AUTH for non-local hosts", async () => {
    const res = await call("GET", "/api/admin/me", undefined, {
      host: "https://flarehook.example.com",
      env: { ...devEnv, ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud" },
    });
    expect(res.status).toBe(401);
  });

  it("rejects cross-origin writes", async () => {
    const res = await call(
      "POST",
      "/api/admin/sources",
      { name: "x", adapter_type: "generic" },
      { headers: { origin: "https://evil.example" } },
    );
    expect(res.status).toBe(403);
  });

  it("reports misconfigured Access settings", async () => {
    const res = await call("GET", "/api/admin/me", undefined, { env });
    expect(res.status).toBe(500);
  });
});

describe("sources", () => {
  it("creates a source, shows the token once and authenticates ingest with it", async () => {
    const res = await call("POST", "/api/admin/sources", {
      name: "Main PVE",
      adapter_type: "proxmox",
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as {
      source: { id: number; slug: string };
      token: string;
      webhook_url: string;
    };
    expect(created.source.slug).toBe("main-pve");
    expect(created.webhook_url).toBe("http://localhost:5173/ingest/main-pve");

    const list = (await (await call("GET", "/api/admin/sources")).json()) as {
      items: Record<string, unknown>[];
    };
    expect(JSON.stringify(list)).not.toContain(created.token);
    expect(list.items[0]).not.toHaveProperty("token_hash");

    const ingest = await call(
      "POST",
      "/ingest/main-pve",
      { title: "t", severity: "info", fields: { type: "x" } },
      { headers: { authorization: `Bearer ${created.token}` } },
    );
    expect(ingest.status).toBe(202);

    const rotated = (await (
      await call("POST", `/api/admin/sources/${created.source.id}/token`)
    ).json()) as { token: string };
    expect(rotated.token).not.toBe(created.token);
    const old = await call(
      "POST",
      "/ingest/main-pve",
      {},
      { headers: { authorization: `Bearer ${created.token}` } },
    );
    expect(old.status).toBe(401);
  });

  it("validates generic config and rejects duplicate slugs", async () => {
    const bad = await call("POST", "/api/admin/sources", {
      name: "Custom",
      adapter_type: "generic",
      config: { statusMap: { x: "nope" } },
    });
    expect(bad.status).toBe(400);
    await call("POST", "/api/admin/sources", { name: "Dup", adapter_type: "generic" });
    const dup = await call("POST", "/api/admin/sources", { name: "Dup", adapter_type: "generic" });
    expect(dup.status).toBe(409);
  });

  it("discards queued and held alerts when a source is deleted", async () => {
    const make = async (name: string) =>
      (
        (await (
          await call("POST", "/api/admin/sources", { name, adapter_type: "generic" })
        ).json()) as {
          source: { id: number; slug: string };
        }
      ).source;
    const gone = await make("Gone");
    const kept = await make("Kept");
    const now = Date.now();
    const state = (hash: string, slug: string) =>
      env.DB.prepare(
        `INSERT INTO alert_state (fingerprint_hash, fingerprint, source_slug, last_status,
           last_severity, last_notified_at, suppressed_count, pending_json, pending_due_at, updated_at)
         VALUES (?, ?, ?, 'resolved', 'critical', ?, 1, '{}', ?, ?)`,
      ).bind(hash, hash, slug, now, now + 60_000, now);
    const queued = (slug: string) =>
      env.DB.prepare(
        "INSERT INTO digest_queue (rule_id, destination_id, alert_json, created_at) VALUES (1, 1, ?, ?)",
      ).bind(JSON.stringify({ sourceInstance: slug, title: "t" }), now);
    await env.DB.batch([
      state("a", gone.slug),
      state("b", kept.slug),
      queued(gone.slug),
      queued(kept.slug),
    ]);

    expect((await call("DELETE", `/api/admin/sources/${gone.id}`)).status).toBe(204);
    expect((await call("DELETE", `/api/admin/sources/${gone.id}`)).status).toBe(404);

    const slugs = await env.DB.prepare("SELECT source_slug FROM alert_state").all<{
      source_slug: string;
    }>();
    expect(slugs.results.map((r) => r.source_slug)).toEqual([kept.slug]);
    const digest = await env.DB.prepare("SELECT alert_json FROM digest_queue").all<{
      alert_json: string;
    }>();
    expect(digest.results.map((r) => JSON.parse(r.alert_json).sourceInstance)).toEqual([kept.slug]);
  });
});

describe("channel key", () => {
  it.each([
    ["", "CHANNEL_SECRET_KEY is not set."],
    ["replace-me", "at least 32 characters"],
    ["too-short-key", "at least 32 characters"],
  ])("refuses to store destinations with the key %j", async (key, message) => {
    const res = await call(
      "POST",
      "/api/admin/destinations",
      {
        name: "Discord",
        type: "discord",
        config: { webhookUrl: "https://discord.com/api/webhooks/1/x" },
      },
      { env: { ...devEnv, CHANNEL_SECRET_KEY: key } },
    );
    expect(res.status).toBe(500);
    expect(((await res.json()) as { message: string }).message).toContain(message);
  });
});

describe("destinations", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  });
  afterEach(() => fetchSpy.mockRestore());

  it("masks secrets, keeps them on masked updates, and sends a test alert", async () => {
    const url = "https://discord.com/api/webhooks/1/secret";
    const created = (await (
      await call("POST", "/api/admin/destinations", {
        name: "Discord",
        type: "discord",
        config: { webhookUrl: url, username: "Lab" },
      })
    ).json()) as { destination: { id: number; config: Record<string, string> } };
    expect(created.destination.config.webhookUrl).toBe(MASK);
    expect(created.destination.config.username).toBe("Lab");

    const id = created.destination.id;
    await call("PATCH", `/api/admin/destinations/${id}`, {
      config: { webhookUrl: MASK, username: "Homelab" },
    });

    const test = (await (await call("POST", `/api/admin/destinations/${id}/test`)).json()) as {
      ok: boolean;
    };
    expect(test.ok).toBe(true);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(url);
    const sent = JSON.parse(String((fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined)?.body));
    expect(sent.username).toBe("Homelab");

    const cleared = (await (
      await call("PATCH", `/api/admin/destinations/${id}`, {
        config: { webhookUrl: MASK, username: "" },
      })
    ).json()) as { destination: { config: Record<string, string> } };
    expect(cleared.destination.config.username).toBeUndefined();
    expect(cleared.destination.config.webhookUrl).toBe(MASK);
  });

  it("rejects invalid config", async () => {
    const res = await call("POST", "/api/admin/destinations", {
      name: "Bad",
      type: "telegram",
      config: { botToken: "nope", chatId: "1" },
    });
    expect(res.status).toBe(400);
  });

  it("removes deleted destinations from rules", async () => {
    const d = (await (
      await call("POST", "/api/admin/destinations", {
        name: "ntfy",
        type: "ntfy",
        config: { topic: "lab" },
      })
    ).json()) as { destination: { id: number } };
    const r = (await (
      await call("POST", "/api/admin/rules", {
        name: "All",
        destination_ids: [d.destination.id, 999],
      })
    ).json()) as { rule: { id: number } };
    expect((await call("DELETE", `/api/admin/destinations/${d.destination.id}`)).status).toBe(204);
    const rules = (await (await call("GET", "/api/admin/rules")).json()) as {
      items: { id: number; destination_ids: number[] }[];
    };
    expect(rules.items.find((x) => x.id === r.rule.id)?.destination_ids).toEqual([999]);
  });
});

describe("signal destination", () => {
  it("stores a Signal destination and hides its secrets", async () => {
    const res = await call("POST", "/api/admin/destinations", {
      name: "Signal",
      type: "signal",
      config: {
        serverUrl: "https://signal.example.com",
        number: "+15551234567",
        recipients: "+15557654321",
        password: "pw",
        accessClientId: "id.access",
        accessClientSecret: "secret",
      },
    });
    expect(res.status).toBe(201);
    const { destination } = (await res.json()) as {
      destination: { type: string; config: Record<string, unknown> };
    };
    expect(destination.type).toBe("signal");
    expect(destination.config.password).toBe(MASK);
    expect(destination.config.accessClientSecret).toBe(MASK);
    expect(destination.config.recipients).toEqual(["+15557654321"]);
  });
});

describe("rules and settings", () => {
  it("validates, updates and reorders rules", async () => {
    const bad = await call("POST", "/api/admin/rules", {
      name: "Night",
      quiet_hours_start: "22:00",
    });
    expect(bad.status).toBe(400);

    const a = (await (
      await call("POST", "/api/admin/rules", { name: "A", match_min_severity: "warning" })
    ).json()) as { rule: { id: number } };
    const b = (await (await call("POST", "/api/admin/rules", { name: "B" })).json()) as {
      rule: { id: number };
    };
    const patched = (await (
      await call("PATCH", `/api/admin/rules/${a.rule.id}`, {
        quiet_hours_start: "22:00",
        quiet_hours_end: "07:00",
        stop_on_match: true,
      })
    ).json()) as { rule: Record<string, unknown> };
    expect(patched.rule).toMatchObject({
      name: "A",
      match_min_severity: "warning",
      quiet_hours_start: "22:00",
      stop_on_match: true,
    });

    await call("POST", "/api/admin/rules/order", { ids: [b.rule.id, a.rule.id] });
    const list = (await (await call("GET", "/api/admin/rules")).json()) as {
      items: { id: number }[];
    };
    expect(list.items.map((r) => r.id)).toEqual([b.rule.id, a.rule.id]);
  });

  it("validates settings", async () => {
    expect((await call("PUT", "/api/admin/settings", { timezone: "Mars/Base" })).status).toBe(400);
    const ok = await call("PUT", "/api/admin/settings", {
      timezone: "Europe/Berlin",
      log_retention_days: 14,
    });
    expect(await ok.json()).toEqual({ timezone: "Europe/Berlin", log_retention_days: 14 });
  });
});

describe("logs", () => {
  it("pages and filters", async () => {
    const now = Date.now();
    await env.DB.batch(
      [1, 2, 3].map((i) =>
        env.DB.prepare(
          `INSERT INTO alert_logs (fingerprint, source_slug, status, severity, title, message, action_taken, created_at)
           VALUES (?, 'src', 'firing', ?, ?, '', 'sent', ?)`,
        ).bind(`f${i}`, i === 3 ? "critical" : "info", `Alert ${i}`, now + i),
      ),
    );
    const page = (await (await call("GET", "/api/admin/logs?limit=2")).json()) as {
      items: { id: number; title: string }[];
      next_before: number;
    };
    expect(page.items.map((i) => i.title)).toEqual(["Alert 3", "Alert 2"]);
    const next = (await (
      await call("GET", `/api/admin/logs?before=${page.next_before}`)
    ).json()) as { items: { title: string }[] };
    expect(next.items.map((i) => i.title)).toEqual(["Alert 1"]);
    const since = (await (
      await call("GET", `/api/admin/logs?since=${page.items[1]?.id}`)
    ).json()) as { items: { title: string }[] };
    expect(since.items.map((i) => i.title)).toEqual(["Alert 3"]);
    const crit = (await (await call("GET", "/api/admin/logs?severity=critical")).json()) as {
      items: unknown[];
    };
    expect(crit.items).toHaveLength(1);
  });
});
