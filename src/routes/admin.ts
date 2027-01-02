import { Hono } from "hono";
import { adapters } from "../adapters";
import { parseGenericConfig } from "../adapters/generic";
import { parseHeartbeatConfig } from "../adapters/heartbeat";
import { destinations as drivers, getDriver } from "../destinations";
import { SERVER_AUTH_SECRETS } from "../destinations/server";
import { invalidateConfig, isValidTimeZone } from "../engine/config";
import { deliverTo } from "../engine/deliver";
import { type HeartbeatRow, resetHeartbeat } from "../engine/heartbeat";
import { parseClock } from "../engine/router";
import { ChannelKeyError, decryptJson, encryptJson, generateToken, sha256Hex } from "../lib/crypto";
import { type AdminVariables, adminAuth, authMode } from "../middleware/adminAuth";
import type {
  DestinationRow,
  DestinationType,
  Env,
  RoutingRuleRow,
  Severity,
  SourceRow,
} from "../types";

/** Placeholder returned in place of secret config values. */
export const MASK = "••••••••";

/** Config fields that are never returned to the dashboard. */
const SECRET_FIELDS: Record<DestinationType, string[]> = {
  discord: ["webhookUrl"],
  telegram: ["botToken"],
  ntfy: ["token", ...SERVER_AUTH_SECRETS],
  pushover: ["appToken", "userKey"],
  slack: ["webhookUrl"],
  email: [],
  signal: SERVER_AUTH_SECRETS,
  gotify: ["appToken", ...SERVER_AUTH_SECRETS],
  matrix: ["accessToken", ...SERVER_AUTH_SECRETS],
  "home-assistant": ["token", ...SERVER_AUTH_SECRETS],
  bark: ["deviceKey", ...SERVER_AUTH_SECRETS],
  pushbullet: ["accessToken"],
  // The URL and headers often carry a token.
  webhook: ["url", "headers", ...SERVER_AUTH_SECRETS],
  teams: ["webhookUrl"],
  "google-chat": ["webhookUrl"],
  mattermost: ["webhookUrl", ...SERVER_AUTH_SECRETS],
  "rocket-chat": ["webhookUrl", ...SERVER_AUTH_SECRETS],
  "nextcloud-talk": ["secret", ...SERVER_AUTH_SECRETS],
  // Apprise URLs contain the credentials of each service.
  apprise: ["urls", ...SERVER_AUTH_SECRETS],
  pagerduty: ["routingKey"],
  goalert: ["webhookUrl", ...SERVER_AUTH_SECRETS],
  alerta: ["apiKey", ...SERVER_AUTH_SECRETS],
  twilio: ["secret"],
  resend: ["apiKey"],
};

class BadRequest extends Error {}

type App = { Bindings: Env; Variables: AdminVariables };
export const admin = new Hono<App>();

admin.use("*", adminAuth);

admin.onError((err, c) => {
  if (err instanceof BadRequest) return c.json({ error: err.message }, 400);
  if (err instanceof ChannelKeyError) {
    return c.json({ error: "server misconfigured", message: err.message }, 500);
  }
  if (err instanceof Error && /UNIQUE constraint failed/.test(err.message)) {
    return c.json({ error: "a record with that slug already exists" }, 409);
  }
  console.error(err);
  return c.json({ error: "internal error" }, 500);
});

