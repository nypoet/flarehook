import type { DestinationDriver, Notification } from "../types";
import { asRecord, optionalString, plainBody, requireString, requireUrl, subject } from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** Bark (https://github.com/Finb/Bark), push notifications for iOS. */
export interface BarkConfig extends ServerAuth {
  serverUrl: string;
  deviceKey: string;
  group: string;
  /** Lets critical alerts sound in silent mode and Focus. */
  criticalBypass: boolean;
}

export function barkLevel({ alert }: Notification, cfg: BarkConfig): string {
  if (alert.status === "firing" && alert.severity === "critical") {
    return cfg.criticalBypass ? "critical" : "timeSensitive";
  }
  return alert.severity === "info" && alert.status === "info" ? "passive" : "active";
}

export function buildBarkPayload(n: Notification, cfg: BarkConfig) {
  return {
    device_key: cfg.deviceKey,
    title: subject(n.alert),
    body: plainBody(n),
    group: cfg.group,
    level: barkLevel(n, cfg),
    url: n.alert.url,
  };
}

export const bark: DestinationDriver<BarkConfig> = {
  type: "bark",
  parseConfig(input) {
    const c = asRecord(input);
    return {
      serverUrl: requireUrl(
        optionalString(c.serverUrl) ?? "https://api.day.app",
        "serverUrl",
      ).replace(/\/+$/, ""),
      deviceKey: requireString(c.deviceKey, "deviceKey"),
      group: optionalString(c.group) ?? "Flarehook",
      criticalBypass: c.criticalBypass === true,
      ...parseServerAuth(c),
    };
  },
  async send(n, cfg) {
    await post(
      `${cfg.serverUrl}/push`,
      { body: JSON.stringify(buildBarkPayload(n, cfg)), headers: serverAuthHeaders(cfg) },
      "Bark",
    );
  },
};
