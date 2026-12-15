import type { DestinationDriver, Notification } from "../types";
import {
  asRecord,
  hexColor,
  requireUrl,
  sourceLine,
  statusLabel,
  suppressedNote,
  truncate,
} from "./format";
import { post } from "./http";

export interface SlackConfig {
  webhookUrl: string;
}

/** Escapes the three characters Slack mrkdwn treats as control characters. */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function buildSlackPayload(n: Notification) {
  const { alert } = n;
  const title = alert.url
    ? `<${alert.url}|${escapeSlack(alert.title)}>`
    : `*${escapeSlack(alert.title)}*`;
  const blocks: unknown[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: truncate(
          `*${statusLabel(alert)}*: ${title}${alert.message ? `\n${escapeSlack(alert.message)}` : ""}`,
          3000,
        ),
      },
    },
  ];
  const tags = Object.entries(alert.tags).slice(0, 10);
  if (tags.length) {
    blocks.push({
      type: "section",
      fields: tags.map(([k, v]) => ({
        type: "mrkdwn",
        text: truncate(`*${escapeSlack(k)}*\n${escapeSlack(v)}`, 2000),
      })),
    });
  }
  const note = suppressedNote(n);
  blocks.push({
    type: "context",
    elements: [
      { type: "mrkdwn", text: escapeSlack(sourceLine(alert)) },
      ...(note ? [{ type: "mrkdwn", text: escapeSlack(note) }] : []),
    ],
  });
  return {
    text: `[${statusLabel(alert)}] ${alert.title}`,
    attachments: [{ color: hexColor(alert), blocks }],
  };
}

export const slack: DestinationDriver<SlackConfig> = {
  type: "slack",
  parseConfig(input) {
    const c = asRecord(input);
    return { webhookUrl: requireUrl(c.webhookUrl, "webhookUrl") };
  },
  async send(n, cfg) {
    await post(cfg.webhookUrl, { body: JSON.stringify(buildSlackPayload(n)) }, "Slack");
  },
};
