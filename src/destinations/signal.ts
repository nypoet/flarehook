import type { DestinationDriver, Notification } from "../types";
import { asRecord, optionalString, plainBody, requireString, requireUrl, subject } from "./format";
import { post } from "./http";

/**
 * Signal through a self-hosted signal-cli-rest-api server
 * (https://github.com/bbernhard/signal-cli-rest-api). Cloudflare must be able
 * to reach the server, for example through a Cloudflare Tunnel.
 */
export interface SignalConfig {
  serverUrl: string;
  number: string;
  recipients: string[];
  username?: string;
  password?: string;
  accessClientId?: string;
  accessClientSecret?: string;
}

const PHONE = /^\+[1-9]\d{6,14}$/;
const GROUP = /^group\.[A-Za-z0-9+/=_-]+$/;

/** Accepts phone numbers in international format and group IDs from /v1/groups. */
export function parseRecipients(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(String) : String(value ?? "").split(/[\s,;]+/);
  const recipients = [...new Set(raw.map((r) => r.trim()).filter(Boolean))];
  if (recipients.length === 0) throw new Error("recipients is required");
  for (const r of recipients) {
    if (!PHONE.test(r) && !GROUP.test(r)) {
      throw new Error(
        `"${r}" is not a phone number in international format (+15551234567) or a group ID (group.…)`,
      );
    }
  }
  return recipients;
}

export function buildSignalPayload(n: Notification, cfg: SignalConfig) {
  return {
    message: `${subject(n.alert)}\n\n${plainBody(n)}`,
    number: cfg.number,
    recipients: cfg.recipients,
  };
}

export const signal: DestinationDriver<SignalConfig> = {
  type: "signal",
  parseConfig(input) {
    const c = asRecord(input);
    const number = requireString(c.number, "number").replace(/[\s()-]/g, "");
    if (!PHONE.test(number)) {
      throw new Error(
        "number must be the registered Signal number in international format, like +15551234567",
      );
    }
    const accessClientId = optionalString(c.accessClientId);
    const accessClientSecret = optionalString(c.accessClientSecret);
    if (Boolean(accessClientId) !== Boolean(accessClientSecret)) {
      throw new Error("accessClientId and accessClientSecret must be set together");
    }
    return {
      serverUrl: requireUrl(c.serverUrl, "serverUrl").replace(/\/+$/, ""),
      number,
      recipients: parseRecipients(c.recipients),
      username: optionalString(c.username),
      password: optionalString(c.password),
      accessClientId,
      accessClientSecret,
    };
  },
  async send(n, cfg) {
    const headers: Record<string, string> = {};
    if (cfg.username || cfg.password) {
      headers.authorization = `Basic ${btoa(`${cfg.username ?? ""}:${cfg.password ?? ""}`)}`;
    }
    if (cfg.accessClientId && cfg.accessClientSecret) {
      headers["cf-access-client-id"] = cfg.accessClientId;
      headers["cf-access-client-secret"] = cfg.accessClientSecret;
    }
    await post(
      `${cfg.serverUrl}/v2/send`,
      { body: JSON.stringify(buildSignalPayload(n, cfg)), headers },
      "Signal",
    );
  },
};
