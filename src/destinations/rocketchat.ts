import type { DestinationDriver, Notification } from "../types";
import { buildAttachment } from "./attachments";
import { asRecord, defuseMentions, escapeMarkdown, requireUrl, statusLabel } from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** A Rocket.Chat incoming webhook (https://docs.rocket.chat/docs/integrations). */
export interface RocketChatConfig extends ServerAuth {
  webhookUrl: string;
}

export function buildRocketChatPayload(n: Notification) {
  const { alert } = n;
  const { color, text, fields } = buildAttachment(n);
  return {
    // Phone notifications show the message text, not the attachment.
    text: defuseMentions(escapeMarkdown(`${statusLabel(alert)}: ${alert.title}`)),
    attachments: [{ color, text: alert.url ? `${text}\n\n${alert.url}` : text, fields }],
  };
}

export const rocketChat: DestinationDriver<RocketChatConfig> = {
  type: "rocket-chat",
  parseConfig(input) {
    const c = asRecord(input);
    return { webhookUrl: requireUrl(c.webhookUrl, "webhookUrl"), ...parseServerAuth(c) };
  },
  async send(n, cfg) {
    await post(
      cfg.webhookUrl,
      { body: JSON.stringify(buildRocketChatPayload(n)), headers: serverAuthHeaders(cfg) },
      "Rocket.Chat",
    );
  },
};
