import { statusLabel } from "../destinations/format";
import type { DestinationRow, Env, Notification, RoutingRuleRow, UnifiedAlert } from "../types";
import type { RuntimeConfig } from "./config";
import { deliverTo } from "./deliver";
import { logStatement, summarize } from "./pipeline";
import { isRetryable, scheduleRetries } from "./retry";
import { inWindow, minutesInZone } from "./router";

/** Alerts listed in one digest message; the rest are counted. */
const MAX_LINES = 30;
/** Queue rows read per digest. Anything beyond is sent in the next run. */
const MAX_ROWS = 200;

interface QueueGroup {
  rule_id: number;
  destination_id: number;
}

/**
 * Sends one digest per rule and destination whose quiet hours have ended.
 * A group is also flushed when its rule was deleted, disabled or no longer
 * has quiet hours. Returns the number of outbound requests used.
 */
export async function flushDigests(
  env: Env,
  config: RuntimeConfig,
  now: number,
  budget: number,
): Promise<number> {
  if (budget <= 0) return 0;
  const { results: groups } = await env.DB.prepare(
    "SELECT DISTINCT rule_id, destination_id FROM digest_queue ORDER BY rule_id, destination_id",
  ).all<QueueGroup>();

  const minutes = minutesInZone(new Date(now), config.settings.timezone);
  let used = 0;
  for (const group of groups) {
    if (used >= budget) break;
    const rule = config.rules.find((r) => r.id === group.rule_id);
    if (rule && stillQuiet(rule, minutes)) continue;

    const { results: rows } = await env.DB.prepare(
      `SELECT id, alert_json FROM digest_queue
        WHERE rule_id = ? AND destination_id = ? ORDER BY id LIMIT ?`,
    )
      .bind(group.rule_id, group.destination_id, MAX_ROWS)
      .all<{ id: number; alert_json: string }>();
    const ids = rows.map((r) => r.id);
    const remove = env.DB.prepare(
      "DELETE FROM digest_queue WHERE id IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(ids));

    const destination = await env.DB.prepare(
      "SELECT * FROM destinations WHERE id = ? AND enabled = 1",
    )
      .bind(group.destination_id)
      .first<DestinationRow>();
    if (!destination) {
      await remove.run();
      continue;
    }

    const alerts = rows.flatMap((r) => {
      try {
        return [JSON.parse(r.alert_json) as UnifiedAlert];
      } catch {
        return [];
      }
    });
    if (alerts.length === 0) {
      await remove.run();
      continue;
    }

    const notification = buildDigest(alerts, rule?.name, config.settings.timezone, now, group);
    used++;
    const result = await deliverTo(env, destination, notification);
    const action = result.ok ? "sent" : "failed";
    const entry = await env.DB.batch([
      remove,
      logStatement(
        env,
        notification.alert,
        action,
        [summarize(result, isRetryable(result))],
        null,
        now,
      ),
    ]);
    const logId = (entry[1]?.results?.[0] as { id?: number } | undefined)?.id ?? null;
    await scheduleRetries(env, logId, [result], notification, now);
  }
  return used;
}

function stillQuiet(rule: RoutingRuleRow, minutes: number): boolean {
  if (!rule.quiet_hours_start || !rule.quiet_hours_end) return false;
  return inWindow(minutes, rule.quiet_hours_start, rule.quiet_hours_end);
}

/** Builds a single info notification that lists the queued alerts. */
export function buildDigest(
  alerts: UnifiedAlert[],
  ruleName: string | undefined,
  timezone: string,
  now: number,
  group: QueueGroup,
): Notification {
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const lines = alerts.slice(0, MAX_LINES).map((a) => {
    const at = Number.isNaN(Date.parse(a.timestamp))
      ? ""
      : `, ${time.format(new Date(a.timestamp))}`;
    return `• [${statusLabel(a)}] ${a.title} (${a.sourceInstance}${at})`;
  });
  if (alerts.length > MAX_LINES) lines.push(`…and ${alerts.length - MAX_LINES} more.`);
  const count = `${alerts.length} alert${alerts.length === 1 ? "" : "s"}`;

  return {
    suppressedCount: 0,
    alert: {
      source: "flarehook",
      sourceInstance: "digest",
      fingerprint: `digest:rule:${group.rule_id}:destination:${group.destination_id}`,
      status: "info",
      severity: "info",
      title: `Quiet hours digest: ${count}`,
      message: lines.join("\n"),
      tags: ruleName ? { rule: ruleName } : {},
      timestamp: new Date(now).toISOString(),
      raw: null,
    },
  };
}