async function body(c: {
  req: { json: () => Promise<unknown> };
}): Promise<Record<string, unknown>> {
  let data: unknown;
  try {
    data = await c.req.json();
  } catch {
    throw new BadRequest("request body must be JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new BadRequest("request body must be a JSON object");
  }
  return data as Record<string, unknown>;
}

function idParam(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequest("invalid id");
  return id;
}

function text(value: unknown, name: string, max = 200): string {
  if (typeof value !== "string" || !value.trim()) throw new BadRequest(`${name} is required`);
  if (value.length > max) throw new BadRequest(`${name} must be at most ${max} characters`);
  return value.trim();
}

function flag(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new BadRequest("boolean fields must be true or false");
  return value ? 1 : 0;
}

// --- Session -----------------------------------------------------------------

admin.get("/me", (c) => c.json({ ...c.get("user"), authMode: authMode(c.env) }));

// --- Sources -----------------------------------------------------------------

function publicHeartbeat(row: HeartbeatRow | null | undefined) {
  if (!row) return { state: "waiting" };
  return {
    state: row.down_since === null ? "online" : "offline",
    last_seen_at: row.last_seen_at,
  };
}

function publicSource(row: SourceRow, origin: string, beat?: HeartbeatRow | null) {
  const { token_hash: _hash, config_json, ...rest } = row;
  return {
    ...rest,
    store_raw: row.store_raw === 1,
    enabled: row.enabled === 1,
    config: JSON.parse(config_json || "{}"),
    webhook_url: `${origin}/ingest/${row.slug}`,
    ...(row.adapter_type === "heartbeat" ? { heartbeat: publicHeartbeat(beat) } : {}),
  };
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const CONFIG_PARSERS: Record<string, (config: unknown) => unknown> = {
  generic: parseGenericConfig,
  heartbeat: parseHeartbeatConfig,
};

function sourceConfig(adapterType: string, value: unknown): string {
  const config = value ?? {};
  const parse = CONFIG_PARSERS[adapterType];
  if (parse) {
    try {
      parse(config);
    } catch (err) {
      throw new BadRequest(err instanceof Error ? err.message : "invalid config");
    }
  } else if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new BadRequest("config must be an object");
  }
  return JSON.stringify(config);
}

function tokenResponse(origin: string, slug: string, token: string) {
  const url = `${origin}/ingest/${slug}`;
  return { token, webhook_url: url, webhook_url_with_token: `${url}?token=${token}` };
}

admin.get("/sources", async (c) => {
  const [sources, beats] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM sources ORDER BY name"),
    c.env.DB.prepare("SELECT * FROM heartbeats"),
  ]);
  const results = (sources?.results ?? []) as SourceRow[];
  const beatOf = new Map(((beats?.results ?? []) as HeartbeatRow[]).map((h) => [h.source_id, h]));
  const origin = new URL(c.req.url).origin;
  return c.json({
    items: results.map((r) => publicSource(r, origin, beatOf.get(r.id))),
    adapterTypes: Object.keys(adapters),
  });
});

admin.post("/sources", async (c) => {
  const b = await body(c);
  const name = text(b.name, "name", 100);
  const adapterType = text(b.adapter_type, "adapter_type", 40);
  if (!Object.hasOwn(adapters, adapterType)) throw new BadRequest("unknown adapter_type");
  const slug = slugify(typeof b.slug === "string" && b.slug ? b.slug : name);
  if (!slug) throw new BadRequest("slug must contain letters or digits");
  // GET /ingest/check answers the dashboard's reachability check.
  if (adapterType === "heartbeat" && slug === "check") {
    throw new BadRequest('the slug "check" is reserved');
  }
  const config = sourceConfig(adapterType, b.config);
  const token = generateToken();
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO sources (slug, name, adapter_type, token_hash, config_json, store_raw, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  )
    .bind(
      slug,
      name,
      adapterType,
      await sha256Hex(token),
      config,
      flag(b.store_raw, 0),
      flag(b.enabled, 1),
      now,
      now,
    )
    .first<SourceRow>();
  invalidateConfig();
  const origin = new URL(c.req.url).origin;
  return c.json(
    { source: publicSource(row as SourceRow, origin), ...tokenResponse(origin, slug, token) },
    201,
  );
});

admin.patch("/sources/:id", async (c) => {
  const id = idParam(c.req.param("id"));
  const existing = await c.env.DB.prepare("SELECT * FROM sources WHERE id = ?")
    .bind(id)
    .first<SourceRow>();
  if (!existing) return c.json({ error: "not found" }, 404);
  const b = await body(c);
  const row = await c.env.DB.prepare(
    `UPDATE sources SET name = ?, config_json = ?, store_raw = ?, enabled = ?, updated_at = ?
     WHERE id = ? RETURNING *`,
  )
    .bind(
      b.name === undefined ? existing.name : text(b.name, "name", 100),
      b.config === undefined ? existing.config_json : sourceConfig(existing.adapter_type, b.config),
      flag(b.store_raw, existing.store_raw),
      flag(b.enabled, existing.enabled),
      Date.now(),
      id,
    )
    .first<SourceRow>();
  let beat: HeartbeatRow | null = null;
  if (existing.adapter_type === "heartbeat") {
    if (row && row.enabled !== existing.enabled) {
      await c.env.DB.batch(resetHeartbeat(c.env, existing));
    }
    beat = await c.env.DB.prepare("SELECT * FROM heartbeats WHERE source_id = ?")
      .bind(id)
      .first<HeartbeatRow>();
  }
  invalidateConfig();
  return c.json({ source: publicSource(row as SourceRow, new URL(c.req.url).origin, beat) });
});

