import type { DestinationDriver, DestinationType } from "../types";
import { discord } from "./discord";
import { email } from "./email";
import { ntfy } from "./ntfy";
import { pushover } from "./pushover";
import { signal } from "./signal";
import { slack } from "./slack";
import { telegram } from "./telegram";

// biome-ignore lint/suspicious/noExplicitAny: each driver has its own config type.
export const destinations: Record<DestinationType, DestinationDriver<any>> = {
  discord,
  telegram,
  ntfy,
  pushover,
  slack,
  email,
  signal,
};

export function getDriver(type: string) {
  return Object.hasOwn(destinations, type) ? destinations[type as DestinationType] : undefined;
}
