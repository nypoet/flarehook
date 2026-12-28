import type { DestinationDriver, Notification } from "../types";
import {
  asRecord,
  requireUrl,
  sourceLine,
  statusLabel,
  subject,
  suppressedNote,
  truncate,
} from "./format";
import { post } from "./http";

/** A Microsoft Teams channel or chat, through a Workflows webhook. */
export interface TeamsConfig {
  webhookUrl: string;
}

const STYLE = { critical: "attention", warning: "warning", info: "accent" };

/** A line of literal text. TextBlock would read Markdown in it. */
function line(text: string, extra: Record<string, unknown> = {}) {
  return {
    type: "RichTextBlock",
    spacing: "None",
    inlines: [{ type: "TextRun", text, ...extra }],
  };
}

export function buildTeamsPayload(n: Notification) {
  const { alert } = n;
  const note = suppressedNote(n);
  const facts = [
    ["Status", statusLabel(alert)],
    ["Source", sourceLine(alert)],
    ...Object.entries(alert.tags).slice(0, 10),
  ].map(([title, value]) => ({
    title: truncate(title ?? "", 100),
    value: truncate(value ?? "", 300),
  }));
  // Teams rejects messages over 28 KB.
  const text = truncate(alert.message, 3000).split("\n");
  const lines = text.length > 40 ? [...text.slice(0, 39), text.slice(39).join(" ")] : text;

  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.2",
          msteams: { width: "Full" },
          body: [
            {
              type: "Container",
              style: alert.status === "resolved" ? "good" : STYLE[alert.severity],
              bleed: true,
              items: [line(subject(alert), { weight: "Bolder", size: "Medium" })],
            },
            ...lines.filter((l) => l.trim()).map((l) => line(l)),
            ...(note ? [line(note, { isSubtle: true })] : []),
            { type: "FactSet", facts },
          ],
          ...(alert.url
            ? { actions: [{ type: "Action.OpenUrl", title: "Open", url: alert.url }] }
            : {}),
        },
      },
    ],
  };
}

export const teams: DestinationDriver<TeamsConfig> = {
  type: "teams",
  parseConfig(input) {
    const c = asRecord(input);
    const webhookUrl = requireUrl(c.webhookUrl, "webhookUrl");
    if (/(^|\.)webhook\.office\.com$/.test(new URL(webhookUrl).hostname)) {
      throw new Error(
        "Microsoft has retired this kind of webhook. Create one with the Workflows app in Teams.",
      );
    }
    return { webhookUrl };
  },
  async send(n, cfg) {
    await post(cfg.webhookUrl, { body: JSON.stringify(buildTeamsPayload(n)) }, "Microsoft Teams");
  },
};
