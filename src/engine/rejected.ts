import type { Env, SourceRow } from "../types";
import { logStatement } from "./pipeline";

/** Services often retry a rejected request, so the same problem is logged once in a while. */
const REPEAT_MS = 5 * 60_000;
const MAX_KEPT_BODY = 4096;

/**
 * Logs a webhook that had a valid token but could not be read. Most services only
 * show "400", so the alert log is where the reason can be found.
 */
export async function logRejected(
  env: Env,
  source: SourceRow,
  reason: string,
  body: string,
  now = Date.now(),
): Promise<void> {
  const fingerprint = `flarehook:rejected:${source.slug}`;
  const recent = await env.DB.prepare(
    "SELECT 1 FROM alert_logs WHERE fingerprint = ? AND message = ? AND created_at > ? LIMIT 1",
  )
    .bind(fingerprint, reason, now - REPEAT_MS)
    .first();
  if (recent) return;
  await logStatement(
    env,
    {
      source: source.adapter_type,
      sourceInstance: source.slug,
      fingerprint,
      status: "info",
      severity: "warning",
      title: `Webhook from ${source.name} could not be read`,
      message: reason,
      tags: {},
      timestamp: new Date(now).toISOString(),
      raw: null,
    },
    "failed",
    [],
    source.store_raw && body ? JSON.stringify(body.slice(0, MAX_KEPT_BODY)) : null,
    now,
  ).run();
}
