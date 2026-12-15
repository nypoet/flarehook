import type { ActionTaken, Env, SourceRow, UnifiedAlert } from "../types";
import { getConfig } from "./config";
import {
  decide,
  effectiveSeverity,
  fingerprintHash,
  loadState,
  stateNotifiedStatement,
  stateSuppressedStatement,
} from "./deduplicate";
import { type DeliveryResult, deliverAll, loadDestinations } from "./deliver";
import { route } from "./router";

export interface PipelineResult {
  action: ActionTaken;
  fingerprint: string;
  /** Resolves once background delivery and logging finish. */
  background?: Promise<void>;
}

/**
 * Runs dedup and routing synchronously, then returns. Delivery and the final
 * log entry happen in `background`, which callers pass to waitUntil().
 */
export async function processAlert(
  env: Env,
  source: SourceRow,
  input: UnifiedAlert,
  now = Date.now(),
): Promise<PipelineResult> {
  const config = await getConfig(env, now);
  const hash = await fingerprintHash(input.fingerprint);
  const state = await loadState(env, hash);
  const alert: UnifiedAlert = { ...input, severity: effectiveSeverity(input, state) };
  const raw = source.store_raw ? safeJson(input.raw) : null;
  const log = (action: ActionTaken, destinations: unknown[] = []) =>
    logStatement(env, alert, action, destinations, raw, now);

  const routing = route(alert, config.rules, config.settings.timezone, new Date(now));
  if (routing.matched.length === 0) {
    await log("no_route").run();
    return { action: "no_route", fingerprint: alert.fingerprint };
  }

  const decision = decide(state, alert, now, routing.cooldownSeconds);
  if (decision.kind === "suppress") {
    const update = stateSuppressedStatement(env, hash, alert, decision, now);
    await env.DB.batch(update ? [update, log("deduplicated")] : [log("deduplicated")]);
    return { action: "deduplicated", fingerprint: alert.fingerprint };
  }

  // A notification dropped by quiet hours was never seen, so it does not
  // update the state; its recovery is then not sent on its own either.
  const handled = routing.deliver.length > 0 || routing.digest.size > 0;
  const statements: D1PreparedStatement[] = handled
    ? [stateNotifiedStatement(env, hash, alert, now)]
    : [];
  const { raw: _raw, ...stored } = alert;
  for (const [destinationId, ruleId] of routing.digest) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO digest_queue (rule_id, destination_id, alert_json, created_at) VALUES (?, ?, ?, ?)",
      ).bind(ruleId, destinationId, JSON.stringify(stored), now),
    );
  }

  if (routing.deliver.length === 0) {
    const action: ActionTaken = routing.digest.size > 0 ? "queued_digest" : "dropped";
    const queued = [...routing.digest.keys()].map((id) => ({ id, queued: true }));
    statements.push(log(action, queued));
    await env.DB.batch(statements);
    return { action, fingerprint: alert.fingerprint };
  }

  // Record the delivery before sending so concurrent duplicates are suppressed.
  await env.DB.batch(statements);

  const notification = { alert, suppressedCount: decision.suppressedCount };
  const background = (async () => {
    const rows = await loadDestinations(env, routing.deliver);
    const results = await deliverAll(env, rows, notification);
    const summary: unknown[] = results.map(summarize);
    for (const id of routing.digest.keys()) summary.push({ id, queued: true });
    await log(outcome(results), summary).run();
  })().catch((err) => {
    console.error("delivery failed", err);
  });

  return { action: "sent", fingerprint: alert.fingerprint, background };
}

function outcome(results: DeliveryResult[]): ActionTaken {
  if (results.length === 0) return "failed";
  const ok = results.filter((r) => r.ok).length;
  if (ok === results.length) return "sent";
  return ok === 0 ? "failed" : "partial";
}

function summarize(r: DeliveryResult) {
  return r.ok
    ? { id: r.id, name: r.name, type: r.type, ok: true }
    : { id: r.id, name: r.name, type: r.type, ok: false, error: r.error };
}

function logStatement(
  env: Env,
  alert: UnifiedAlert,
  action: ActionTaken,
  destinations: unknown[],
  raw: string | null,
  now: number,
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO alert_logs
       (fingerprint, source_slug, status, severity, title, message, action_taken,
        destinations_notified_json, raw_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    alert.fingerprint,
    alert.sourceInstance,
    alert.status,
    alert.severity,
    alert.title,
    alert.message,
    action,
    JSON.stringify(destinations),
    raw,
    now,
  );
}

const MAX_RAW_BYTES = 32_768;

function safeJson(value: unknown): string | null {
  try {
    const s = JSON.stringify(value);
    return s.length > MAX_RAW_BYTES ? s.slice(0, MAX_RAW_BYTES) : s;
  } catch {
    return null;
  }
}
