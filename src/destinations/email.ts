import { DeliveryError, type DestinationDriver, type Notification } from "../types";
import { asRecord, hexColor, optionalString, plainBody, requireString, subject } from "./format";

export interface EmailConfig {
  to: string;
  /** Overrides the EMAIL_FROM variable. Must be on a domain with Email Routing. */
  from?: string;
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildEmailHtml(n: Notification): string {
  const body = escapeHtml(plainBody(n)).replace(/\n/g, "<br>");
  const title = escapeHtml(subject(n.alert));
  return `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5">
<div style="border-left:4px solid ${hexColor(n.alert)};padding:8px 16px">
<h2 style="margin:0 0 12px;font-size:18px">${title}</h2>
<p style="margin:0">${body}</p>
</div></body></html>`;
}

export const email: DestinationDriver<EmailConfig> = {
  type: "email",
  parseConfig(input) {
    const c = asRecord(input);
    const to = requireString(c.to, "to");
    if (!EMAIL_RE.test(to)) throw new Error("to must be an email address");
    const from = optionalString(c.from);
    if (from && !EMAIL_RE.test(from)) throw new Error("from must be an email address");
    return { to, from };
  },
  async send(n, cfg, env) {
    if (!env.EMAIL) throw new DeliveryError("Email binding is not configured", false);
    const from = cfg.from || env.EMAIL_FROM;
    if (!from)
      throw new DeliveryError("No sender address: set EMAIL_FROM or the destination's from", false);
    try {
      await env.EMAIL.send({
        from: { name: "Flarehook", email: from },
        to: cfg.to,
        subject: subject(n.alert),
        text: plainBody(n),
        html: buildEmailHtml(n),
      });
    } catch (err) {
      throw new DeliveryError(
        `Email: ${err instanceof Error ? err.message : "send failed"}`,
        false,
      );
    }
  },
};
