import {
  type AdapterContext,
  AdapterError,
  type AlertStatus,
  type Severity,
  type UnifiedAlert,
} from "../types";

export type JsonObject = Record<string, unknown>;

export function asObject(value: unknown, what = "payload"): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AdapterError(`Expected ${what} to be a JSON object`);
  }
  return value as JsonObject;
}

export function optObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

export function str(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** Accepts Unix seconds, Unix milliseconds or a date string. */
export function toIso(value: unknown, fallback: Date): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  if (typeof value === "string" && value) {
    const n = Number(value);
    if (Number.isFinite(n) && /^\d+(\.\d+)?$/.test(value)) return toIso(n, fallback);
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallback.toISOString();
}

/** Lowercases and collapses a value so it is safe to embed in a fingerprint. */
export function slugPart(value: string | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function isSeverity(value: unknown): value is Severity {
  return value === "critical" || value === "warning" || value === "info";
}

export function isStatus(value: unknown): value is AlertStatus {
  return value === "firing" || value === "resolved" || value === "info";
}

interface AlertFields {
  fingerprint: string;
  status: AlertStatus;
  severity: Severity;
  title: string;
  message?: string;
  url?: string;
  tags?: Record<string, string | undefined>;
  timestamp?: string;
}

export function makeAlert(
  adapter: string,
  ctx: AdapterContext,
  raw: unknown,
  fields: AlertFields,
): UnifiedAlert {
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields.tags ?? {})) {
    if (v !== undefined && v !== "") tags[k] = v;
  }
  return {
    source: adapter,
    sourceInstance: ctx.source.slug,
    fingerprint: fields.fingerprint,
    status: fields.status,
    severity: fields.severity,
    title: truncate(fields.title || "Untitled alert", 256),
    message: truncate(fields.message ?? "", 4000),
    url: fields.url,
    tags,
    timestamp: fields.timestamp ?? ctx.now.toISOString(),
    raw,
  };
}
