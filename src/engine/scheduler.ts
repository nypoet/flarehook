import type { AlertStateRow, Env, UnifiedAlert } from "../types";
import { getConfig, invalidateConfig, type RuntimeConfig } from "./config";
import { flushDigests } from "./digest";
import { checkHeartbeats } from "./heartbeat";
import { dispatch } from "./pipeline";
import { runRetries } from "./retry";
import { route } from "./router";

export const FREQUENT_CRON = "*/5 * * * *";
export const DAILY_CRON = "0 4 * * *";

/**
 * Outbound requests one scheduled run may make. The Workers Free plan allows
 * 50 subrequests per invocation; the rest is headroom for retries inside
 * drivers and for held alerts with several destinations.
 */
const REQUEST_BUDGET = 30;
const HELD_PER_RUN = 10;
const DAY_MS = 86_400_000;

export async function runScheduled(env: Env, cron: string, now = Date.now()): Promise<void> {
  if (cron === DAILY_CRON) {
    await cleanup(env, now);
    return;
  }
  // Read rules and settings fresh: the scheduler acts on them directly.
  invalidateConfig();
  const config = await getConfig(env, now);
  let budget = REQUEST_BUDGET;
  budget -= await checkHeartbeats(env, config, now, budget);
  budget -= await releaseHeld(env, config, now, budget);
  budget -= await flushDigests(env, config, now, budget);
  await runRetries(env, now, budget);
}

/**
 * Delivers firing alerts held by flap damping once their cooldown has passed
 * without a recovery cancelling them. Returns the outbound requests used.
 */
export async function releaseHeld(
  env: Env,
  config: RuntimeConfig,
  now: number,
  budget: number,
): Promise<number> {
  if (budget <= 0) return 0;
  const { results } = await env.DB.prepare(
    `SELECT * FROM alert_state
      WHERE pending_due_at IS NOT NULL AND pending_due_at <= ?
      ORDER BY pending_due_at LIMIT ?`,
  )
    .bind(now, HELD_PER_RUN)
    .all<AlertStateRow>();

  let used = 0;
  for (const state of results) {
    if (used >= budget) break;
    // Claim the held alert; a recovery that arrived meanwhile has cleared it.
    const claim = await env.DB.prepare(
      `UPDATE alert_state SET pending_json = NULL, pending_due_at = NULL, updated_at = ?
        WHERE fingerprint_hash = ? AND pending_due_at = ?`,
    )
      .bind(now, state.fingerprint_hash, state.pending_due_at)
      .run();
    if (claim.meta.changes !== 1 || !state.pending_json) continue;

    let alert: UnifiedAlert;
    try {
      alert = { ...(JSON.parse(state.pending_json) as UnifiedAlert), raw: null };
    } catch {
      continue;
    }
    const routing = route(alert, config.rules, config.settings.timezone, new Date(now));
    // The held alert itself was counted as suppressed when it was held.
    const suppressed = Math.max(0, state.suppressed_count - 1);
    const result = await dispatch(env, alert, state.fingerprint_hash, routing, suppressed, now);
    if (result.background) {
      used += routing.deliver.length;
      await result.background;
    }
  }
  return used;
}

/** Daily removal of old logs, stale state and abandoned queue rows. */
export async function cleanup(env: Env, now: number): Promise<void> {
  invalidateConfig();
  const { settings } = await getConfig(env, now);
  const logCutoff = now - settings.logRetentionDays * DAY_MS;
  // State for resolved and info alerts only matters within cooldowns, but is
  // kept at least as long as the logs. Open incidents are kept for a year so
  // their recovery is still recognized.
  const stateCutoff = now - Math.max(settings.logRetentionDays, 30) * DAY_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM alert_logs WHERE created_at < ?").bind(logCutoff),
    env.DB.prepare(
      `DELETE FROM alert_state
        WHERE pending_json IS NULL AND updated_at < ?
          AND (last_status != 'firing' OR updated_at < ?)`,
    ).bind(stateCutoff, now - 365 * DAY_MS),
    env.DB.prepare("DELETE FROM digest_queue WHERE created_at < ?").bind(now - 7 * DAY_MS),
    env.DB.prepare("DELETE FROM delivery_retries WHERE created_at < ?").bind(now - 2 * DAY_MS),
  ]);
}
