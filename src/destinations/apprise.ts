import type { DestinationDriver, Notification } from "../types";
import { asRecord, optionalString, plainBody, requireUrl, subject } from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/**
 * A self-hosted Apprise API server (https://github.com/caronc/apprise-api).
 * Uses either a configuration stored there, or Apprise URLs kept in Flarehook.
 */
export interface AppriseConfig extends ServerAuth {
  serverUrl: string;
  /** Key of a configuration stored on the server. */
  key?: string;
  /** Limits a stored configuration to these tags. All its services when empty. */
  tag?: string;
  /** Apprise URLs, one per line. Used when there is no key. */
  urls?: string;
}

export function appriseType({ alert }: Notification): string {
  if (alert.status === "resolved") return "success";
  if (alert.severity === "critical") return "failure";
  return alert.severity === "warning" ? "warning" : "info";
}

export function buildApprisePayload(n: Notification, cfg: AppriseConfig) {
  return {
    title: subject(n.alert),
    body: plainBody(n),
    type: appriseType(n),
    format: "text",
    // Without a tag, Apprise leaves out every service that has one.
    ...(cfg.key ? { tag: cfg.tag ?? "all" } : { urls: cfg.urls?.split("\n").join(", ") }),
  };
}

export const apprise: DestinationDriver<AppriseConfig> = {
  type: "apprise",
  parseConfig(input) {
    const c = asRecord(input);
    const key = optionalString(c.key);
    const urls = optionalString(c.urls)
      ?.split(/\s*\n\s*/)
      .filter(Boolean)
      .join("\n");
    const tag = optionalString(c.tag);
    if (Boolean(key) === Boolean(urls)) {
      throw new Error("set either a configuration key or Apprise URLs, not both");
    }
    if (key && !/^[\w-]{1,128}$/.test(key)) {
      throw new Error("key may only contain letters, digits, - and _");
    }
    if (tag && !key) throw new Error("tag only works with a configuration key");
    return {
      serverUrl: requireUrl(c.serverUrl, "serverUrl").replace(/\/+$/, ""),
      key,
      tag,
      urls,
      ...parseServerAuth(c),
    };
  },
  async send(n, cfg) {
    await post(
      `${cfg.serverUrl}/notify${cfg.key ? `/${cfg.key}` : ""}`,
      {
        body: JSON.stringify(buildApprisePayload(n, cfg)),
        headers: { ...serverAuthHeaders(cfg), accept: "application/json" },
      },
      "Apprise",
    );
  },
};
