import { type HeartbeatConfig, parseHeartbeatConfig } from "../adapters/heartbeat";
import type { AlertStatus, Env, SourceRow, UnifiedAlert } from "../types";
import type { RuntimeConfig } from "./config";
import { fingerprintHash } from "./deduplicate";
import { dispatch, type PipelineResult, processAlert } from "./pipeline";
import { route } from "./router";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** A longer gap between scheduled runs means Flarehook itself was not running. */
const MAX_RUN_GAP_MS = 11 * MINUTE_MS;
const CHECKED_AT = "heartbeats_checked_at";

export interface HeartbeatRow {
  source_id: number;
  last_seen_at: number;
  watched_from: number;
  down_since: number | null;
  reminded_at: number | null;
}

function buildAlert(
  source: SourceRow,
  cfg: HeartbeatConfig,
  status: AlertStatus,
  title: string,
  message: string,
  now: number,
): UnifiedAlert {
  return {
    source: "heartbeat",
    sourceInstance: source.slug,
    fingerprint: `heartbeat:${source.slug}`,
    status,
    severity: cfg.severity,
    title,
    message,
    tags: {},
    timestamp: new Date(now).toISOString(),
    raw: null,
  };
}

/** A length of time in its two largest units, such as `1 hour 5 minutes`. */
export function formatDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / MINUTE_MS));
  const parts: [number, string][] = [
    [Math.floor(total / 1440), "day"],
    [Math.floor((total % 1440) / 60), "hour"],
    [total % 60, "minute"],
  ];
  const first = parts.findIndex(([n]) => n > 0);
  return parts
    .slice(first, first + 2)
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n} ${unit}${n === 1 ? "" : "s"}`)
    .join(" ");
}

/**
 * Records a check-in. One that ends an outage also sends the recovery, whose
 * delivery is returned as `background` for waitUntil().
 */
export async function checkIn(
  env: Env,
  source: SourceRow,
  now = Date.now(),
): Promise<Promise<void> | undefined> {
  // Reads the source again because the cached copy may be a few seconds old,
  // and a row written after it was disabled would outlive that.
  const recorded = await env.DB.prepare(
    `INSERT INTO heartbeats (source_id, last_seen_at, watched_from)
     SELECT id, ?2, ?2 FROM sources WHERE id = ?1 AND enabled = 1
     ON CONFLICT (source_id) DO UPDATE SET last_seen_at = excluded.last_seen_at
       WHERE down_since IS NULL`,
  )
    .bind(source.id, now)
    .run();
  if (recorded.meta.changes > 0) return undefined;

  const row = await env.DB.prepare("SELECT * FROM heartbeats WHERE source_id = ?")
    .bind(source.id)
    .first<HeartbeatRow>();
  if (!row || row.down_since === null) return undefined;

  // Only one of several simultaneous check-ins may send the recovery.
  const claim = await env.DB.prepare(
    `UPDATE heartbeats
        SET last_seen_at = ?2, watched_from = ?2, down_since = NULL, reminded_at = NULL
      WHERE source_id = ?1 AND down_since = ?3`,
  )
    .bind(source.id, now, row.down_since)
    .run();
  if (claim.meta.changes === 0) return undefined;

  try {
    return (await sendRecovery(env, source, row.down_since, now)).background;
  } catch (err) {
    // Let the next check-in send the recovery instead.
    await env.DB.prepare(
      "UPDATE heartbeats SET down_since = ?, reminded_at = ? WHERE source_id = ?",
    )
      .bind(row.down_since, row.reminded_at, source.id)
      .run();
    throw err;
  }
}

function sendRecovery(env: Env, source: SourceRow, downSince: number, now: number) {
  const cfg = parseHeartbeatConfig(JSON.parse(source.config_json));
  const title = `${source.name} is back online`;
  const message = `It was offline for ${formatDuration(now - downSince)}.`;
  return processAlert(env, source, buildAlert(source, cfg, "resolved", title, message, now), now);
}

/** Statements that make a heartbeat wait for its first check-in again. */
export function resetHeartbeat(env: Env, source: { id: number; slug: string }) {
  return [
    env.DB.prepare("DELETE FROM heartbeats WHERE source_id = ?").bind(source.id),
    env.DB.prepare("DELETE FROM alert_state WHERE source_slug = ?").bind(source.slug),
  ];
}

/**
 * Reports heartbeats that have gone silent, and reminds about those that still
 * are. Returns the outbound requests used.
 */
export async function checkHeartbeats(
  env: Env,
  config: RuntimeConfig,
  now: number,
  budget: number,
): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT h.* FROM heartbeats h JOIN sources s ON s.id = h.source_id
      WHERE s.enabled = 1 AND s.adapter_type = 'heartbeat' ORDER BY h.last_seen_at`,
  ).all<HeartbeatRow>();
  if (results.length === 0) return 0;

  if (await wasInterrupted(env, now)) {
    // Check-ins may have been lost along with the scheduled runs.
    await env.DB.prepare("UPDATE heartbeats SET watched_from = ? WHERE down_since IS NULL")
      .bind(now)
      .run();
    for (const row of results) row.watched_from = now;
  }

  const sources = new Map([...config.sources.values()].map((s) => [s.id, s]));
  let used = 0;
  for (const row of results) {
    if (used >= budget) break;
    const source = sources.get(row.source_id);
    if (!source) continue;
    try {
      const result = await checkOne(env, config, source, row, now);
      used += result?.requests ?? 0;
      await result?.background;
    } catch (err) {
      console.error(`heartbeat check of ${source.slug} failed`, err);
    }
  }
  return used;
}

