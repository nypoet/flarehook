import type { DestinationDriver, DestinationType } from "../types";
import { alerta } from "./alerta";
import { apprise } from "./apprise";
import { bark } from "./bark";
import { discord } from "./discord";
import { email } from "./email";
import { goAlert } from "./goalert";
import { googleChat } from "./googlechat";
import { gotify } from "./gotify";
import { homeAssistantNotify } from "./homeassistant";
import { matrix } from "./matrix";
import { mattermost } from "./mattermost";
import { nextcloudTalk } from "./nextcloudtalk";
import { ntfy } from "./ntfy";
import { pagerDuty } from "./pagerduty";
import { pushbullet } from "./pushbullet";
import { pushover } from "./pushover";
import { resend } from "./resend";
import { rocketChat } from "./rocketchat";
import { signal } from "./signal";
import { slack } from "./slack";
import { teams } from "./teams";
import { telegram } from "./telegram";
import { twilio } from "./twilio";
import { webhook } from "./webhook";

// biome-ignore lint/suspicious/noExplicitAny: each driver has its own config type.
export const destinations: Record<DestinationType, DestinationDriver<any>> = {
  discord,
  telegram,
  ntfy,
  pushover,
  slack,
  email,
  signal,
  gotify,
  matrix,
  "home-assistant": homeAssistantNotify,
  bark,
  pushbullet,
  webhook,
  teams,
  "google-chat": googleChat,
  mattermost,
  "rocket-chat": rocketChat,
  "nextcloud-talk": nextcloudTalk,
  apprise,
  pagerduty: pagerDuty,
  goalert: goAlert,
  alerta,
  twilio,
  resend,
};

export function getDriver(type: string) {
  return Object.hasOwn(destinations, type) ? destinations[type as DestinationType] : undefined;
}
