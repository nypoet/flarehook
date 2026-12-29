import type { Notification, Severity, UnifiedAlert } from "../types";

export const SEVERITY_COLORS: Record<Severity | "resolved", number> = {
  critical: 0xe5484d,
  warning: 0xf5a524,
  info: 0x3b82f6,
  resolved: 0x30a46c,
};

export function colorFor(alert: UnifiedAlert): number {
  return alert.status === "resolved" ? SEVERITY_COLORS.resolved : SEVERITY_COLORS[alert.severity];
}

export function hexColor(alert: UnifiedAlert): string {
  return `#${colorFor(alert).toString(16).padStart(6, "0")}`;
}

const SEVERITY_LABELS = { critical: "Critical", warning: "Warning", info: "Info" };

/** The same label as the alert log: the severity, or that the alert is over. */
export function statusLabel(alert: UnifiedAlert): string {
  return alert.status === "resolved" ? "Resolved" : SEVERITY_LABELS[alert.severity];
}

export function subject(alert: UnifiedAlert): string {
  return `[${statusLabel(alert)}] ${alert.title}`;
}

export function suppressedNote(n: Notification): string | undefined {
  if (n.suppressedCount <= 0) return undefined;
  const s = n.suppressedCount === 1 ? "" : "s";
  return `${n.suppressedCount} repeat notification${s} suppressed since the last message.`;
}

export function sourceLine(alert: UnifiedAlert): string {
  return `${alert.sourceInstance} (${alert.source})`;
}

/** Plain-text body shared by text-only channels. */
export function plainBody(n: Notification): string {
  const lines: string[] = [];
  if (n.alert.message) lines.push(n.alert.message);
  const note = suppressedNote(n);
  if (note) lines.push("", note);
  const tags = Object.entries(n.alert.tags);
  if (tags.length) lines.push("", ...tags.map(([k, v]) => `${k}: ${v}`));
  lines.push("", `Source: ${sourceLine(n.alert)}`);
  if (n.alert.url) lines.push(n.alert.url);
  return lines.join("\n").trim();
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Throws unless the value is an http(s) URL. Returns it normalized. */
export function requireUrl(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${name} is required`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${name} must use http or https`);
  }
  return url.toString();
}

export function requireString(value: unknown, name: string): string {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

export function optionalString(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function asRecord(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Destination config must be an object");
  }
  return input as Record<string, unknown>;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Escapes Markdown so alert text is shown as it was sent. URLs are left alone,
 * because chat apps link them as they are, escapes included.
 */
export function escapeMarkdown(value: string): string {
  return value
    .split(/(https?:\/\/[^\s<>[\]()]+)/)
    .map((part, i) =>
      i % 2 ? part : part.replace(/[`*_~[\]|]/g, "\\$&").replace(/^([ \t]*)([#>])/gm, "$1\\$2"),
    )
    .join("");
}

/** Keeps words like @all in an alert from notifying a whole channel. */
export function defuseMentions(value: string): string {
  return value.replace(/@(?=(?:all|here|channel|everyone)\b)/gi, "@\u200b");
}
