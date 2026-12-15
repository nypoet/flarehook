import type { DestinationDriver, Notification } from "../types";
import { asRecord, optionalString, plainBody, requireString, truncate } from "./format";
import { post } from "./http";

export interface PushoverConfig {
  appToken: string;
  userKey: string;
  device?: string;
  /** Use emergency priority (repeats until acknowledged) for critical alerts. */
  emergencyForCritical: boolean;
  sounds: { critical?: string; warning?: string; info?: string; resolved?: string };
}

export function pushoverPriority(n: Notification, cfg: PushoverConfig): number {
  const { alert } = n;
  if (alert.status === "resolved") return 0;
  if (alert.severity === "critical") return cfg.emergencyForCritical ? 2 : 1;
  if (alert.severity === "warning") return 0;
  return -1;
}

export function buildPushoverPayload(n: Notification, cfg: PushoverConfig) {
  const { alert } = n;
  const priority = pushoverPriority(n, cfg);
  const key = alert.status === "resolved" ? "resolved" : alert.severity;
  const body: Record<string, string | number> = {
    token: cfg.appToken,
    user: cfg.userKey,
    title: truncate(alert.status === "resolved" ? `Resolved: ${alert.title}` : alert.title, 250),
    message: truncate(plainBody(n), 1024),
    priority,
    timestamp: Math.floor(new Date(alert.timestamp).getTime() / 1000),
  };
  if (priority === 2) {
    body.retry = 60;
    body.expire = 3600;
  }
  const sound = cfg.sounds[key];
  if (sound) body.sound = sound;
  if (cfg.device) body.device = cfg.device;
  if (alert.url) body.url = alert.url;
  return body;
}

export const pushover: DestinationDriver<PushoverConfig> = {
  type: "pushover",
  parseConfig(input) {
    const c = asRecord(input);
    const sounds = (c.sounds && typeof c.sounds === "object" ? c.sounds : {}) as Record<
      string,
      unknown
    >;
    return {
      appToken: requireString(c.appToken, "appToken"),
      userKey: requireString(c.userKey, "userKey"),
      device: optionalString(c.device),
      emergencyForCritical: c.emergencyForCritical === true,
      sounds: {
        critical: optionalString(sounds.critical),
        warning: optionalString(sounds.warning),
        info: optionalString(sounds.info),
        resolved: optionalString(sounds.resolved),
      },
    };
  },
  async send(n, cfg) {
    await post(
      "https://api.pushover.net/1/messages.json",
      { body: JSON.stringify(buildPushoverPayload(n, cfg)) },
      "Pushover",
    );
  },
};