admin.post("/sources/:id/token", async (c) => {
  const id = idParam(c.req.param("id"));
  const token = generateToken();
  const row = await c.env.DB.prepare(
    "UPDATE sources SET token_hash = ?, updated_at = ? WHERE id = ? RETURNING slug",
  )
    .bind(await sha256Hex(token), Date.now(), id)
    .first<{ slug: string }>();
  if (!row) return c.json({ error: "not found" }, 404);
  invalidateConfig();
  return c.json(tokenResponse(new URL(c.req.url).origin, row.slug, token));
});

admin.delete("/sources/:id", async (c) => {
  const id = idParam(c.req.param("id"));
  const source = await c.env.DB.prepare("SELECT slug FROM sources WHERE id = ?")
    .bind(id)
    .first<{ slug: string }>();
  if (!source) return c.json({ error: "not found" }, 404);
  // Alerts the source queued for a digest or held back as flapping are
  // discarded with it, along with its deduplication state.
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM sources WHERE id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM heartbeats WHERE source_id = ?").bind(id),
    c.env.DB.prepare(
      "DELETE FROM digest_queue WHERE json_extract(alert_json, '$.sourceInstance') = ?",
    ).bind(source.slug),
    c.env.DB.prepare("DELETE FROM alert_state WHERE source_slug = ?").bind(source.slug),
  ]);
  invalidateConfig();
  return c.body(null, 204);
});

// --- Destinations ------------------------------------------------------------

async function publicDestination(row: DestinationRow, env: Env) {
  let config: Record<string, unknown> = {};
  let configError: string | undefined;
  try {
    config = await decryptJson<Record<string, unknown>>(
      row.encrypted_config,
      env.CHANNEL_SECRET_KEY,
    );
    for (const field of SECRET_FIELDS[row.type] ?? []) {
      if (config[field] !== undefined && config[field] !== "") config[field] = MASK;
    }
  } catch {
    configError = "Stored config cannot be decrypted. Check CHANNEL_SECRET_KEY.";
  }
  const { encrypted_config: _enc, ...rest } = row;
  return { ...rest, enabled: row.enabled === 1, config, config_error: configError };
}

function validateDestinationConfig(type: DestinationType, config: unknown) {
  const driver = getDriver(type);
  if (!driver) throw new BadRequest("unknown destination type");
  try {
    return driver.parseConfig(config);
  } catch (err) {
    throw new BadRequest(err instanceof Error ? err.message : "invalid config");
  }
}

admin.get("/destinations", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM destinations ORDER BY name",
  ).all<DestinationRow>();
  return c.json({
    items: await Promise.all(results.map((r) => publicDestination(r, c.env))),
    types: Object.keys(drivers),
  });
});

admin.post("/destinations", async (c) => {
  const b = await body(c);
  const name = text(b.name, "name", 100);
  const type = text(b.type, "type", 20) as DestinationType;
  const config = validateDestinationConfig(type, b.config);
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO destinations (name, type, encrypted_config, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
  )
    .bind(
      name,
      type,
      await encryptJson(config, c.env.CHANNEL_SECRET_KEY),
      flag(b.enabled, 1),
      now,
      now,
    )
    .first<DestinationRow>();
  return c.json({ destination: await publicDestination(row as DestinationRow, c.env) }, 201);
});

admin.patch("/destinations/:id", async (c) => {
  const id = idParam(c.req.param("id"));
  const existing = await c.env.DB.prepare("SELECT * FROM destinations WHERE id = ?")
    .bind(id)
    .first<DestinationRow>();
  if (!existing) return c.json({ error: "not found" }, 404);
  const b = await body(c);

  let encrypted = existing.encrypted_config;
  if (b.config !== undefined) {
    if (!b.config || typeof b.config !== "object" || Array.isArray(b.config)) {
      throw new BadRequest("config must be an object");
    }
    let current: Record<string, unknown> = {};
    try {
      current = await decryptJson(existing.encrypted_config, c.env.CHANNEL_SECRET_KEY);
    } catch {
      // Unreadable config can still be replaced in full.
    }
    // Masked values mean "keep the stored secret".
    const merged: Record<string, unknown> = { ...current };
    for (const [k, v] of Object.entries(b.config)) if (v !== MASK) merged[k] = v;
    encrypted = await encryptJson(
      validateDestinationConfig(existing.type, merged),
      c.env.CHANNEL_SECRET_KEY,
    );
  }

  const row = await c.env.DB.prepare(
    `UPDATE destinations SET name = ?, encrypted_config = ?, enabled = ?, updated_at = ?
     WHERE id = ? RETURNING *`,
  )
    .bind(
      b.name === undefined ? existing.name : text(b.name, "name", 100),
      encrypted,
      flag(b.enabled, existing.enabled),
      Date.now(),
      id,
    )
    .first<DestinationRow>();
  return c.json({ destination: await publicDestination(row as DestinationRow, c.env) });
});

