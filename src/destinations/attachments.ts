import type { Notification } from "../types";
import {
  defuseMentions,
  escapeMarkdown,
  hexColor,
  sourceLine,
  subject,
  suppressedNote,
  truncate,
} from "./format";

/**
 * The Slack-style message attachment that Mattermost and Rocket.Chat accept.
 * Both render Markdown in it, so alert text is escaped.
 */
export function buildAttachment(n: Notification) {
  const { alert } = n;
  const clean = (text: string) => defuseMentions(escapeMarkdown(text));
  const note = suppressedNote(n);
  return {
    fallback: defuseMentions(subject(alert)),
    color: hexColor(alert),
    title: clean(subject(alert)),
    title_link: alert.url,
    text: [clean(alert.message), note, `Source: ${clean(sourceLine(alert))}`]
      .filter(Boolean)
      .join("\n\n"),
    fields: Object.entries(alert.tags)
      .slice(0, 20)
      .map(([title, value]) => ({
        title: clean(truncate(title, 256)),
        value: clean(truncate(value, 1024)),
        short: true,
      })),
  };
}
