import type { Adapter, AlertStatus, Severity } from "../types";
import { asObject, type JsonObject, makeAlert, optObject, slugPart, str, toIso } from "./util";

/** News rather than problems. They never get an end event. */
const NOTICES = new Set([
  "block_notification_block_removed",
  "brand_protection_digest",
  "casb_weekly_digest",
  "image_notification",
  "image_resizing_notification",
  "maintenance_event_notification",
  "pages_event_alert",
  "radar_notification",
  "secondary_dns_zone_successfully_updated",
  "stakeout_saved_query_daily_digest_alert",
  "stream_live_notifications",
  "tunnel_update_event",
  "web_analytics_metrics_update",
]);

/** Attacks and leaked credentials. */
const CRITICAL = /ddos|dos_attack|dosd_attack|volumetric_attack|leak/;

/** The last word of values like `Unhealthy` and `TUNNEL_STATUS_TYPE_DOWN`. */
function stateOf(data: JsonObject): string | undefined {
  const value = str(data.new_status) ?? str(data.new_health) ?? str(data.status);
  return value
    ?.toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean)
    .pop();
}

/**
 * Cloudflare account notifications, sent to a generic webhook destination
 * (https://developers.cloudflare.com/notifications/reference/webhook-payload-schema/).
 * The shape of `data` depends on the alert type and is documented for only some
 * of them, so every field in it is optional here.
 */
export const cloudflare: Adapter = {
  type: "cloudflare",
  parse(payload, ctx) {
    const body = asObject(payload);
    const text = str(body.text) ?? "";
    const type = str(body.alert_type);
    const base = ["cloudflare", ctx.source.slug];

    // "Save and Test" sends only a text.
    if (!type) {
      return makeAlert("cloudflare", ctx, payload, {
        fingerprint: [...base, "message"].join(":"),
        status: "info",
        severity: "info",
        title: str(body.name) ?? "Cloudflare notification",
        message: text,
        timestamp: toIso(body.ts, ctx.now),
      });
    }

    const data = optObject(body.data) ?? {};
    const state = stateOf(data);
    const failed = /FAIL/i.test(str(data.event) ?? "");

    let status: AlertStatus = NOTICES.has(type) ? "info" : "firing";
    if (
      status === "firing" &&
      (body.alert_event === "ALERT_STATE_EVENT_END" || state === "HEALTHY" || state === "RESOLVED")
    ) {
      status = "resolved";
    }

    let severity: Severity = "warning";
    if (status === "info" && !failed) severity = "info";
    else if (CRITICAL.test(type) || state === "DOWN" || state === "UNHEALTHY")
      severity = "critical";

    // A tunnel or health check keeps its ID across events. Other alerts are
    // tied together only by Cloudflare's correlation ID.
    const resource = str(data.tunnel_id) ?? str(data.health_check_id);
    const key =
      resource ??
      str(body.alert_correlation_id) ??
      `${str(body.policy_id) ?? ""}-${slugPart(text)}`;

    const zone = str(data.zone_name);
    const tunnel = str(data.tunnel_name);
    const hostname = str(data.target_hostname) ?? str(data.hostnames);
    const target = tunnel ?? hostname ?? str(data.target_ip) ?? zone ?? str(data.name);
    const name = str(body.name) ?? str(body.policy_name) ?? "Cloudflare notification";
    const link = str(data.dashboard_link);

    return makeAlert("cloudflare", ctx, payload, {
      fingerprint: [...base, type, key].join(":"),
      status,
      severity,
      title: target && !name.includes(target) ? `${name}: ${target}` : name,
      message: text,
      url: link?.startsWith("https://") ? link : undefined,
      tags: { type, zone, tunnel, hostname },
      timestamp: toIso(body.ts, ctx.now),
    });
  },
};
