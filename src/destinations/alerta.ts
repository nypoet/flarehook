import type { DestinationDriver, Notification } from "../types";
import {
  asRecord,
  optionalString,
  requireString,
  requireUrl,
  statusLabel,
  suppressedNote,
} from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** Alerta (https://alerta.io), a self-hosted alert console. */
export interface AlertaConfig extends ServerAuth {
  /** Base URL of the API, often ending in /api. */
  serverUrl: string;
  apiKey: string;
  /** Alerta accepts only Production and Development unless configured otherwise. */
  environment: string;
}

const SEVERITY = { critical: "critical", warning: "warning", info: "informational" };

export function buildAlertaPayload(n: Notification, cfg: AlertaConfig) {
  const { alert } = n;
  return {
    // Alerta matches a recovery to its alert by environment, resource and event.
    resource: alert.sourceInstance,
    event: alert.fingerprint,
    environment: cfg.environment,
    severity: alert.status === "resolved" ? "normal" : SEVERITY[alert.severity],
    service: [alert.source],
    value: statusLabel(alert),
    text: [alert.title, alert.message, suppressedNote(n)].filter(Boolean).join("\n\n"),
    tags: Object.entries(alert.tags).map(([k, v]) => `${k}=${v}`),
    attributes: alert.url ? { url: alert.url } : {},
    origin: "flarehook",
  };
}

export const alerta: DestinationDriver<AlertaConfig> = {
  type: "alerta",
  parseConfig(input) {
    const c = asRecord(input);
    return {
      serverUrl: requireUrl(c.serverUrl, "serverUrl").replace(/\/+$/, ""),
      apiKey: requireString(c.apiKey, "apiKey"),
      environment: optionalString(c.environment) ?? "Production",
      ...parseServerAuth(c, { basicAuth: false }),
    };
  },
  async send(n, cfg) {
    await post(
      `${cfg.serverUrl}/alert`,
      {
        body: JSON.stringify(buildAlertaPayload(n, cfg)),
        headers: { ...serverAuthHeaders(cfg), authorization: `Key ${cfg.apiKey}` },
      },
      "Alerta",
    );
  },
};
