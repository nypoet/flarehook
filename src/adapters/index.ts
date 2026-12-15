import type { Adapter, AdapterType } from "../types";
import { arr } from "./arr";
import { generic } from "./generic";
import { homeAssistant } from "./home-assistant";
import { proxmox } from "./proxmox";
import { unifi } from "./unifi";
import { uptimeKuma } from "./uptime-kuma";

export const adapters: Record<AdapterType, Adapter> = {
  "uptime-kuma": uptimeKuma,
  proxmox,
  unifi,
  "home-assistant": homeAssistant,
  arr,
  generic,
};

export function getAdapter(type: string): Adapter | undefined {
  return Object.hasOwn(adapters, type) ? adapters[type as AdapterType] : undefined;
}
