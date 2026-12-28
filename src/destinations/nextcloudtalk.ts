import type { DestinationDriver, Notification } from "../types";
import {
  asRecord,
  defuseMentions,
  escapeMarkdown,
  plainBody,
  requireString,
  requireUrl,
  subject,
  truncate,
} from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/**
 * A Nextcloud Talk conversation, posted to by a bot
 * (https://nextcloud-talk.readthedocs.io/en/latest/bots/). A bot's secret only
 * allows posting where the bot is enabled, unlike a user's app password.
 */
export interface NextcloudTalkConfig extends ServerAuth {
  serverUrl: string;
  /** The last part of the conversation's link: /call/<token>. */
  conversation: string;
  secret: string;
}

const EMOJI = { critical: "🔴", warning: "🟠", info: "🔵" };

export function buildNextcloudTalkMessage(n: Notification): string {
  const { alert } = n;
  const icon = alert.status === "resolved" ? "🟢" : EMOJI[alert.severity];
  const clean = (text: string) => defuseMentions(escapeMarkdown(text));
  // Two trailing spaces keep single line breaks in Markdown.
  const body = clean(plainBody({ ...n, alert: { ...alert, url: undefined } })).replace(
    /([^\n])\n(?!\n)/g,
    "$1  \n",
  );
  const text = `${icon} **${clean(subject(alert))}**\n\n${truncate(body, 30_000)}`;
  return alert.url ? `${text}\n\n${alert.url}` : text;
}

/** Talk checks an HMAC over the random header followed by the message text. */
export async function signTalkMessage(secret: string, random: string, message: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(random + message)));
}

function toHex(data: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(data)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const nextcloudTalk: DestinationDriver<NextcloudTalkConfig> = {
  type: "nextcloud-talk",
  parseConfig(input) {
    const c = asRecord(input);
    // People paste the whole conversation link.
    const conversation = requireString(c.conversation, "conversation").replace(
      /^https?:\/\/.*\/call\/|[/?#].*$/g,
      "",
    );
    if (!/^[a-z0-9]{4,30}$/.test(conversation)) {
      throw new Error("conversation must be the token at the end of the conversation link");
    }
    return {
      serverUrl: requireUrl(c.serverUrl, "serverUrl").replace(/\/+$/, ""),
      conversation,
      secret: requireString(c.secret, "secret"),
      ...parseServerAuth(c),
    };
  },
  async send(n, cfg) {
    const message = buildNextcloudTalkMessage(n);
    const random = toHex(crypto.getRandomValues(new Uint8Array(32)));
    await post(
      `${cfg.serverUrl}/ocs/v2.php/apps/spreed/api/v1/bot/${cfg.conversation}/message`,
      {
        body: JSON.stringify({ message }),
        headers: {
          ...serverAuthHeaders(cfg),
          accept: "application/json",
          "ocs-apirequest": "true",
          "x-nextcloud-talk-bot-random": random,
          "x-nextcloud-talk-bot-signature": await signTalkMessage(cfg.secret, random, message),
        },
      },
      "Nextcloud Talk",
    );
  },
};
