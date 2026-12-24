import type { DestinationDriver, Notification } from "../types";
import { asRecord, optionalString, plainBody, requireString, requireUrl, subject } from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

export interface NtfyConfig extends ServerAuth {
  serverUrl: string;
  topic: string;
  token?: string;
}

export function ntfyPriority(n: Notification): number {
  const { alert } = n;
  if (alert.status === "resolved") return 3;
  if (alert.severity === "critical") return 5;
  if (alert.severity === "warning") return 4;
  return 3;
}

function ntfyTags(n: Notification): string[] {
  const { alert } = n;
  if (alert.status === "resolved") return ["white_check_mark"];
  if (alert.severity === "critical") return ["rotating_light"];
  if (alert.severity === "warning") return ["warning"];
  return ["information_source"];
}

/** Uses ntfy's JSON publishing API, which avoids header encoding limits. */
export function buildNtfyPayload(n: Notification, cfg: NtfyConfig) {
  return {
    topic: cfg.topic,
    title: subject(n.alert),
    message: plainBody(n),
    priority: ntfyPriority(n),
    tags: ntfyTags(n),
    click: n.alert.url,
  };
}

export const ntfy: DestinationDriver<NtfyConfig> = {
  type: "ntfy",
  parseConfig(input) {
    const c = asRecord(input);
    const topic = requireString(c.topic, "topic");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(topic))
      throw new Error("topic may only contain letters, digits, _ and -");
    return {
      serverUrl: requireUrl(c.serverUrl ?? "https://ntfy.sh", "serverUrl").replace(/\/+$/, ""),
      topic,
      token: optionalString(c.token),
      ...parseServerAuth(c, { basicAuth: false }),
    };
  },
  async send(n, cfg) {
    await post(
      `${cfg.serverUrl}/`,
      {
        body: JSON.stringify(buildNtfyPayload(n, cfg)),
        headers: {
          ...serverAuthHeaders(cfg),
          ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
        },
      },
      "ntfy",
    );
  },
};
