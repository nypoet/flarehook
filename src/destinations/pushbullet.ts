import type { DestinationDriver, Notification } from "../types";
import { asRecord, optionalString, plainBody, requireString, subject } from "./format";
import { post } from "./http";

export interface PushbulletConfig {
  accessToken: string;
  /** Sends to one device. Every device gets the push when empty. */
  deviceIden?: string;
}

export function buildPushbulletPayload(n: Notification, cfg: PushbulletConfig) {
  const { url } = n.alert;
  return {
    type: url ? "link" : "note",
    title: subject(n.alert),
    body: plainBody(n),
    url,
    device_iden: cfg.deviceIden,
  };
}

export const pushbullet: DestinationDriver<PushbulletConfig> = {
  type: "pushbullet",
  parseConfig(input) {
    const c = asRecord(input);
    return {
      accessToken: requireString(c.accessToken, "accessToken"),
      deviceIden: optionalString(c.deviceIden),
    };
  },
  async send(n, cfg) {
    await post(
      "https://api.pushbullet.com/v2/pushes",
      {
        body: JSON.stringify(buildPushbulletPayload(n, cfg)),
        headers: { "access-token": cfg.accessToken },
      },
      "Pushbullet",
    );
  },
};
