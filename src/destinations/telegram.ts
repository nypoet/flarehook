import type { DestinationDriver, Notification } from "../types";
import {
  asRecord,
  optionalString,
  requireString,
  sourceLine,
  statusLabel,
  suppressedNote,
  truncate,
} from "./format";
import { post } from "./http";

export interface TelegramConfig {
  botToken: string;
  chatId: string;
  threadId?: string;
}

/** Escapes text for Telegram MarkdownV2. */
export function escapeMarkdownV2(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

const ICONS = { Critical: "🔴", Warning: "🟠", Info: "🔵", Resolved: "🟢" } as const;

export function buildTelegramText(n: Notification): string {
  const { alert } = n;
  const label = statusLabel(alert);
  const lines = [
    `${ICONS[label as keyof typeof ICONS] ?? ""} *${escapeMarkdownV2(label)}*: *${escapeMarkdownV2(alert.title)}*`,
  ];
  if (alert.message) lines.push("", escapeMarkdownV2(truncate(alert.message, 1500)));
  const note = suppressedNote(n);
  if (note) lines.push("", `_${escapeMarkdownV2(note)}_`);
  const tags = Object.entries(alert.tags);
  if (tags.length) {
    lines.push("");
    for (const [k, v] of tags.slice(0, 15)) {
      lines.push(`${escapeMarkdownV2(k)}: \`${v.replace(/[`\\]/g, "\\$&")}\``);
    }
  }
  lines.push("", `_${escapeMarkdownV2(sourceLine(alert))}_`);
  if (alert.url) lines.push(`[Open](${alert.url.replace(/[)\\]/g, "\\$&")})`);
  // Escaping can double the length; the message body is capped so the total
  // stays under Telegram's 4096 character limit.
  return lines.join("\n");
}

export const telegram: DestinationDriver<TelegramConfig> = {
  type: "telegram",
  parseConfig(input) {
    const c = asRecord(input);
    const botToken = requireString(c.botToken, "botToken");
    if (!/^\d+:[A-Za-z0-9_-]+$/.test(botToken)) throw new Error("botToken format is not valid");
    return {
      botToken,
      chatId: requireString(c.chatId, "chatId"),
      threadId: optionalString(c.threadId),
    };
  },
  async send(n, cfg) {
    const body: Record<string, unknown> = {
      chat_id: cfg.chatId,
      text: buildTelegramText(n),
      parse_mode: "MarkdownV2",
      link_preview_options: { is_disabled: true },
    };
    if (cfg.threadId) body.message_thread_id = Number(cfg.threadId);
    await post(
      `https://api.telegram.org/bot${cfg.botToken}/sendMessage`,
      { body: JSON.stringify(body) },
      "Telegram",
    );
  },
};
