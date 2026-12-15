import { getPath, renderTemplate, stringify } from "../lib/path";
import { type Adapter, AdapterError, type AlertStatus, type Severity } from "../types";
import { isSeverity, isStatus, makeAlert, str, toIso } from "./util";

/**
 * Configuration for the generic adapter, stored in `sources.config_json`.
 *
 * ```
 * {
 *   "title": "monitor.name",
 *   "message": "msg",
 *   "status": "state",
 *   "severity": "level",
 *   "url": "link",
 *   "timestamp": "time",
 *   "fingerprint": "my-app:{{monitor.id}}",
 *   "tags": { "host": "monitor.host" },
 *   "statusMap": { "down": "firing", "up": "resolved" },
 *   "severityMap": { "high": "critical", "low": "info" },
 *   "defaults": { "status": "info", "severity": "warning" }
 * }
 * ```
 *
 * All field values are paths into the payload except `fingerprint`, which is
 * a template with `{{path}}` placeholders.
 */
export interface GenericConfig {
  title?: string;
  message?: string;
  status?: string;
  severity?: string;
  url?: string;
  timestamp?: string;
  fingerprint?: string;
  tags?: Record<string, string>;
  statusMap?: Record<string, AlertStatus>;
  severityMap?: Record<string, Severity>;
  defaults?: { status?: AlertStatus; severity?: Severity; title?: string };
}

const PATH_FIELDS = ["title", "message", "status", "severity", "url", "timestamp"] as const;

export function parseGenericConfig(input: unknown): GenericConfig {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new AdapterError("Generic adapter config must be an object");
  }
  const cfg = input as Record<string, unknown>;
  const out: GenericConfig = {};
  for (const key of [...PATH_FIELDS, "fingerprint"] as const) {
    const v = cfg[key];
    if (v === undefined) continue;
    if (typeof v !== "string") throw new AdapterError(`"${key}" must be a string`);
    out[key] = v;
  }
  out.tags = stringRecord(cfg.tags, "tags");
  const statusMap = stringRecord(cfg.statusMap, "statusMap");
  for (const v of Object.values(statusMap)) {
    if (!isStatus(v)) throw new AdapterError(`statusMap values must be firing, resolved or info`);
  }
  out.statusMap = statusMap as Record<string, AlertStatus>;
  const severityMap = stringRecord(cfg.severityMap, "severityMap");
  for (const v of Object.values(severityMap)) {
    if (!isSeverity(v))
      throw new AdapterError(`severityMap values must be critical, warning or info`);
  }
  out.severityMap = severityMap as Record<string, Severity>;
  const defaults = cfg.defaults as Record<string, unknown> | undefined;
  if (defaults !== undefined) {
    if (typeof defaults !== "object" || defaults === null) {
      throw new AdapterError(`"defaults" must be an object`);
    }
    out.defaults = {
      status: isStatus(defaults.status) ? defaults.status : undefined,
      severity: isSeverity(defaults.severity) ? defaults.severity : undefined,
      title: typeof defaults.title === "string" ? defaults.title : undefined,
    };
  }
  return out;
}

function stringRecord(value: unknown, name: string): Record<string, string> {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AdapterError(`"${name}" must be an object`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "string") throw new AdapterError(`"${name}.${k}" must be a string`);
    out[k] = v;
  }
  return out;
}

const configCache = new Map<string, GenericConfig>();

function loadConfig(json: string): GenericConfig {
  let cfg = configCache.get(json);
  if (!cfg) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json || "{}");
    } catch {
      throw new AdapterError("Source config is not valid JSON");
    }
    cfg = parseGenericConfig(parsed);
    if (configCache.size > 100) configCache.clear();
    configCache.set(json, cfg);
  }
  return cfg;
}

export const generic: Adapter = {
  type: "generic",
  parse(payload, ctx) {
    if (payload === null || typeof payload !== "object") {
      throw new AdapterError("Expected payload to be JSON");
    }
    const cfg = loadConfig(ctx.source.config_json);
    const read = (path: string | undefined) => (path ? str(getPath(payload, path)) : undefined);

    const rawStatus = read(cfg.status);
    const status =
      (rawStatus && (cfg.statusMap?.[rawStatus] ?? cfg.statusMap?.[rawStatus.toLowerCase()])) ||
      (isStatus(rawStatus) ? rawStatus : undefined) ||
      cfg.defaults?.status ||
      "info";

    const rawSeverity = read(cfg.severity);
    const severity =
      (rawSeverity &&
        (cfg.severityMap?.[rawSeverity] ?? cfg.severityMap?.[rawSeverity.toLowerCase()])) ||
      (isSeverity(rawSeverity) ? rawSeverity : undefined) ||
      cfg.defaults?.severity ||
      "info";

    const title = read(cfg.title) ?? cfg.defaults?.title ?? `${ctx.source.name} alert`;
    const key = cfg.fingerprint ? renderTemplate(cfg.fingerprint, payload) : title;

    const tags: Record<string, string | undefined> = {};
    for (const [name, path] of Object.entries(cfg.tags ?? {})) {
      tags[name] = stringify(getPath(payload, path)) || undefined;
    }

    return makeAlert("generic", ctx, payload, {
      fingerprint: `generic:${ctx.source.slug}:${key}`,
      status,
      severity,
      title,
      message: read(cfg.message) ?? "",
      url: read(cfg.url),
      tags,
      timestamp: toIso(cfg.timestamp ? getPath(payload, cfg.timestamp) : undefined, ctx.now),
    });
  },
};
