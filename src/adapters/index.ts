import type { Adapter, AdapterType } from "../types";
import { arr } from "./arr";
import { cloudflare } from "./cloudflare";
import { generic } from "./generic";
import { heartbeat } from "./heartbeat";
import { homeAssistant } from "./home-assistant";
import { incus } from "./incus";
import { proxmox } from "./proxmox";
import { unifi } from "./unifi";
import { uptimeKuma } from "./uptime-kuma";

export const adapters: Record<AdapterType, Adapter> = {
  "uptime-kuma": uptimeKuma,
  proxmox,
  unifi,
  "home-assistant": homeAssistant,
  arr,
  incus,
  cloudflare,
  heartbeat,
  generic,
};

export function getAdapter(type: string): Adapter | undefined {
  return Object.hasOwn(adapters, type) ? adapters[type as AdapterType] : undefined;
}