admin.delete("/destinations/:id", async (c) => {
  const id = idParam(c.req.param("id"));
  const [res] = await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM destinations WHERE id = ?").bind(id),
    c.env.DB.prepare(
      `UPDATE routing_rules
         SET destination_ids_json = (
           SELECT COALESCE(json_group_array(value), '[]') FROM json_each(routing_rules.destination_ids_json)
           WHERE value != ?1)
       WHERE EXISTS (SELECT 1 FROM json_each(routing_rules.destination_ids_json) WHERE value = ?1)`,
    ).bind(id),
    c.env.DB.prepare("DELETE FROM digest_queue WHERE destination_id = ?").bind(id),
  ]);
  invalidateConfig();
  return res?.meta.changes ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

admin.post("/destinations/:id/test", async (c) => {
  const id = idParam(c.req.param("id"));
  const row = await c.env.DB.prepare("SELECT * FROM destinations WHERE id = ?")
    .bind(id)
    .first<DestinationRow>();
  if (!row) return c.json({ error: "not found" }, 404);
  const result = await deliverTo(c.env, row, {
    alert: {
      source: "flarehook",
      sourceInstance: "test",
      fingerprint: `flarehook:test:${id}`,
      status: "info",
      severity: "info",
      title: "Test alert from Flarehook",
      message: `If you can read this, the "${row.name}" destination is working.`,
      tags: { destination: row.name },
      timestamp: new Date().toISOString(),
      raw: null,
    },
    suppressedCount: 0,
  });
  return c.json({ ok: result.ok, error: result.error });
});

// --- Routing rules -----------------------------------------------------------

const SEVERITIES: Severity[] = ["info", "warning", "critical"];

function publicRule(row: RoutingRuleRow) {
  const { match_tags_json, destination_ids_json, ...rest } = row;
  return {
    ...rest,
    match_tags: JSON.parse(match_tags_json || "{}"),
    destination_ids: JSON.parse(destination_ids_json || "[]"),
    quiet_hours_allow_critical: row.quiet_hours_allow_critical === 1,
    stop_on_match: row.stop_on_match === 1,
    enabled: row.enabled === 1,
  };
}

