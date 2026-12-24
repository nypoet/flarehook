import type { DestinationDriver, Notification } from "../types";
import { asRecord, plainBody, requireString, requireUrl, subject } from "./format";
import { post } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** Gotify (https://gotify.net), a self-hosted push server. */
export interface GotifyConfig extends ServerAuth {
  serverUrl: string;
  /** An application token, not a client token. */
  appToken: string;
}

/** The Gotify app plays a sound from 4 and also vibrates from 8. */
export function gotifyPriority({ alert }: Notification): number {
  if (alert.status === "resolved") return 4;
  if (alert.severity === "critical") return 8;
  if (alert.severity === "warning") return 5;
  return 3;
}

export function buildGotifyPayload(n: Notification) {
  return {
    title: subject(n.alert),
    message: plainBody(n),
    priority: gotifyPriority(n),
    extras: {
      "client::display": { contentType: "text/plain" },
      ...(n.alert.url ? { "client::notification": { click: { url: n.alert.url } } } : {}),
    },
  };
}

export const gotify: DestinationDriver<GotifyConfig> = {
  type: "gotify",
  parseConfig(input) {
    const c = asRecord(input);
    return {
      serverUrl: requireUrl(c.serverUrl, "serverUrl").replace(/\/+$/, ""),
      appToken: requireString(c.appToken, "appToken"),
      ...parseServerAuth(c),
    };
  },
  async send(n, cfg) {
    await post(
      `${cfg.serverUrl}/message`,
      {
        body: JSON.stringify(buildGotifyPayload(n)),
        headers: { ...serverAuthHeaders(cfg), "x-gotify-key": cfg.appToken },
      },
      "Gotify",
    );
  },
};
