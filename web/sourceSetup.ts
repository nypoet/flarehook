import { PROXMOX_BODY_TEMPLATE } from "../src/adapters/proxmox-template";
import type { TokenResult } from "./api";

interface SetupGuide {
  /** Where the values go, in one or two sentences. */
  intro: string;
  fields: (r: TokenResult) => { label: string; value: string }[];
}

const bearer = (r: TokenResult) => `Bearer ${r.token}`;

/** What to paste into each service, in the order its form asks for it. */
const GUIDES: Record<string, SetupGuide> = {
  "uptime-kuma": {
    intro:
      "In Uptime Kuma, add a notification of type Webhook and choose the application/json preset as Request Body.",
    fields: (r) => [
      { label: "Post URL", value: r.webhook_url },
      {
        label: "Additional Headers",
        value: JSON.stringify({ Authorization: bearer(r) }, null, 2),
      },
    ],
  },
  proxmox: {
    intro:
      "In Proxmox, add a notification target of type Webhook with the method POST. Body must be filled in: Proxmox sends an empty request without it. Then send alerts to the target with a notification matcher.",
    fields: (r) => [
      { label: "URL", value: r.webhook_url },
      { label: "Header: Content-Type", value: "application/json" },
      { label: "Header: Authorization", value: bearer(r) },
      { label: "Body", value: PROXMOX_BODY_TEMPLATE },
    ],
  },
  unifi: {
    intro: "UniFi alarm webhooks cannot set headers, so the token is part of the URL.",
    fields: (r) => [{ label: "URL with token", value: r.webhook_url_with_token }],
  },
  "home-assistant": {
    intro:
      "Add these to your Home Assistant configuration, restart it, and call rest_command.flarehook from your automations.",
    fields: (r) => [
      { label: "secrets.yaml", value: `flarehook_auth: "${bearer(r)}"` },
      {
        label: "configuration.yaml",
        value: `rest_command:
  flarehook:
    url: "${r.webhook_url}"
    method: post
    content_type: "application/json"
    headers:
      authorization: !secret flarehook_auth
    payload: >-
      {{ {
        "title": title,
        "message": message | default(""),
        "status": status | default("info"),
        "severity": severity | default("info"),
        "entity_id": entity_id | default(""),
        "fingerprint": fingerprint | default(""),
        "tags": tags | default({})
      } | to_json }}`,
      },
    ],
  },
  arr: {
    intro:
      "In Settings → Connect, add a Webhook connection with the method POST. Leave Username empty.",
    fields: (r) => [
      { label: "URL", value: r.webhook_url },
      { label: "Password", value: r.token },
    ],
  },
  incus: {
    intro:
      "Run this on the Incus server. Incus webhook targets cannot send credentials, so the token is part of the URL.",
    fields: (r) => [
      {
        label: "Command",
        value: `incus config set \\
  logging.flarehook.target.type=webhook \\
  logging.flarehook.target.address="${r.webhook_url_with_token}" \\
  logging.flarehook.target.retry=1 \\
  logging.flarehook.types=lifecycle,logging \\
  logging.flarehook.lifecycle.types=instance-,cluster-member- \\
  logging.flarehook.logging.level=error`,
      },
    ],
  },
  cloudflare: {
    intro:
      "In the Cloudflare dashboard, open the account's notification settings, go to Destinations and create a webhook with these values. After Save and Test, add the webhook to each notification you want to receive.",
    fields: (r) => [
      { label: "URL", value: r.webhook_url },
      { label: "Secret", value: r.token },
    ],
  },
  heartbeat: {
    intro:
      "Have something in your homelab open this address every minute. In Uptime Kuma, add a monitor of type HTTP(s) with the URL and headers below. Without Uptime Kuma, add the cron line on a server that is always on.",
    fields: (r) => [
      { label: "URL", value: r.webhook_url },
      { label: "Headers", value: JSON.stringify({ Authorization: bearer(r) }, null, 2) },
      {
        label: "Cron line",
        value: `* * * * * curl -fsS -m 10 -o /dev/null -H "Authorization: ${bearer(r)}" ${r.webhook_url}`,
      },
    ],
  },
};

const DEFAULT_GUIDE: SetupGuide = {
  intro:
    "Send JSON with POST. Use the header if the service can set one, or the URL that includes the token.",
  fields: (r) => [
    { label: "URL", value: r.webhook_url },
    { label: "Header: Authorization", value: bearer(r) },
    { label: "URL with token", value: r.webhook_url_with_token },
  ],
};

export function setupFor(adapterType: string): SetupGuide {
  return GUIDES[adapterType] ?? DEFAULT_GUIDE;
}

/** Stands in for the token of an existing source, which cannot be shown again. */
export const TOKEN_PLACEHOLDER = "<token>";