/** Validates a rule body, using `base` for fields that are not provided. */
function ruleValues(b: Record<string, unknown>, base?: RoutingRuleRow) {
  const pick = <T>(key: string, fallback: T) => (b[key] === undefined ? fallback : b[key]);

  const name = b.name === undefined && base ? base.name : text(b.name, "name", 100);

  const priority = pick("priority", base?.priority ?? 100);
  if (!Number.isInteger(priority)) throw new BadRequest("priority must be an integer");

  const source = pick<unknown>("match_source", base?.match_source ?? null);
  if (source !== null && typeof source !== "string") {
    throw new BadRequest("match_source must be a string or null");
  }

  const severity = pick<unknown>("match_min_severity", base?.match_min_severity ?? "info");
  if (!SEVERITIES.includes(severity as Severity)) {
    throw new BadRequest("match_min_severity must be info, warning or critical");
  }

  const tags = pick<unknown>("match_tags", base ? JSON.parse(base.match_tags_json) : {});
  if (!tags || typeof tags !== "object" || Array.isArray(tags)) {
    throw new BadRequest("match_tags must be an object");
  }
  for (const v of Object.values(tags)) {
    if (typeof v !== "string") throw new BadRequest("match_tags values must be strings");
  }

  const cooldown = pick("cooldown_seconds", base?.cooldown_seconds ?? 300);
  if (!Number.isInteger(cooldown) || (cooldown as number) < 0 || (cooldown as number) > 604_800) {
    throw new BadRequest("cooldown_seconds must be between 0 and 604800");
  }

  const start = pick<unknown>("quiet_hours_start", base?.quiet_hours_start ?? null);
  const end = pick<unknown>("quiet_hours_end", base?.quiet_hours_end ?? null);
  for (const [label, v] of [
    ["quiet_hours_start", start],
    ["quiet_hours_end", end],
  ] as const) {
    if (v !== null && (typeof v !== "string" || parseClock(v) === undefined)) {
      throw new BadRequest(`${label} must be HH:MM or null`);
    }
  }
  if ((start === null) !== (end === null)) {
    throw new BadRequest("quiet_hours_start and quiet_hours_end must both be set or both be null");
  }

  const action = pick<unknown>("quiet_hours_action", base?.quiet_hours_action ?? "digest");
  if (action !== "drop" && action !== "digest") {
    throw new BadRequest("quiet_hours_action must be drop or digest");
  }

  const ids = pick<unknown>("destination_ids", base ? JSON.parse(base.destination_ids_json) : []);
  if (!Array.isArray(ids) || !ids.every((n) => Number.isInteger(n) && n > 0)) {
    throw new BadRequest("destination_ids must be an array of destination ids");
  }

  return {
    name,
    priority: priority as number,
    match_source: (source as string | null) || null,
    match_min_severity: severity as Severity,
    match_tags_json: JSON.stringify(tags),
    cooldown_seconds: cooldown as number,
    quiet_hours_start: start as string | null,
    quiet_hours_end: end as string | null,
    quiet_hours_action: action,
    quiet_hours_allow_critical: flag(
      b.quiet_hours_allow_critical,
      base?.quiet_hours_allow_critical ?? 1,
    ),
    stop_on_match: flag(b.stop_on_match, base?.stop_on_match ?? 0),
    destination_ids_json: JSON.stringify([...new Set(ids as number[])]),
    enabled: flag(b.enabled, base?.enabled ?? 1),
  };
}

admin.get("/rules", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM routing_rules ORDER BY priority, id",
  ).all<RoutingRuleRow>();
  return c.json({ items: results.map(publicRule) });
});

admin.post("/rules", async (c) => {
  const v = ruleValues(await body(c));
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO routing_rules
       (name, priority, match_source, match_min_severity, match_tags_json, cooldown_seconds,
        quiet_hours_start, quiet_hours_end, quiet_hours_action, quiet_hours_allow_critical,
        stop_on_match, destination_ids_json, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  )
    .bind(
      v.name,
      v.priority,
      v.match_source,
      v.match_min_severity,
      v.match_tags_json,
      v.cooldown_seconds,
      v.quiet_hours_start,
      v.quiet_hours_end,
      v.quiet_hours_action,
      v.quiet_hours_allow_critical,
      v.stop_on_match,
      v.destination_ids_json,
      v.enabled,
      now,
      now,
    )
    .first<RoutingRuleRow>();
  invalidateConfig();
  return c.json({ rule: publicRule(row as RoutingRuleRow) }, 201);
});

admin.patch("/rules/:id", async (c) => {
  const id = idParam(c.req.param("id"));
  const existing = await c.env.DB.prepare("SELECT * FROM routing_rules WHERE id = ?")
    .bind(id)
    .first<RoutingRuleRow>();
  if (!existing) return c.json({ error: "not found" }, 404);
  const v = ruleValues(await body(c), existing);
  const row = await c.env.DB.prepare(
    `UPDATE routing_rules SET
       name = ?, priority = ?, match_source = ?, match_min_severity = ?, match_tags_json = ?,
       cooldown_seconds = ?, quiet_hours_start = ?, quiet_hours_end = ?, quiet_hours_action = ?,
       quiet_hours_allow_critical = ?, stop_on_match = ?, destination_ids_json = ?, enabled = ?,
       updated_at = ?
     WHERE id = ? RETURNING *`,
  )
    .bind(
      v.name,
      v.priority,
      v.match_source,
      v.match_min_severity,
      v.match_tags_json,
      v.cooldown_seconds,
      v.quiet_hours_start,
      v.quiet_hours_end,
      v.quiet_hours_action,
      v.quiet_hours_allow_critical,
      v.stop_on_match,
      v.destination_ids_json,
      v.enabled,
      Date.now(),
      id,
    )
    .first<RoutingRuleRow>();
  invalidateConfig();
  return c.json({ rule: publicRule(row as RoutingRuleRow) });
});

