import type { Adapter } from "../types";
import { asObject, makeAlert, optObject, str, toIso } from "./util";

// Uptime Kuma heartbeat status codes.
const DOWN = 0;
const UP = 1;
const PENDING = 2;
const MAINTENANCE = 3;

/**
 * Uptime Kuma "Webhook" notification type with the default JSON body:
 * `{ heartbeat, monitor, msg }`. Test notifications send null heartbeat
 * and monitor.
 */
export const uptimeKuma: Adapter = {
  type: "uptime-kuma",
  parse(payload, ctx) {
    const body = asObject(payload);
    const heartbeat = optObject(body.heartbeat);
    const monitor = optObject(body.monitor);
    const msg = str(body.msg) ?? "";

    if (!heartbeat || !monitor) {
      return makeAlert("uptime-kuma", ctx, payload, {
        fingerprint: `uptime-kuma:${ctx.source.slug}:message`,
        status: "info",
        severity: "info",
        title: "Uptime Kuma notification",
        message: msg,
      });
    }

    const monitorId = str(monitor.id) ?? str(heartbeat.monitorID) ?? "unknown";
    const name = str(monitor.name) ?? `Monitor ${monitorId}`;
    const detail = str(heartbeat.msg) ?? "";
    const code = Number(heartbeat.status);
    const url = str(monitor.url);
    const target = url && url !== "https://" ? url : (str(monitor.hostname) ?? undefined);

    let status: "firing" | "resolved" | "info";
    let severity: "critical" | "warning" | "info";
    let state: string;
    switch (code) {
      case DOWN:
        status = "firing";
        severity = "critical";
        state = "down";
        break;
      case UP:
        // Keep the severity of the outage so recoveries follow the same routes.
        status = "resolved";
        severity = "critical";
        state = "up";
        break;
      case PENDING:
        status = "firing";
        severity = "warning";
        state = "pending";
        break;
      case MAINTENANCE:
        status = "info";
        severity = "info";
        state = "maintenance";
        break;
      default:
        status = "info";
        severity = "info";
        state = "unknown";
    }

    const ping = typeof heartbeat.ping === "number" ? `${heartbeat.ping} ms` : undefined;

    return makeAlert("uptime-kuma", ctx, payload, {
      fingerprint: `uptime-kuma:${ctx.source.slug}:monitor:${monitorId}`,
      status,
      severity,
      title: `${name} is ${state}`,
      message: detail || msg,
      url: target?.startsWith("http") ? target : undefined,
      tags: {
        monitor: name,
        monitor_type: str(monitor.type),
        target,
        ping,
      },
      timestamp: toIso(heartbeat.time ? `${str(heartbeat.time)}Z` : undefined, ctx.now),
    });
  },
};
