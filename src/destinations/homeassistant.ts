import type { DestinationDriver, Notification } from "../types";
import { asRecord, plainBody, requireString, requireUrl, subject } from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** A Home Assistant notify action, through its REST API. */
export interface HomeAssistantConfig extends ServerAuth {
  serverUrl: string;
  /** A long-lived access token. */
  token: string;
  /** The action name without the "notify." prefix, like mobile_app_phone. */
  service: string;
}

export function buildHomeAssistantPayload(n: Notification, cfg: HomeAssistantConfig) {
  const { alert } = n;
  const payload = { title: subject(alert), message: plainBody(n) };
  // Only the companion apps understand this data; other notify platforms may reject it.
  if (!cfg.service.startsWith("mobile_app_")) return payload;

  const urgent = alert.status === "firing" && alert.severity === "critical";
  return {
    ...payload,
    data: {
      ...(alert.url ? { url: alert.url, clickAction: alert.url } : {}),
      ...(urgent
        ? { ttl: 0, priority: "high", push: { "interruption-level": "time-sensitive" } }
        : {}),
    },
  };
}

export const homeAssistantNotify: DestinationDriver<HomeAssistantConfig> = {
  type: "home-assistant",
  parseConfig(input) {
    const c = asRecord(input);
    const service = requireString(c.service, "service")
      .trim()
      .replace(/^notify[./]/, "");
    if (!/^[a-z0-9_]+$/.test(service)) {
      throw new Error("service must be a notify action, like notify.mobile_app_phone");
    }
    return {
      serverUrl: requireUrl(c.serverUrl, "serverUrl").replace(/\/+$/, ""),
      token: requireString(c.token, "token"),
      service,
      ...parseServerAuth(c, { basicAuth: false }),
    };
  },
  async send(n, cfg) {
    await post(
      `${cfg.serverUrl}/api/services/notify/${cfg.service}`,
      {
        body: JSON.stringify(buildHomeAssistantPayload(n, cfg)),
        headers: { ...serverAuthHeaders(cfg), authorization: `Bearer ${cfg.token}` },
      },
      "Home Assistant",
    );
  },
};
