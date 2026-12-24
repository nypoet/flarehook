import type { DestinationDriver, Notification } from "../types";
import { asRecord, optionalString, requireUrl, statusLabel, subject } from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** Sends the alert as JSON to any URL. */
export interface WebhookConfig extends ServerAuth {
  url: string;
  /** Extra request headers, one "Name: value" per line. */
  headers?: string;
}

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
/** Set by the request itself. */
const RESERVED = new Set(["host", "content-length", "content-type", "connection"]);

export function parseHeaders(value: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of (value ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const colon = line.indexOf(":");
    const name = line.slice(0, colon).trim();
    if (colon < 1 || !HEADER_NAME.test(name)) {
      throw new Error("each line of headers must look like Name: value");
    }
    if (RESERVED.has(name.toLowerCase())) throw new Error(`the ${name} header cannot be set`);
    headers[name.toLowerCase()] = line.slice(colon + 1).trim();
  }
  return headers;
}

/** The body format is documented in the wiki; add fields, never rename them. */
export function buildWebhookPayload(n: Notification) {
  const { alert } = n;
  return {
    version: 1,
    status: alert.status,
    severity: alert.severity,
    label: statusLabel(alert),
    subject: subject(alert),
    title: alert.title,
    message: alert.message,
    url: alert.url ?? null,
    source: alert.source,
    sourceInstance: alert.sourceInstance,
    fingerprint: alert.fingerprint,
    tags: alert.tags,
    timestamp: alert.timestamp,
    suppressedCount: n.suppressedCount,
  };
}

export const webhook: DestinationDriver<WebhookConfig> = {
  type: "webhook",
  parseConfig(input) {
    const c = asRecord(input);
    const headers = optionalString(c.headers);
    parseHeaders(headers);
    return {
      url: requireUrl(c.url, "url"),
      headers,
      ...parseServerAuth(c, { basicAuth: false }),
    };
  },
  async send(n, cfg) {
    await post(
      cfg.url,
      {
        body: JSON.stringify(buildWebhookPayload(n)),
        headers: { ...serverAuthHeaders(cfg), ...parseHeaders(cfg.headers) },
      },
      "Webhook",
    );
  },
};
