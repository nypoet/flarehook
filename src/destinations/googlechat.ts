import type { DestinationDriver, Notification } from "../types";
import {
  asRecord,
  defuseMentions,
  escapeHtml,
  hexColor,
  requireUrl,
  sourceLine,
  statusLabel,
  subject,
  suppressedNote,
  truncate,
} from "./format";
import { post } from "./http";

/** A Google Chat space, through an incoming webhook (Google Workspace only). */
export interface GoogleChatConfig {
  webhookUrl: string;
}

const html = (text: string) => escapeHtml(text).replace(/\n/g, "<br>");

export function buildGoogleChatPayload(n: Notification) {
  const { alert } = n;
  const note = suppressedNote(n);
  const paragraph = (text: string) => ({ textParagraph: { text } });
  const tags = Object.entries(alert.tags).slice(0, 20);
  return {
    // Shown where cards are not, such as in phone notifications.
    fallbackText: defuseMentions(subject(alert)),
    cardsV2: [
      {
        cardId: "alert",
        card: {
          header: { title: alert.title, subtitle: sourceLine(alert) },
          sections: [
            {
              widgets: [
                paragraph(`<b><font color="${hexColor(alert)}">${statusLabel(alert)}</font></b>`),
                ...(alert.message ? [paragraph(html(alert.message))] : []),
                ...(note ? [paragraph(`<i>${html(note)}</i>`)] : []),
                ...tags.map(([topLabel, value]) => ({
                  decoratedText: {
                    topLabel: truncate(topLabel, 100),
                    text: html(truncate(value, 1024)),
                    wrapText: true,
                  },
                })),
                ...(alert.url
                  ? [
                      {
                        buttonList: {
                          buttons: [{ text: "Open", onClick: { openLink: { url: alert.url } } }],
                        },
                      },
                    ]
                  : []),
              ],
            },
          ],
        },
      },
    ],
  };
}

export const googleChat: DestinationDriver<GoogleChatConfig> = {
  type: "google-chat",
  parseConfig(input) {
    const c = asRecord(input);
    return { webhookUrl: requireUrl(c.webhookUrl, "webhookUrl") };
  },
  async send(n, cfg) {
    await post(cfg.webhookUrl, { body: JSON.stringify(buildGoogleChatPayload(n)) }, "Google Chat");
  },
};
