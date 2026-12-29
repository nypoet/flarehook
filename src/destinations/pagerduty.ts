import type { DestinationDriver, Notification } from "../types";
import { asRecord, plainBody, requireString, sourceLine, truncate } from "./format";
import { post } from "./http";
import { incidentKey } from "./incident";

/** PagerDuty, through the Events API v2 (https://developer.pagerduty.com/docs/events-api-v2-overview). */
export interface PagerDutyConfig {
  /** The integration key of a service. */
  routingKey: string;
  /** For accounts in PagerDuty's EU service region. */
  eu: boolean;
}

export async function buildPagerDutyPayload(n: Notification, cfg: PagerDutyConfig) {
  const { alert } = n;
  const base = {
    routing_key: cfg.routingKey,
    dedup_key: await incidentKey(alert.fingerprint),
  };
  if (alert.status === "resolved") return { ...base, event_action: "resolve" };
  return {
    ...base,
    event_action: "trigger",
    client: "Flarehook",
    payload: {
      summary: truncate(alert.title, 1024),
      source: sourceLine(alert),
      severity: alert.severity,
      timestamp: alert.timestamp,
      custom_details: { ...alert.tags, details: plainBody(n) },
    },
    ...(alert.url ? { links: [{ href: alert.url, text: "Open" }] } : {}),
  };
}

export const pagerDuty: DestinationDriver<PagerDutyConfig> = {
  type: "pagerduty",
  parseConfig(input) {
    const c = asRecord(input);
    const routingKey = requireString(c.routingKey, "routingKey");
    if (!/^[A-Za-z0-9]{32}$/.test(routingKey)) {
      throw new Error("routingKey must be the 32-character integration key of a service");
    }
    return { routingKey, eu: c.eu === true };
  },
  async send(n, cfg) {
    await post(
      `https://events.${cfg.eu ? "eu." : ""}pagerduty.com/v2/enqueue`,
      { body: JSON.stringify(await buildPagerDutyPayload(n, cfg)) },
      "PagerDuty",
    );
  },
};
