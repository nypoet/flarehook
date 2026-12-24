import type { DestinationDriver, DestinationType } from "../types";
import { bark } from "./bark";
import { discord } from "./discord";
import { email } from "./email";
import { gotify } from "./gotify";
import { homeAssistantNotify } from "./homeassistant";
import { matrix } from "./matrix";
import { ntfy } from "./ntfy";
import { pushbullet } from "./pushbullet";
import { pushover } from "./pushover";
import { signal } from "./signal";
import { slack } from "./slack";
import { telegram } from "./telegram";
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
};

export function getDriver(type: string) {
  return Object.hasOwn(destinations, type) ? destinations[type as DestinationType] : undefined;
}
