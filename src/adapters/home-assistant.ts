import type { Adapter } from "../types";
import { asObject, isSeverity, isStatus, makeAlert, optObject, slugPart, str, toIso } from "./util";

/**
 * Home Assistant automations calling a `rest_command`. Recommended body:
 *
 * ```
 * {
 *   "title": "Garage door open",
 *   "message": "Open for 15 minutes",
 *   "status": "firing",             // firing | resolved | info (default info)
 *   "severity": "warning",          // critical | warning | info (default info)
 *   "entity_id": "cover.garage_door",
 *   "fingerprint": "garage-door",   // optional, defaults to entity_id or title
 *   "url": "https://ha.example.com/lovelace/0",
 *   "tags": { "area": "garage" }
 * }
 * ```
 */
export const homeAssistant: Adapter = {
  type: "home-assistant",
  parse(payload, ctx) {
    const body = asObject(payload);
    const entityId = str(body.entity_id);
    const title = str(body.title) ?? (entityId ? `${entityId} changed` : "Home Assistant alert");
    const status = isStatus(body.status) ? body.status : "info";
    const severity = isSeverity(body.severity) ? body.severity : "info";
    const key = str(body.fingerprint) ?? entityId ?? slugPart(title);

    const tags: Record<string, string | undefined> = { entity_id: entityId };
    const extra = optObject(body.tags);
    if (extra) for (const [k, v] of Object.entries(extra)) tags[k] = str(v);

    return makeAlert("home-assistant", ctx, payload, {
      fingerprint: `home-assistant:${ctx.source.slug}:${key}`,
      status,
      severity,
      title,
      message: str(body.message) ?? "",
      url: str(body.url),
      tags,
      timestamp: toIso(body.timestamp, ctx.now),
    });
  },
};
