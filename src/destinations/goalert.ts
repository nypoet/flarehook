import type { DestinationDriver, Notification } from "../types";
import { asRecord, plainBody, requireUrl, truncate } from "./format";
import { post } from "./http";
import { incidentKey } from "./incident";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** GoAlert (https://goalert.me), through a Generic API integration key. */
export interface GoAlertConfig extends ServerAuth {
  /** The integration key's URL, including its token. */
  webhookUrl: string;
}

export async function buildGoAlertPayload(n: Notification) {
  const { alert } = n;
  return {
    summary: truncate(alert.title, 1000),
    details: truncate(plainBody(n), 6000),
    dedup: await incidentKey(alert.fingerprint),
    ...(alert.status === "resolved" ? { action: "close" } : {}),
  };
}

export const goAlert: DestinationDriver<GoAlertConfig> = {
  type: "goalert",
  parseConfig(input) {
    const c = asRecord(input);
    return { webhookUrl: requireUrl(c.webhookUrl, "webhookUrl"), ...parseServerAuth(c) };
  },
  async send(n, cfg) {
    await post(
      cfg.webhookUrl,
      { body: JSON.stringify(await buildGoAlertPayload(n)), headers: serverAuthHeaders(cfg) },
      "GoAlert",
    );
  },
};
