import { describe, expect, it } from "vitest";
import { proxmox } from "../src/adapters/proxmox";
import { PROXMOX_BODY_TEMPLATE } from "../src/adapters/proxmox-template";
import { setupFor } from "../web/sourceSetup";
import { adapterCtx } from "./helpers";

const result = {
  token: "tok-123",
  webhook_url: "https://flarehook.test/ingest/x",
  webhook_url_with_token: "https://flarehook.test/ingest/x?token=tok-123",
};

describe("source setup", () => {
  it("shows a Proxmox body the adapter can read once Proxmox fills it in", () => {
    const body = PROXMOX_BODY_TEMPLATE.replace("{{ escape title }}", "Backup failed")
      .replace("{{ escape message }}", "line 1\\nline 2")
      .replace("{{ severity }}", "error")
      .replace("{{ timestamp }}", "1798482032")
      .replace("{{ json fields }}", '{"type":"vzdump","hostname":"pve1","job-id":"backup-1"}');
    expect(body).not.toContain("{{");
    expect(proxmox.parse(JSON.parse(body), adapterCtx())).toMatchObject({
      title: "Backup failed",
      message: "line 1\nline 2",
      severity: "critical",
      status: "firing",
      tags: { hostname: "pve1", job_id: "backup-1" },
    });
  });

  it.each([
    "uptime-kuma",
    "proxmox",
    "unifi",
    "home-assistant",
    "arr",
    "incus",
    "cloudflare",
    "heartbeat",
    "generic",
  ])("%s: has the address and the token among the values to paste", (type) => {
    const values = setupFor(type)
      .fields(result)
      .map((f) => f.value)
      .join("\n");
    expect(values).toContain(result.webhook_url);
    expect(values).toContain(result.token);
  });
});
