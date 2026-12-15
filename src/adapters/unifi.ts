import type { Adapter, AlertStatus, Severity } from "../types";
import { asObject, type JsonObject, makeAlert, optObject, slugPart, str, toIso } from "./util";

const DOWN_WORDS = /(offline|disconnected|down|lost|failed|failure)$/;
const UP_WORDS = /(online|connected|up|restored|recovered)$/;
const WARNING_KEYS = /(offline|disconnected|down|lost|failed|failure|tamper|intrusion|alarm)/;

/**
 * UniFi Alarm Manager webhooks (UniFi Protect and UniFi Network 9+).
 *
 * ```
 * {
 *   "alarm": {
 *     "name": "Front door person",
 *     "sources": [{ "device": "F4E2C6...", "type": "include" }],
 *     "triggers": [{ "key": "person", "device": "F4E2C6...", "eventId": "...", "timestamp": 1734... }],
 *     "eventPath": "/protect/events/event/...",
 *     "eventLocalLink": "https://unifi.local/protect/events/event/..."
 *   },
 *   "timestamp": 1734...
 * }
 * ```
 */
export const unifi: Adapter = {
  type: "unifi",
  parse(payload, ctx) {
    const body = asObject(payload);
    const alarm = optObject(body.alarm) ?? body;
    const name = str(alarm.name) ?? "UniFi alarm";
    const triggers = Array.isArray(alarm.triggers) ? alarm.triggers : [];
    const trigger: JsonObject = optObject(triggers[0]) ?? {};
    const key = (str(trigger.key) ?? str(alarm.key) ?? "event").toLowerCase();
    const device = str(trigger.device) ?? str(alarm.device);
    const deviceName = str(trigger.deviceName) ?? str(alarm.deviceName);
    const eventId = str(trigger.eventId);

    let status: AlertStatus;
    let severity: Severity;
    let root = key;
    if (DOWN_WORDS.test(key)) {
      status = "firing";
      severity = "warning";
      root = key.replace(DOWN_WORDS, "").replace(/[_-]+$/, "");
    } else if (UP_WORDS.test(key)) {
      status = "resolved";
      severity = "warning";
      root = key.replace(UP_WORDS, "").replace(/[_-]+$/, "");
    } else {
      status = "info";
      severity = WARNING_KEYS.test(key) ? "warning" : "info";
    }

    // State-style triggers (offline/online) share a fingerprint per device.
    // Detection events are unique per event so they are never collapsed.
    const subject = status === "info" ? (eventId ?? str(trigger.timestamp) ?? "") : "state";
    // State triggers leave out the alarm name, since offline and online are
    // often configured as separate alarms.
    const fingerprint = (
      status === "info"
        ? ["unifi", ctx.source.slug, slugPart(name), slugPart(device), slugPart(key), subject]
        : ["unifi", ctx.source.slug, slugPart(device), slugPart(root || key), subject]
    ).join(":");

    const label = key.replace(/[_-]+/g, " ");
    const where = deviceName ?? device;
    const triggerCount = triggers.length > 1 ? ` (${triggers.length} triggers)` : "";

    return makeAlert("unifi", ctx, payload, {
      fingerprint,
      status,
      severity,
      title: `${name}: ${label}`,
      message: `${label}${where ? ` on ${where}` : ""}${triggerCount}`,
      url: str(alarm.eventLocalLink),
      tags: {
        alarm: name,
        trigger: key,
        device,
        device_name: deviceName,
        event_id: eventId,
      },
      timestamp: toIso(trigger.timestamp ?? body.timestamp, ctx.now),
    });
  },
};
