import type { DestinationDriver, Notification } from "../types";
import {
  asRecord,
  colorFor,
  optionalString,
  requireUrl,
  sourceLine,
  statusLabel,
  suppressedNote,
  truncate,
} from "./format";
import { post } from "./http";

export interface DiscordConfig {
  webhookUrl: string;
  username?: string;
}

export function buildDiscordPayload(n: Notification, cfg: DiscordConfig) {
  const { alert } = n;
  const description = [alert.message, suppressedNote(n)].filter(Boolean).join("\n\n");
  const fields = [
    { name: "Status", value: statusLabel(alert), inline: true },
    { name: "Source", value: sourceLine(alert), inline: true },
    ...Object.entries(alert.tags)
      .slice(0, 20)
      .map(([name, value]) => ({
        name: truncate(name, 256),
        value: truncate(value, 1024),
        inline: true,
      })),
  ];
  return {
    username: cfg.username ?? "Flarehook",
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: truncate(alert.title, 256),
        description: truncate(description, 4096) || undefined,
        url: alert.url,
        color: colorFor(alert),
        fields,
        timestamp: alert.timestamp,
      },
    ],
  };
}

export const discord: DestinationDriver<DiscordConfig> = {
  type: "discord",
  parseConfig(input) {
    const c = asRecord(input);
    const webhookUrl = requireUrl(c.webhookUrl, "webhookUrl");
    return { webhookUrl, username: optionalString(c.username) };
  },
  async send(n, cfg) {
    await post(cfg.webhookUrl, { body: JSON.stringify(buildDiscordPayload(n, cfg)) }, "Discord");
  },
};