/** Notes this run, and tells whether the runs before it were missing. */
async function wasInterrupted(env: Env, now: number): Promise<boolean> {
  const previous = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(CHECKED_AT)
    .first<{ value: string }>();
  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  )
    .bind(CHECKED_AT, String(now))
    .run();
  return !previous || now - Number(previous.value) > MAX_RUN_GAP_MS;
}

async function checkOne(
  env: Env,
  config: RuntimeConfig,
  source: SourceRow,
  row: HeartbeatRow,
  now: number,
): Promise<PipelineResult | undefined> {
  const cfg = parseHeartbeatConfig(JSON.parse(source.config_json));
  const silence = formatDuration(now - row.last_seen_at);

  if (row.down_since === null) {
    const silentFrom = Math.max(row.last_seen_at, row.watched_from);
    if (now - silentFrom < cfg.timeoutMinutes * MINUTE_MS) return undefined;
    // Fails when a check-in has arrived in the meantime.
    const claim = await env.DB.prepare(
      `UPDATE heartbeats SET down_since = last_seen_at, reminded_at = ?
        WHERE source_id = ? AND down_since IS NULL AND last_seen_at = ?`,
    )
      .bind(now, source.id, row.last_seen_at)
      .run();
    if (claim.meta.changes === 0) return undefined;
    const title = `${source.name} is offline`;
    const message = `No check-in for ${silence}.`;
    const alert = buildAlert(source, cfg, "firing", title, message, now);
    let result: PipelineResult;
    try {
      result = await processAlert(env, source, alert, now);
    } catch (err) {
      // Try again on the next run.
      await env.DB.prepare(
        "UPDATE heartbeats SET down_since = NULL, reminded_at = NULL WHERE source_id = ?",
      )
        .bind(source.id)
        .run();
      throw err;
    }
    return withMissedRecovery(env, source, row.last_seen_at, result, now);
  }

  const due = (row.reminded_at ?? row.down_since) + cfg.reminderHours * HOUR_MS;
  if (cfg.reminderHours === 0 || now < due) return undefined;
  const claim = await env.DB.prepare(
    `UPDATE heartbeats SET reminded_at = ?
      WHERE source_id = ? AND down_since = ? AND reminded_at IS ?`,
  )
    .bind(now, source.id, row.down_since, row.reminded_at)
    .run();
  if (claim.meta.changes === 0) return undefined;
  const title = `${source.name} is still offline`;
  const alert = buildAlert(source, cfg, "firing", title, `No check-in for ${silence}.`, now);
  // Skips deduplication: the interval is the user's choice, not the rule's cooldown.
  const routing = route(alert, config.rules, config.settings.timezone, new Date(now));
  return dispatch(env, alert, await fingerprintHash(alert.fingerprint), routing, 0, now);
}

/**
 * A check-in that arrived while the offline alert was being recorded found no
 * incident to resolve, so its recovery was dropped. Sends it after the alert.
 * If it was delivered after all, deduplication drops this one.
 */
async function withMissedRecovery(
  env: Env,
  source: SourceRow,
  downSince: number,
  offline: PipelineResult,
  now: number,
): Promise<PipelineResult> {
  const row = await env.DB.prepare(
    "SELECT last_seen_at FROM heartbeats WHERE source_id = ? AND down_since IS NULL",
  )
    .bind(source.id)
    .first<{ last_seen_at: number }>();
  if (!row) return offline;
  await offline.background;
  const recovery = await sendRecovery(env, source, downSince, Math.max(now, row.last_seen_at));
  return { ...recovery, requests: (offline.requests ?? 0) + (recovery.requests ?? 0) };
}
