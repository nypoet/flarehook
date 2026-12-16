import type { Adapter } from "../types";
import { asObject, makeAlert, optObject, str, toIso } from "./util";

// Uptime Kuma heartbeat status codes.
const DOWN = 0;
const UP = 1;
const PENDING = 2;
const MAINTENANCE = 3;

// Monitor types whose target is `monitor.url`.
const URL_TYPES = new Set(["http", "keyword", "json-query", "real-browser"]);
// Monitor types whose target is `monitor.hostname` with `monitor.port`.
const HOST_PORT_TYPES = new Set(["port", "gamedig", "steam", "mqtt", "smtp"]);
// Monitor types whose target is `monitor.hostname` alone.
const HOST_TYPES = new Set(["ping", "dns", "tailscale-ping", "snmp", "radius"]);

/**
 * The address a monitor checks. Kuma keeps fields from a monitor's earlier
 * type or from the monitor it was cloned from, so only the field that belongs
 * to the monitor's type is used. Group and push monitors have no target.
 */
function monitorTarget(monitor: Record<string, unknown>): string | undefined {
  const type = str(monitor.type);
  const url = str(monitor.url);
  const hostname = str(monitor.hostname);
  if (type === undefined) {
    return url && url !== "https://" ? url : hostname;
  }
  if (URL_TYPES.has(type)) return url && url !== "https://" ? url : undefined;
  if (HOST_PORT_TYPES.has(type)) {
    const port = str(monitor.port);
    return hostname && port ? `${hostname}:${port}` : hostname;
  }
  if (HOST_TYPES.has(type)) return hostname;
  if (type === "docker") return str(monitor.docker_container);
  return undefined;
}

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
    const target = monitorTarget(monitor);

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
