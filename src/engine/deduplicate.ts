import { sha256Hex } from "../lib/crypto";
import {
  type AlertStateRow,
  type Env,
  SEVERITY_RANK,
  type Severity,
  type UnifiedAlert,
} from "../types";

export type DedupDecision =
  | { kind: "notify"; suppressedCount: number }
  | {
      kind: "suppress";
      reason: "repeat" | "flap" | "no-incident";
      /** Hold this alert and deliver it later if it is still current. */
      hold?: { dueAt: number };
      /** Discard a previously held alert. */
      clearPending?: boolean;
    };

export function fingerprintHash(fingerprint: string): Promise<string> {
  return sha256Hex(fingerprint);
}

export async function loadState(env: Env, hash: string): Promise<AlertStateRow | null> {
  return env.DB.prepare("SELECT * FROM alert_state WHERE fingerprint_hash = ?")
    .bind(hash)
    .first<AlertStateRow>();
}

/**
 * Decides whether an alert should be delivered, given the last delivered
 * state for its fingerprint.
 *
 * - Repeats of the same firing alert inside the cooldown are suppressed.
 * - A recovery from a delivered firing alert is always delivered.
 * - A firing alert that follows an info notification is delivered.
 * - A firing alert that follows a delivered recovery inside the cooldown is a
 *   flap: it is held and delivered by the scheduler once the cooldown ends,
 *   unless a recovery arrives first and cancels it.
 * - A severity increase is always delivered.
 * - A recovery with no delivered incident is not delivered.
 */
export function decide(
  state: AlertStateRow | null,
  alert: UnifiedAlert,
  now: number,
  cooldownSeconds: number,
): DedupDecision {
  if (!state) {
    return alert.status === "resolved"
      ? { kind: "suppress", reason: "no-incident" }
      : { kind: "notify", suppressedCount: 0 };
  }

  const dueAt = state.last_notified_at + cooldownSeconds * 1000;
  const withinCooldown = now < dueAt;
  const count = state.suppressed_count;

  switch (alert.status) {
    case "firing": {
      if (state.last_status === "firing") {
        const escalated =
          SEVERITY_RANK[alert.severity] > SEVERITY_RANK[state.last_severity as Severity];
        if (withinCooldown && !escalated) return { kind: "suppress", reason: "repeat" };
        return { kind: "notify", suppressedCount: count };
      }
      if (withinCooldown && state.last_status === "resolved") {
        return { kind: "suppress", reason: "flap", hold: { dueAt } };
      }
      return { kind: "notify", suppressedCount: count };
    }
    case "resolved": {
      if (state.last_status === "firing") return { kind: "notify", suppressedCount: count };
      return {
        kind: "suppress",
        reason: state.pending_json ? "flap" : "repeat",
        clearPending: state.pending_json !== null,
      };
    }
    default: {
      if (withinCooldown) return { kind: "suppress", reason: "repeat" };
      return { kind: "notify", suppressedCount: count };
    }
  }
}

/**
 * Severity used for routing. A recovery takes the severity of the incident it
 * resolves, so it follows the same routes and quiet-hour handling. The
 * adapter's own severity for a recovery is only used when no incident is known.
 */
export function effectiveSeverity(alert: UnifiedAlert, state: AlertStateRow | null): Severity {
  if (alert.status !== "resolved" || !state) return alert.severity;
  return state.last_severity as Severity;
}

export function stateNotifiedStatement(
  env: Env,
  hash: string,
  alert: UnifiedAlert,
  now: number,
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO alert_state
       (fingerprint_hash, fingerprint, source_slug, last_status, last_severity,
        last_notified_at, suppressed_count, pending_json, pending_due_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, NULL, NULL, ?6)
     ON CONFLICT (fingerprint_hash) DO UPDATE SET
       last_status = excluded.last_status,
       last_severity = excluded.last_severity,
       last_notified_at = excluded.last_notified_at,
       suppressed_count = 0,
       pending_json = NULL,
       pending_due_at = NULL,
       updated_at = excluded.updated_at`,
  ).bind(hash, alert.fingerprint, alert.sourceInstance, alert.status, alert.severity, now);
}

export function stateSuppressedStatement(
  env: Env,
  hash: string,
  alert: UnifiedAlert,
  decision: Extract<DedupDecision, { kind: "suppress" }>,
  now: number,
): D1PreparedStatement | undefined {
  if (decision.reason === "no-incident") return undefined;
  if (decision.hold) {
    const { raw: _raw, ...pending } = alert;
    return env.DB.prepare(
      `UPDATE alert_state
         SET suppressed_count = suppressed_count + 1,
             pending_json = ?2, pending_due_at = ?3, updated_at = ?4
       WHERE fingerprint_hash = ?1`,
    ).bind(hash, JSON.stringify(pending), decision.hold.dueAt, now);
  }
  if (decision.clearPending) {
    return env.DB.prepare(
      `UPDATE alert_state
         SET suppressed_count = suppressed_count + 1,
             pending_json = NULL, pending_due_at = NULL, updated_at = ?2
       WHERE fingerprint_hash = ?1`,
    ).bind(hash, now);
  }
  return env.DB.prepare(
    `UPDATE alert_state
       SET suppressed_count = suppressed_count + 1, updated_at = ?2
     WHERE fingerprint_hash = ?1`,
  ).bind(hash, now);
}
