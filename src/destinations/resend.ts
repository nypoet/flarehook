import { sha256Hex } from "../lib/crypto";
import type { DestinationDriver, Notification } from "../types";
import { buildEmailHtml, EMAIL_RE } from "./email";
import { asRecord, plainBody, requireString, subject } from "./format";
import { post } from "./http";

/** Email through Resend (https://resend.com), for domains without Cloudflare Email Routing. */
export interface ResendConfig {
  apiKey: string;
  from: string;
  to: string[];
}

export const resend: DestinationDriver<ResendConfig> = {
  type: "resend",
  parseConfig(input) {
    const c = asRecord(input);
    const from = requireString(c.from, "from");
    if (!EMAIL_RE.test(from)) throw new Error("from must be an email address");
    const raw = Array.isArray(c.to) ? c.to.map(String) : requireString(c.to, "to").split(/[\s,;]+/);
    const to = [...new Set(raw.map((t) => t.trim()).filter(Boolean))];
    if (to.length === 0) throw new Error("to is required");
    if (to.length > 50) throw new Error("to can have at most 50 addresses");
    for (const address of to) {
      if (!EMAIL_RE.test(address)) throw new Error(`"${address}" is not an email address`);
    }
    return { apiKey: requireString(c.apiKey, "apiKey"), from, to };
  },
  async send(n: Notification, cfg) {
    const { alert } = n;
    const body = JSON.stringify({
      from: `Flarehook <${cfg.from}>`,
      to: cfg.to,
      subject: subject(alert),
      text: plainBody(n),
      html: buildEmailHtml(n),
    });
    await post(
      "https://api.resend.com/emails",
      {
        body,
        headers: {
          authorization: `Bearer ${cfg.apiKey}`,
          // A retry after a timeout must not send the same email twice.
          "idempotency-key": await sha256Hex(`${alert.fingerprint}\n${alert.timestamp}\n${body}`),
        },
      },
      "Resend",
    );
  },
};
