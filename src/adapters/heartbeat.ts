import { type Adapter, AdapterError, type Severity } from "../types";
import { isSeverity } from "./util";

/** Configuration of a heartbeat source, stored in `sources.config_json`. */
export interface HeartbeatConfig {
  /** Silence after which the source counts as offline. */
  timeoutMinutes: number;
  severity: Severity;
  /** Hours between reminders while offline. 0 turns them off. */
  reminderHours: number;
}

/** The scheduler runs every five minutes, so a shorter timeout has no effect. */
export const MIN_TIMEOUT_MINUTES = 5;
const MAX_TIMEOUT_MINUTES = 7 * 24 * 60;
const MAX_REMINDER_HOURS = 7 * 24;

export function parseHeartbeatConfig(input: unknown): HeartbeatConfig {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new AdapterError("Heartbeat config must be an object");
  }
  const c = input as Record<string, unknown>;
  const whole = (key: string, fallback: number, min: number, max: number): number => {
    const value = c[key] ?? fallback;
    if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
      throw new AdapterError(`${key} must be a whole number from ${min} to ${max}`);
    }
    return value as number;
  };
  const severity = c.severity ?? "critical";
  if (!isSeverity(severity)) {
    throw new AdapterError("severity must be critical, warning or info");
  }
  return {
    timeoutMinutes: whole("timeoutMinutes", 10, MIN_TIMEOUT_MINUTES, MAX_TIMEOUT_MINUTES),
    severity,
    reminderHours: whole("reminderHours", 0, 0, MAX_REMINDER_HOURS),
  };
}

/**
 * A source that only checks in. Its requests carry no alert: the ingest route
 * records them, and the scheduler raises an alert when they stop.
 */
export const heartbeat: Adapter = {
  type: "heartbeat",
  parse() {
    throw new AdapterError("Heartbeat sources do not accept alerts");
  },
};
