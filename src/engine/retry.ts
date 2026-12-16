import type { ActionTaken, DestinationRow, Env, Notification } from "../types";
import { type DeliveryResult, deliverTo } from "./deliver";

/** Total delivery attempts per destination, including the first one. */
export const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 5 * 60_000;

/** Delay before the next attempt, after `attempts` attempts so far: 5, 10, 20, 40 minutes. */
export function retryDelay(attempts: number): number {
  return BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1);
}

export function isRetryable(r: DeliveryResult): boolean {
  return !r.ok && r.retryable === true;
}

/** Stores failed, retryable deliveries for the scheduler. */
export async function scheduleRetries(
  env: Env,
  logId: number | null,
  results: DeliveryResult[],
  notification: Notification,
  now: number,
): Promise<void> {
  const failed = results.filter(isRetryable);
  if (failed.length === 0) return;
  const payload = JSON.stringify(notification);
  await env.DB.batch(
    failed.map((r) =>
      env.DB.prepare(
        `INSERT INTO delivery_retries
           (destination_id, alert_log_id, payload_json, attempts, last_error, next_attempt_at, created_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)`,
      ).bind(r.id, logId, payload, r.error ?? null, now + retryDelay(1), now),
    ),
  );
}

interface RetryRow {
  id: number;
  destination_id: number;
  alert_log_id: number | null;
  payload_json: string;
  attempts: number;
  next_attempt_at: number;
}

/**
 * Retries due deliveries. Each retry uses one outbound request, so the
 * caller passes how many it may make in this run. Returns how many it used.
 */
export async function runRetries(env: Env, now: number, budget: number): Promise<number> {
  if (budget <= 0) return 0;
  const { results: due } = await env.DB.prepare(
    `SELECT id, destination_id, alert_log_id, payload_json, attempts, next_attempt_at
       FROM delivery_retries WHERE next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?`,
  )
    .bind(now, budget)
    .all<RetryRow>();

  let used = 0;
  for (const row of due) {
    // Claim the row so an overlapping run cannot send it twice.
    const claim = await env.DB.prepare(
      "UPDATE delivery_retries SET next_attempt_at = ? WHERE id = ? AND next_attempt_at = ?",
    )
      .bind(now + retryDelay(row.attempts + 1), row.id, row.next_attempt_at)
      .run();
    if (claim.meta.changes !== 1) continue;

    const destination = await env.DB.prepare(
      "SELECT * FROM destinations WHERE id = ? AND enabled = 1",
    )
      .bind(row.destination_id)
      .first<DestinationRow>();
    if (!destination) {
      await finish(env, row, { ok: false, error: "Destination was removed or disabled" });
      continue;
    }

    let notification: Notification;
    try {
      notification = JSON.parse(row.payload_json) as Notification;
    } catch {
      await finish(env, row, { ok: false, error: "Stored notification is not valid" });
      continue;
    }

    used++;
    const result = await deliverTo(env, destination, notification);
    const attempts = row.attempts + 1;
    if (result.ok) {
      await finish(env, row, { ok: true, attempts });
    } else if (result.retryable && attempts < MAX_ATTEMPTS) {
      await env.DB.prepare(
        "UPDATE delivery_retries SET attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?",
      )
        .bind(attempts, result.error ?? null, now + retryDelay(attempts), row.id)
        .run();
    } else {
      await finish(env, row, { ok: false, error: result.error, attempts });
    }
  }
  return used;
}

/** Removes a retry and records its final result in the alert log entry. */
async function finish(
  env: Env,
  row: RetryRow,
  result: { ok: boolean; error?: string; attempts?: number },
): Promise<void> {
  const statements = [env.DB.prepare("DELETE FROM delivery_retries WHERE id = ?").bind(row.id)];
  if (row.alert_log_id !== null) {
    const log = await env.DB.prepare(
      "SELECT action_taken, destinations_notified_json FROM alert_logs WHERE id = ?",
    )
      .bind(row.alert_log_id)
      .first<{ action_taken: ActionTaken; destinations_notified_json: string }>();
    if (log) {
      const entries = patchEntries(log.destinations_notified_json, row.destination_id, result);
      statements.push(
        env.DB.prepare(
          "UPDATE alert_logs SET destinations_notified_json = ?, action_taken = ? WHERE id = ?",
        ).bind(JSON.stringify(entries), actionFor(entries, log.action_taken), row.alert_log_id),
      );
    }
  }
  await env.DB.batch(statements);
}

type Entry = Record<string, unknown>;

export function patchEntries(
  json: string,
  destinationId: number,
  result: { ok: boolean; error?: string; attempts?: number },
): Entry[] {
  let entries: Entry[];
  try {
    const parsed: unknown = JSON.parse(json);
    entries = Array.isArray(parsed) ? (parsed as Entry[]) : [];
  } catch {
    entries = [];
  }
  return entries.map((e) => {
    if (e.id !== destinationId || e.queued) return e;
    const { retrying: _r, error: _e, ...rest } = e;
    const next: Entry = { ...rest, ok: result.ok };
    if (result.attempts) next.attempts = result.attempts;
    if (!result.ok && result.error) next.error = result.error;
    return next;
  });
}

/** Recomputes sent/partial/failed from the delivery entries of a log row. */
export function actionFor(entries: Entry[], current: ActionTaken): ActionTaken {
  if (current !== "sent" && current !== "partial" && current !== "failed") return current;
  const delivered = entries.filter((e) => typeof e.ok === "boolean");
  if (delivered.length === 0) return current;
  const ok = delivered.filter((e) => e.ok === true).length;
  if (ok === delivered.length) return "sent";
  return ok === 0 ? "failed" : "partial";
}
