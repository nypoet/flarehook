import { getDriver } from "../destinations";
import { decryptJson } from "../lib/crypto";
import { DeliveryError, type DestinationRow, type Env, type Notification } from "../types";

export interface DeliveryResult {
  id: number;
  name: string;
  type: string;
  ok: boolean;
  error?: string;
  retryable?: boolean;
}

export async function loadDestinations(env: Env, ids: number[]): Promise<DestinationRow[]> {
  if (ids.length === 0) return [];
  const { results } = await env.DB.prepare(
    "SELECT * FROM destinations WHERE enabled = 1 AND id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(ids))
    .all<DestinationRow>();
  return results;
}

export async function deliverTo(
  env: Env,
  destination: DestinationRow,
  notification: Notification,
): Promise<DeliveryResult> {
  const base = { id: destination.id, name: destination.name, type: destination.type };
  const driver = getDriver(destination.type);
  if (!driver) return { ...base, ok: false, error: "Unknown destination type", retryable: false };
  try {
    const raw = await decryptJson(destination.encrypted_config, env.CHANNEL_SECRET_KEY);
    const config = driver.parseConfig(raw);
    await driver.send(notification, config, env);
    return { ...base, ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const retryable = err instanceof DeliveryError ? err.retryable : false;
    return { ...base, ok: false, error: message.slice(0, 500), retryable };
  }
}

/** Sends to every destination concurrently. Never throws. */
export async function deliverAll(
  env: Env,
  destinationRows: DestinationRow[],
  notification: Notification,
): Promise<DeliveryResult[]> {
  const settled = await Promise.allSettled(
    destinationRows.map((d) => deliverTo(env, d, notification)),
  );
  return settled.map((s, i) => {
    if (s.status === "fulfilled") return s.value;
    const d = destinationRows[i] as DestinationRow;
    return { id: d.id, name: d.name, type: d.type, ok: false, error: String(s.reason) };
  });
}
