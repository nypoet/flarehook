import { type RoutingRuleRow, SEVERITY_RANK, type Severity, type UnifiedAlert } from "../types";

export interface RouteResult {
  matched: RoutingRuleRow[];
  /** Shortest cooldown among matched rules, in seconds. */
  cooldownSeconds: number;
  /** Destinations to notify now. */
  deliver: number[];
  /** Destinations to queue for the digest, mapped to the rule that queued them. */
  digest: Map<number, number>;
  /** True when at least one rule matched but quiet hours dropped it. */
  dropped: boolean;
}

/**
 * Evaluates enabled rules in priority order. Every matching rule applies
 * until one with stop_on_match is reached. `rules` must already be sorted.
 */
export function route(
  alert: UnifiedAlert,
  rules: RoutingRuleRow[],
  timezone: string,
  now: Date,
): RouteResult {
  const matched: RoutingRuleRow[] = [];
  const deliver = new Set<number>();
  const digest = new Map<number, number>();
  let dropped = false;
  let cooldown = Number.POSITIVE_INFINITY;
  let localMinutes: number | undefined;

  for (const rule of rules) {
    if (!rule.enabled || !matches(rule, alert)) continue;
    matched.push(rule);
    cooldown = Math.min(cooldown, rule.cooldown_seconds);
    const destinations = parseIds(rule.destination_ids_json);

    let quiet = false;
    if (rule.quiet_hours_start && rule.quiet_hours_end) {
      localMinutes ??= minutesInZone(now, timezone);
      quiet = inWindow(localMinutes, rule.quiet_hours_start, rule.quiet_hours_end);
    }
    const bypass = quiet && rule.quiet_hours_allow_critical === 1 && alert.severity === "critical";

    if (!quiet || bypass) {
      for (const id of destinations) deliver.add(id);
    } else if (rule.quiet_hours_action === "digest") {
      for (const id of destinations) if (!digest.has(id)) digest.set(id, rule.id);
    } else {
      dropped = true;
    }

    if (rule.stop_on_match) break;
  }

  for (const id of deliver) digest.delete(id);

  return {
    matched,
    cooldownSeconds: Number.isFinite(cooldown) ? cooldown : 0,
    deliver: [...deliver],
    digest,
    dropped,
  };
}

export function matches(rule: RoutingRuleRow, alert: UnifiedAlert): boolean {
  if (rule.match_source && rule.match_source !== alert.sourceInstance) return false;
  if (SEVERITY_RANK[alert.severity] < SEVERITY_RANK[rule.match_min_severity as Severity]) {
    return false;
  }
  const tags = parseTags(rule.match_tags_json);
  for (const [key, value] of Object.entries(tags)) {
    if (alert.tags[key] !== value) return false;
  }
  return true;
}

/** True when `minutes` (minutes since local midnight) is inside [start, end). */
export function inWindow(minutes: number, start: string, end: string): boolean {
  const s = parseClock(start);
  const e = parseClock(end);
  if (s === undefined || e === undefined || s === e) return false;
  return s < e ? minutes >= s && minutes < e : minutes >= s || minutes < e;
}

export function parseClock(value: string): number | undefined {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function minutesInZone(date: Date, timezone: string): number {
  let fmt = formatters.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timezone, fmt);
  }
  let hour = 0;
  let minute = 0;
  for (const part of fmt.formatToParts(date)) {
    if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
  }
  return hour * 60 + minute;
}

const idCache = new Map<string, number[]>();
const tagCache = new Map<string, Record<string, string>>();

function parseIds(json: string): number[] {
  let ids = idCache.get(json);
  if (!ids) {
    try {
      const parsed: unknown = JSON.parse(json);
      ids = Array.isArray(parsed) ? parsed.filter((n): n is number => Number.isInteger(n)) : [];
    } catch {
      ids = [];
    }
    idCache.set(json, ids);
  }
  return ids;
}

function parseTags(json: string): Record<string, string> {
  let tags = tagCache.get(json);
  if (!tags) {
    tags = {};
    try {
      const parsed: unknown = JSON.parse(json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") tags[k] = v;
      }
    } catch {
      // Invalid JSON matches nothing extra.
    }
    tagCache.set(json, tags);
  }
  return tags;
}
