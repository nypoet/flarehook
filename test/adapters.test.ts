import { describe, expect, it } from "vitest";
import { arr } from "../src/adapters/arr";
import { generic } from "../src/adapters/generic";
import { homeAssistant } from "../src/adapters/home-assistant";
import { proxmox } from "../src/adapters/proxmox";
import { unifi } from "../src/adapters/unifi";
import { uptimeKuma } from "../src/adapters/uptime-kuma";
import { AdapterError } from "../src/types";
import proxmoxFailed from "./fixtures/proxmox-backup-failed.json";
import proxmoxOk from "./fixtures/proxmox-backup-ok.json";
import proxmoxUpdates from "./fixtures/proxmox-updates.json";
import radarrGrab from "./fixtures/radarr-grab.json";
import sonarrDownload from "./fixtures/sonarr-download.json";
import sonarrHealth from "./fixtures/sonarr-health.json";
import sonarrHealthRestored from "./fixtures/sonarr-health-restored.json";
import unifiOffline from "./fixtures/unifi-device-offline.json";
import unifiOnline from "./fixtures/unifi-device-online.json";
import unifiPerson from "./fixtures/unifi-protect-person.json";
import kumaDown from "./fixtures/uptime-kuma-down.json";
import kumaTest from "./fixtures/uptime-kuma-test.json";
import kumaUp from "./fixtures/uptime-kuma-up.json";
import { adapterCtx } from "./helpers";

describe("uptime-kuma", () => {
  const ctx = adapterCtx({ slug: "kuma", adapter_type: "uptime-kuma" });

  it("maps a down heartbeat to a critical firing alert", () => {
    const a = uptimeKuma.parse(kumaDown, ctx);
    expect(a).toMatchObject({
      source: "uptime-kuma",
      sourceInstance: "kuma",
      fingerprint: "uptime-kuma:kuma:monitor:7",
      status: "firing",
      severity: "critical",
      title: "Jellyfin is down",
      message: "connect ECONNREFUSED 192.168.1.20:8096",
      url: "http://192.168.1.20:8096",
      timestamp: "2026-12-14T03:12:45.118Z",
    });
    expect(a.tags.monitor_type).toBe("http");
  });

  it("maps an up heartbeat to a resolved alert with the same fingerprint", () => {
    const down = uptimeKuma.parse(kumaDown, ctx);
    const up = uptimeKuma.parse(kumaUp, ctx);
    expect(up.status).toBe("resolved");
    expect(up.fingerprint).toBe(down.fingerprint);
    expect(up.tags.ping).toBe("23 ms");
  });

  it("ignores a stale URL on monitors that do not check one", () => {
    const withMonitor = (monitor: Record<string, unknown>) =>
      uptimeKuma.parse(
        {
          ...kumaDown,
          monitor: { ...kumaDown.monitor, url: "http://10.0.0.5:9000/health", ...monitor },
        },
        ctx,
      );

    const dns = withMonitor({ type: "dns", hostname: "cloudflare.com" });
    expect(dns.tags.target).toBe("cloudflare.com");
    expect(dns.url).toBeUndefined();

    const port = withMonitor({ type: "port", hostname: "10.0.0.7", port: 5432 });
    expect(port.tags.target).toBe("10.0.0.7:5432");

    const group = withMonitor({ type: "group" });
    expect(group.tags.target).toBeUndefined();
    expect(group.url).toBeUndefined();

    const http = withMonitor({ type: "http", hostname: "ignored.example" });
    expect(http.url).toBe("http://10.0.0.5:9000/health");
  });

  it("treats the test notification as info", () => {
    const a = uptimeKuma.parse(kumaTest, ctx);
    expect(a.status).toBe("info");
    expect(a.message).toBe("Uptime Kuma Testing Notification");
  });

  it("rejects non-object payloads", () => {
    expect(() => uptimeKuma.parse("nope", ctx)).toThrow(AdapterError);
  });
});

describe("proxmox", () => {
  const ctx = adapterCtx({ slug: "pve", adapter_type: "proxmox" });

  it("maps a failed backup to a critical firing alert", () => {
    const a = proxmox.parse(proxmoxFailed, ctx);
    expect(a).toMatchObject({
      status: "firing",
      severity: "critical",
      title: "vzdump backup status (pve1.lan): backup failed",
      fingerprint: "proxmox:pve:vzdump:pve1:backup-7f3a9c21-4e1b",
      timestamp: "2025-12-14T02:00:06.000Z",
    });
    expect(a.tags).toMatchObject({ type: "vzdump", hostname: "pve1", pve_severity: "error" });
  });

  it("resolves the same job when the next backup succeeds", () => {
    const failed = proxmox.parse(proxmoxFailed, ctx);
    const ok = proxmox.parse(proxmoxOk, ctx);
    expect(ok.status).toBe("resolved");
    expect(ok.fingerprint).toBe(failed.fingerprint);
  });

  it("treats package update notices as info", () => {
    const a = proxmox.parse(proxmoxUpdates, ctx);
    expect(a.status).toBe("info");
    expect(a.severity).toBe("info");
  });
});

