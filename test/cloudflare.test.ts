import { describe, expect, it } from "vitest";
import { cloudflare } from "../src/adapters/cloudflare";
import { extractToken } from "../src/middleware/ingestAuth";
import { adapterCtx } from "./helpers";

const ctx = adapterCtx({ slug: "cf", adapter_type: "cloudflare" });

function event(alert_type: string, data: Record<string, unknown> = {}, extra = {}) {
  return {
    account_id: "9035f53656c247e895c5a6939ae8a0e0",
    alert_correlation_id: "000eaa907ed24e78946d3a93adb2ae57",
    alert_event: "ALERT_STATE_EVENT_START",
    alert_type,
    data,
    name: "My notification",
    policy_id: "749b911ea5d04344a58e45edd099b328",
    policy_name: "My notification",
    text: "The description.",
    ts: 1798542000,
    ...extra,
  };
}
const END = { alert_event: "ALERT_STATE_EVENT_END" };

describe("cloudflare adapter", () => {
  it("accepts the message that Save and Test sends", () => {
    expect(cloudflare.parse({ text: "Hello World!" }, ctx)).toMatchObject({
      status: "info",
      severity: "info",
      title: "Cloudflare notification",
      message: "Hello World!",
    });
  });

  it("opens and closes an attack with the correlation ID", () => {
    const data = {
      target_hostname: "www.example.com",
      zone_name: "example.com",
      dashboard_link: "https://dash.cloudflare.com/x",
    };
    const start = cloudflare.parse(event("advanced_ddos_attack_l7_alert", data), ctx);
    expect(start).toMatchObject({
      status: "firing",
      severity: "critical",
      title: "My notification: www.example.com",
      url: "https://dash.cloudflare.com/x",
      tags: { zone: "example.com" },
      timestamp: new Date(1798542000 * 1000).toISOString(),
    });
    const end = cloudflare.parse(event("advanced_ddos_attack_l7_alert", data, END), ctx);
    expect(end.status).toBe("resolved");
    expect(end.fingerprint).toBe(start.fingerprint);
  });

  it("follows a tunnel by its ID, whatever event Cloudflare reports", () => {
    const tunnel = (state: string, id: string) =>
      cloudflare.parse(
        event(
          "tunnel_health_event",
          { tunnel_id: "t1", tunnel_name: "home", new_status: `TUNNEL_STATUS_TYPE_${state}` },
          { alert_correlation_id: id },
        ),
        ctx,
      );
    const down = tunnel("DOWN", "a");
    expect(down).toMatchObject({ status: "firing", severity: "critical" });
    expect(tunnel("DEGRADED", "b")).toMatchObject({ status: "firing", severity: "warning" });
    const up = tunnel("HEALTHY", "c");
    expect(up.status).toBe("resolved");
    expect(up.fingerprint).toBe(down.fingerprint);
  });

  it("tells a healthy health check from an unhealthy one", () => {
    const check = (status: string) =>
      cloudflare.parse(
        event("health_check_status_notification", { health_check_id: "h", name: "web", status }),
        ctx,
      );
    expect(check("Unhealthy")).toMatchObject({ status: "firing", severity: "critical" });
    expect(check("Healthy").status).toBe("resolved");
  });

  it("treats news as info and unknown types as a warning", () => {
    expect(cloudflare.parse(event("web_analytics_metrics_update"), ctx)).toMatchObject({
      status: "info",
      severity: "info",
    });
    const failed = event("pages_event_alert", { event: "EVENT_DEPLOYMENT_FAILED" });
    expect(cloudflare.parse(failed, ctx)).toMatchObject({ status: "info", severity: "warning" });
    expect(cloudflare.parse(event("leaked_service_token_alert"), ctx).severity).toBe("critical");
    expect(cloudflare.parse(event("something_new"), ctx)).toMatchObject({
      status: "firing",
      severity: "warning",
      title: "My notification",
    });
  });

  it("keeps alerts apart when there is no correlation ID", () => {
    const parse = (text: string) =>
      cloudflare.parse(event("x", {}, { alert_correlation_id: undefined, text }), ctx).fingerprint;
    expect(parse("one")).not.toBe(parse("two"));
  });

  it("reads the token from the cf-webhook-auth header", () => {
    const headers = { "cf-webhook-auth": "tok" };
    expect(extractToken(new Request("https://x.test/ingest/cf", { headers }))).toBe("tok");
  });
});
