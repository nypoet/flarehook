import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { incus } from "../src/adapters/incus";
import { invalidateConfig } from "../src/engine/config";
import { app } from "../src/index";
import { encryptJson, sha256Hex } from "../src/lib/crypto";
import { IgnoredEvent } from "../src/types";
import { adapterCtx } from "./helpers";

const ctx = adapterCtx({ slug: "lab", adapter_type: "incus" });

function lifecycle(action: string, extra: Record<string, unknown> = {}) {
  return {
    type: "lifecycle",
    timestamp: "2026-12-17T10:00:00.123456789Z",
    location: "none",
    project: "default",
    metadata: {
      action,
      source: "/1.0/instances/web",
      name: "web",
      project: "default",
      ...extra,
    },
  };
}

const requestor = { username: "admin", protocol: "tls", address: "192.0.2.10:51234" };

describe("incus adapter", () => {
  it("fires when a container shuts down on its own", () => {
    const a = incus.parse(lifecycle("instance-shutdown"), ctx);
    expect(a).toMatchObject({
      fingerprint: "incus:lab:instance:default:web",
      status: "firing",
      severity: "warning",
      title: "Instance web shut down",
      timestamp: "2026-12-17T10:00:00.123Z",
    });
    expect(a.tags).toMatchObject({
      action: "instance-shutdown",
      instance: "web",
      project: "default",
    });
    expect(a.tags.location).toBeUndefined();
  });

  it("fires critical when a VM stops unexpectedly, naming the project and member", () => {
    const event = lifecycle("instance-stopped", { project: "media", name: "plex" });
    const a = incus.parse({ ...event, location: "node2" }, ctx);
    expect(a).toMatchObject({
      fingerprint: "incus:lab:instance:media:plex",
      severity: "critical",
      title: "Instance media/plex stopped unexpectedly on node2",
    });
    expect(a.tags.location).toBe("node2");
  });

  it("ignores stops requested through the API", () => {
    expect(() => incus.parse(lifecycle("instance-stopped", { requestor }), ctx)).toThrow(
      IgnoredEvent,
    );
    expect(() => incus.parse(lifecycle("instance-shutdown", { requestor }), ctx)).toThrow(
      IgnoredEvent,
    );
  });

  it("resolves when the instance starts again or is deleted", () => {
    for (const action of [
      "instance-started",
      "instance-restarted",
      "instance-resumed",
      "instance-deleted",
    ]) {
      const a = incus.parse(lifecycle(action, { requestor }), ctx);
      expect(a.status).toBe("resolved");
      expect(a.fingerprint).toBe("incus:lab:instance:default:web");
    }
  });

  it("takes the instance name from the source URL when name is missing", () => {
    const event = lifecycle("instance-shutdown", {
      name: undefined,
      source: "/1.0/instances/db?project=default",
    });
    expect(incus.parse(event, ctx).tags.instance).toBe("db");
  });

  it("tracks cluster members going offline and coming back", () => {
    const member = (action: string) =>
      lifecycle(action, {
        source: "/1.0/cluster/members/node3",
        name: "node3",
        project: undefined,
      });
    expect(incus.parse(member("cluster-member-offline"), ctx)).toMatchObject({
      fingerprint: "incus:lab:member:node3",
      status: "firing",
      severity: "critical",
    });
    expect(incus.parse(member("cluster-member-restored"), ctx)).toMatchObject({
      fingerprint: "incus:lab:member:node3",
      status: "resolved",
    });
    expect(incus.parse(member("cluster-member-healed"), ctx).status).toBe("info");
  });

  it("ignores lifecycle events that are not alerts", () => {
    for (const action of [
      "instance-created",
      "instance-exec",
      "image-created",
      "warning-acknowledged",
    ]) {
      expect(() => incus.parse(lifecycle(action), ctx)).toThrow(IgnoredEvent);
    }
  });

  it("reports warning and error log events", () => {
    const log = (level: string) => ({
      type: "logging",
      timestamp: "2026-12-17T10:00:00Z",
      location: "node1",
      metadata: {
        message: "Failed to auto-update image",
        level,
        context: { fingerprint: "abc123", err: "connection refused" },
      },
    });
    const error = incus.parse(log("error"), ctx);
    expect(error).toMatchObject({
      fingerprint: "incus:lab:log:node1:failed-to-auto-update-image",
      status: "info",
      severity: "warning",
      title: "Incus error on node1: Failed to auto-update image",
    });
    expect(error.message).toContain("err: connection refused");
    expect(error.tags).toMatchObject({ level: "error", fingerprint: "abc123" });
    expect(incus.parse(log("warning"), ctx).severity).toBe("info");
    expect(incus.parse(log("crit"), ctx).severity).toBe("critical");
    expect(() => incus.parse(log("info"), ctx)).toThrow(IgnoredEvent);
  });

  it("ignores other event types and rejects non-objects", () => {
    expect(() => incus.parse({ type: "network-acl", metadata: {} }, ctx)).toThrow(IgnoredEvent);
    expect(() => incus.parse({ hello: "world" }, ctx)).toThrow(IgnoredEvent);
    expect(() => incus.parse("text", ctx)).toThrow();
  });
});

const TOKEN = "incus-token-value";

describe("POST /ingest for an Incus source", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sources"),
      env.DB.prepare("DELETE FROM destinations"),
      env.DB.prepare("DELETE FROM routing_rules"),
      env.DB.prepare("DELETE FROM alert_state"),
      env.DB.prepare("DELETE FROM alert_logs"),
      env.DB.prepare(
        `INSERT INTO sources (id, slug, name, adapter_type, token_hash, created_at, updated_at)
         VALUES (1, 'lab', 'Incus', 'incus', ?, ?, ?)`,
      ).bind(await sha256Hex(TOKEN), now, now),
      env.DB.prepare(
        `INSERT INTO destinations (id, name, type, encrypted_config, created_at, updated_at)
         VALUES (1, 'Discord', 'discord', ?, ?, ?)`,
      ).bind(
        await encryptJson(
          { webhookUrl: "https://discord.com/api/webhooks/1/a" },
          env.CHANNEL_SECRET_KEY,
        ),
        now,
        now,
      ),
      env.DB.prepare(
        `INSERT INTO routing_rules (id, name, destination_ids_json, cooldown_seconds, created_at, updated_at)
         VALUES (1, 'Everything', '[1]', 300, ?, ?)`,
      ).bind(now, now),
    ]);
    invalidateConfig();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  });

  afterEach(() => fetchSpy.mockRestore());

  async function send(body: string) {
    const c = createExecutionContext();
    const res = await app.fetch(
      new Request(`https://flarehook.test/ingest/lab?token=${TOKEN}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
      env,
      c,
    );
    await waitOnExecutionContext(c);
    return res;
  }

  async function logCount() {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM alert_logs").first<{ n: number }>();
    return row?.n ?? 0;
  }

  it("delivers an unexpected stop once and accepts Incus's empty repeats", async () => {
    const res = await send(JSON.stringify(lifecycle("instance-shutdown")));
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ action: "sent" });

    const empty = await send("");
    expect(empty.status).toBe(202);
    expect(await empty.json()).toEqual({ status: "ignored", reason: "empty body" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await logCount()).toBe(1);
  });

  it("answers ignored events with 202 and logs nothing", async () => {
    const res = await send(JSON.stringify(lifecycle("instance-created")));
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: "ignored" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await logCount()).toBe(0);
  });
});