describe("unifi", () => {
  const ctx = adapterCtx({ slug: "unifi", adapter_type: "unifi" });

  it("maps a Protect detection to an info alert unique per event", () => {
    const a = unifi.parse(unifiPerson, ctx);
    expect(a).toMatchObject({
      status: "info",
      severity: "info",
      title: "Front porch person: person",
      url: "https://192.168.1.1/protect/events/event/675d1f0a01e3c203e4002a1b",
    });
    expect(a.fingerprint).toContain("675d1f0a01e3c203e4002a1b");
  });

  it("pairs device offline and online under one fingerprint", () => {
    const off = unifi.parse(unifiOffline, ctx);
    const on = unifi.parse(unifiOnline, ctx);
    expect(off.status).toBe("firing");
    expect(off.severity).toBe("warning");
    expect(off.message).toBe("device offline on U6-Lite Garage");
    expect(on.status).toBe("resolved");
    expect(on.fingerprint).toBe(off.fingerprint);
  });
});

describe("arr", () => {
  const ctx = adapterCtx({ slug: "media", adapter_type: "arr" });

  it("describes a Sonarr import", () => {
    const a = arr.parse(sonarrDownload, ctx);
    expect(a).toMatchObject({
      status: "info",
      title: "Sonarr imported Severance S02E04 - Woe's Hollow",
      message: "Season 02/Severance - S02E04 - Woe's Hollow WEBDL-2160p.mkv",
    });
    expect(a.tags).toMatchObject({ app: "sonarr", event: "Download" });
    expect(a.fingerprint).toContain("series-42-ep-3121");
  });

  it("pairs Health and HealthRestored", () => {
    const issue = arr.parse(sonarrHealth, ctx);
    const restored = arr.parse(sonarrHealthRestored, ctx);
    expect(issue).toMatchObject({ status: "firing", severity: "warning" });
    expect(issue.url).toContain("wiki.servarr.com");
    expect(restored.status).toBe("resolved");
    expect(restored.fingerprint).toBe(issue.fingerprint);
  });

  it("describes a Radarr grab", () => {
    const a = arr.parse(radarrGrab, ctx);
    expect(a.title).toBe("Radarr grabbed Dune: Part Two (2024)");
    expect(a.message).toBe("Dune.Part.Two.2024.1080p.BluRay.x264-EXAMPLE");
    expect(a.tags).toMatchObject({ app: "radarr", quality: "Bluray-1080p" });
  });

  it("gives distinct downloads distinct fingerprints", () => {
    const other = { ...sonarrDownload, episodes: [{ ...sonarrDownload.episodes[0], id: 3122 }] };
    expect(arr.parse(other, ctx).fingerprint).not.toBe(arr.parse(sonarrDownload, ctx).fingerprint);
  });
});

describe("home-assistant", () => {
  const ctx = adapterCtx({ slug: "ha", adapter_type: "home-assistant" });

  it("uses provided fields and defaults the rest", () => {
    const a = homeAssistant.parse(
      {
        title: "Garage door open",
        message: "Open for 15 minutes",
        status: "firing",
        severity: "warning",
        entity_id: "cover.garage_door",
        tags: { area: "garage" },
      },
      ctx,
    );
    expect(a).toMatchObject({
      fingerprint: "home-assistant:ha:cover.garage_door",
      status: "firing",
      severity: "warning",
      tags: { entity_id: "cover.garage_door", area: "garage" },
    });
    const b = homeAssistant.parse({ title: "Hello", severity: "bogus" }, ctx);
    expect(b).toMatchObject({ status: "info", severity: "info" });
  });
});

describe("generic", () => {
  const config = {
    title: "check.name",
    message: "output",
    status: "state",
    severity: "level",
    fingerprint: "check-{{check.id}}",
    tags: { host: "check.host", first: "items[0].id" },
    statusMap: { DOWN: "firing", UP: "resolved" },
    severityMap: { p1: "critical" },
  };
  const ctx = adapterCtx({ slug: "custom", config_json: JSON.stringify(config) });

  it("maps fields by path", () => {
    const a = generic.parse(
      {
        check: { id: 9, name: "Disk space", host: "nas" },
        output: "92% used",
        state: "DOWN",
        level: "p1",
        items: [{ id: "a" }],
      },
      ctx,
    );
    expect(a).toMatchObject({
      fingerprint: "generic:custom:check-9",
      title: "Disk space",
      message: "92% used",
      status: "firing",
      severity: "critical",
      tags: { host: "nas", first: "a" },
    });
  });

  it("falls back to defaults", () => {
    const a = generic.parse({}, ctx);
    expect(a).toMatchObject({ status: "info", severity: "info", title: "Test source alert" });
  });

  it("rejects invalid config", () => {
    const bad = adapterCtx({ config_json: JSON.stringify({ statusMap: { x: "nope" } }) });
    expect(() => generic.parse({}, bad)).toThrow(AdapterError);
  });
});
