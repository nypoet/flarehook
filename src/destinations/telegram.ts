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

/** Telegram's limit for the text of one message, after entity parsing. */
export const TELEGRAM_MAX_LENGTH = 4096;

/**
 * Escapes `text` for MarkdownV2 but stops before the escaped result would
 * exceed `max` characters, so an escape sequence is never cut in half.
 */
export function escapeWithin(text: string, max: number): string {
  if (max <= 0) return "";
  const pieces: string[] = [];
  let length = 0;
  for (const ch of text) {
    const escaped = escapeMarkdownV2(ch);
    if (length + escaped.length > max) {
      // Make room for the ellipsis by dropping whole escaped characters.
      while (pieces.length > 0 && length + 1 > max) length -= pieces.pop()?.length ?? 0;
      return length + 1 <= max ? `${pieces.join("")}…` : pieces.join("");
    }
    pieces.push(escaped);
    length += escaped.length;
  }
  return pieces.join("");
}

function codeEscape(value: string): string {
  return value.replace(/[`\\]/g, "\\$&");
}

export function buildTelegramText(n: Notification): string {
  const { alert } = n;
  const label = statusLabel(alert);
  const head = `${ICONS[label as keyof typeof ICONS] ?? ""} *${escapeMarkdownV2(label)}*: *${escapeWithin(alert.title, 512)}*`;

  const tail: string[] = [];
  const note = suppressedNote(n);
  if (note) tail.push("", `_${escapeMarkdownV2(note)}_`);
  const tags = Object.entries(alert.tags);
  if (tags.length) {
    tail.push("");
    for (const [k, v] of tags.slice(0, 15)) {
      tail.push(`${escapeWithin(k, 64)}: \`${codeEscape(truncate(v, 200))}\``);
    }
  }
  tail.push("", `_${escapeWithin(sourceLine(alert), 256)}_`);
  if (alert.url && alert.url.length <= 2048) {
    tail.push(`[Open](${alert.url.replace(/[)\\]/g, "\\$&")})`);
  }

  // The message body gets whatever room the other parts leave.
  const fixed = [head, ...tail].join("\n").length + 2;
  const lines = [head];
  if (alert.message) {
    lines.push("", escapeWithin(alert.message, Math.max(0, TELEGRAM_MAX_LENGTH - fixed)));
  }
  lines.push(...tail);
  const text = lines.join("\n");
  // The parts above are individually capped, so this only applies when
  // many long tags remain; drop the tags rather than send invalid markup.
  return text.length <= TELEGRAM_MAX_LENGTH ? text : withoutTags(head, alert, note);
}

function withoutTags(head: string, alert: Notification["alert"], note: string | undefined): string {
  const lines = [head];
  if (note) lines.push("", `_${escapeMarkdownV2(note)}_`);
  lines.push("", `_${escapeWithin(sourceLine(alert), 256)}_`);
  const fixed = lines.join("\n").length + 2;
  if (alert.message) {
    lines.splice(1, 0, "", escapeWithin(alert.message, TELEGRAM_MAX_LENGTH - fixed));
  }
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
