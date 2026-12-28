import type { DestinationDriver, Notification } from "../types";
import { buildAttachment } from "./attachments";
import { asRecord, requireUrl } from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** A Mattermost incoming webhook (https://developers.mattermost.com/integrate/webhooks/incoming/). */
export interface MattermostConfig extends ServerAuth {
  webhookUrl: string;
}

export function buildMattermostPayload(n: Notification) {
  return { attachments: [buildAttachment(n)] };
}

export const mattermost: DestinationDriver<MattermostConfig> = {
  type: "mattermost",
  parseConfig(input) {
    const c = asRecord(input);
    return { webhookUrl: requireUrl(c.webhookUrl, "webhookUrl"), ...parseServerAuth(c) };
  },
  async send(n, cfg) {
    await post(
      cfg.webhookUrl,
      { body: JSON.stringify(buildMattermostPayload(n)), headers: serverAuthHeaders(cfg) },
      "Mattermost",
    );
  },
};
