import type { Env, RoutingRuleRow, SourceRow } from "../types";

export interface Settings {
  timezone: string;
  logRetentionDays: number;
}

export interface RuntimeConfig {
  sources: Map<string, SourceRow>;
  rules: RoutingRuleRow[];
  settings: Settings;
  loadedAt: number;
}

/**
 * Sources, rules and settings are read on every alert but change rarely, so
 * each isolate keeps a short-lived copy. Admin writes call invalidateConfig()
 * for the isolate that served them; other isolates pick up changes within TTL.
 */
const TTL_MS = 10_000;

let cached: RuntimeConfig | undefined;
let inflight: Promise<RuntimeConfig> | undefined;

export function invalidateConfig(): void {
  cached = undefined;
}

export async function getConfig(env: Env, now = Date.now()): Promise<RuntimeConfig> {
  if (cached && now - cached.loadedAt < TTL_MS) return cached;
  if (!inflight) {
    inflight = loadConfig(env, now).finally(() => {
      inflight = undefined;
    });
  }
  cached = await inflight;
  return cached;
}

async function loadConfig(env: Env, now: number): Promise<RuntimeConfig> {
  const [sources, rules, settings] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM sources"),
    env.DB.prepare("SELECT * FROM routing_rules WHERE enabled = 1 ORDER BY priority ASC, id ASC"),
    env.DB.prepare("SELECT key, value FROM settings"),
  ]);
  const sourceMap = new Map<string, SourceRow>();
  for (const row of (sources?.results ?? []) as SourceRow[]) sourceMap.set(row.slug, row);
  return {
    sources: sourceMap,
    rules: (rules?.results ?? []) as RoutingRuleRow[],
    settings: parseSettings((settings?.results ?? []) as { key: string; value: string }[]),
    loadedAt: now,
  };
}

export function parseSettings(rows: { key: string; value: string }[]): Settings {
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const timezone = map.get("timezone") || "UTC";
  const retention = Number(map.get("log_retention_days"));
  return {
    timezone: isValidTimeZone(timezone) ? timezone : "UTC",
    logRetentionDays: Number.isInteger(retention) && retention > 0 ? retention : 30,
  };
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