admin.post("/rules/order", async (c) => {
  const b = await body(c);
  const ids = b.ids;
  if (!Array.isArray(ids) || !ids.every((n) => Number.isInteger(n))) {
    throw new BadRequest("ids must be an array of rule ids");
  }
  if (ids.length) {
    await c.env.DB.batch(
      ids.map((id, i) =>
        c.env.DB.prepare("UPDATE routing_rules SET priority = ?, updated_at = ? WHERE id = ?").bind(
          (i + 1) * 10,
          Date.now(),
          id,
        ),
      ),
    );
  }
  invalidateConfig();
  return c.json({ status: "ok" });
});

admin.delete("/rules/:id", async (c) => {
  const id = idParam(c.req.param("id"));
  // Alerts the rule queued for a digest stay queued; the scheduler sends
  // them with its next run because the rule no longer holds them back.
  const res = await c.env.DB.prepare("DELETE FROM routing_rules WHERE id = ?").bind(id).run();
  invalidateConfig();
  return res?.meta.changes ? c.body(null, 204) : c.json({ error: "not found" }, 404);
});

// --- Settings ----------------------------------------------------------------

async function readSettings(env: Env) {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all<{
    key: string;
    value: string;
  }>();
  const map = Object.fromEntries(results.map((r) => [r.key, r.value]));
  return {
    timezone: map.timezone ?? "UTC",
    log_retention_days: Number(map.log_retention_days ?? 30),
  };
}

admin.get("/settings", async (c) => c.json(await readSettings(c.env)));

admin.put("/settings", async (c) => {
  const b = await body(c);
  const statements: D1PreparedStatement[] = [];
  const upsert = (key: string, value: string) =>
    c.env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ).bind(key, value);
  if (b.timezone !== undefined) {
    if (typeof b.timezone !== "string" || !isValidTimeZone(b.timezone)) {
      throw new BadRequest("timezone must be an IANA time zone such as Europe/Berlin");
    }
    statements.push(upsert("timezone", b.timezone));
  }
  if (b.log_retention_days !== undefined) {
    const days = b.log_retention_days;
    if (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 365) {
      throw new BadRequest("log_retention_days must be between 1 and 365");
    }
    statements.push(upsert("log_retention_days", String(days)));
  }
  if (statements.length) await c.env.DB.batch(statements);
  invalidateConfig();
  return c.json(await readSettings(c.env));
});

// --- Alert logs --------------------------------------------------------------

const ACTIONS = [
  "sent",
  "partial",
  "failed",
  "deduplicated",
  "queued_digest",
  "dropped",
  "no_route",
];

admin.get("/logs", async (c) => {
  const q = c.req.query();
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.since) {
    where.push("id > ?");
    params.push(Number(q.since) || 0);
  }
  if (q.before) {
    where.push("id < ?");
    params.push(Number(q.before) || 0);
  }
  if (q.source) {
    where.push("source_slug = ?");
    params.push(q.source);
  }
  if (q.severity && SEVERITIES.includes(q.severity as Severity)) {
    where.push("severity = ?");
    params.push(q.severity);
  }
  if (q.action && ACTIONS.includes(q.action)) {
    where.push("action_taken = ?");
    params.push(q.action);
  }
  const sql = `SELECT id, fingerprint, source_slug, status, severity, title, message, action_taken,
                      destinations_notified_json, raw_json IS NOT NULL AS has_raw, created_at
               FROM alert_logs ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
               ORDER BY id DESC LIMIT ?`;
  const { results } = await c.env.DB.prepare(sql)
    .bind(...params, limit)
    .all<Record<string, unknown> & { id: number; destinations_notified_json: string }>();
  const items = results.map(({ destinations_notified_json, ...r }) => ({
    ...r,
    has_raw: r.has_raw === 1,
    destinations: JSON.parse(destinations_notified_json || "[]"),
  }));
  return c.json({
    items,
    next_before: items.length === limit ? items[items.length - 1]?.id : null,
  });
});

admin.get("/logs/:id/raw", async (c) => {
  const id = idParam(c.req.param("id"));
  const row = await c.env.DB.prepare("SELECT raw_json FROM alert_logs WHERE id = ?")
    .bind(id)
    .first<{ raw_json: string | null }>();
  if (!row?.raw_json) return c.json({ error: "not found" }, 404);
  return c.body(row.raw_json, 200, { "content-type": "application/json" });
});
