import type { DestinationDriver, Notification } from "../types";
import { asRecord, optionalString, requireString, subject } from "./format";
import { post } from "./http";

/** SMS through Twilio (https://www.twilio.com/docs/messaging/api/message-resource). */
export interface TwilioConfig {
  accountSid: string;
  /** Set when `secret` belongs to an API key instead of the account. */
  apiKeySid?: string;
  /** The account's auth token, or the API key's secret. */
  secret: string;
  /** A phone number, an alphanumeric sender ID or a messaging service SID. */
  from: string;
  to: string;
}

const PHONE = /^\+[1-9]\d{6,14}$/;
/** Three SMS segments, since each one is billed. */
const MAX_LENGTH = 459;

/** Leaves out tags and the source to keep the message short. */
export function buildSmsText({ alert }: Notification): string {
  const link = alert.url ? `\n${alert.url}` : "";
  const text = [subject(alert), alert.message].filter(Boolean).join("\n");
  const room = Math.max(MAX_LENGTH - link.length, 0);
  // "..." and not "…", which would switch the whole message to a costlier encoding.
  if (text.length <= room) return text + link;
  return room > 100
    ? `${text.slice(0, room - 3)}...${link}`
    : `${text.slice(0, MAX_LENGTH - 3)}...`;
}

export const twilio: DestinationDriver<TwilioConfig> = {
  type: "twilio",
  parseConfig(input) {
    const c = asRecord(input);
    const accountSid = requireString(c.accountSid, "accountSid");
    if (!/^AC[0-9a-f]{32}$/i.test(accountSid)) throw new Error("accountSid must start with AC");
    const apiKeySid = optionalString(c.apiKeySid);
    if (apiKeySid && !/^SK[0-9a-f]{32}$/i.test(apiKeySid)) {
      throw new Error("apiKeySid must start with SK");
    }
    const phone = (value: string) => value.replace(/[\s().-]/g, "");
    const to = phone(requireString(c.to, "to"));
    if (!PHONE.test(to)) {
      throw new Error("to must be a phone number in international format, like +15551234567");
    }
    const from = requireString(c.from, "from");
    return {
      accountSid,
      apiKeySid,
      secret: requireString(c.secret, "secret"),
      from: from.startsWith("+") ? phone(from) : from,
      to,
    };
  },
  async send(n, cfg) {
    const form = new URLSearchParams({ To: cfg.to, Body: buildSmsText(n) });
    form.set(/^MG[0-9a-f]{32}$/i.test(cfg.from) ? "MessagingServiceSid" : "From", cfg.from);
    await post(
      `https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Messages.json`,
      {
        body: form.toString(),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${btoa(`${cfg.apiKeySid ?? cfg.accountSid}:${cfg.secret}`)}`,
        },
      },
      "Twilio",
    );
  },
};
