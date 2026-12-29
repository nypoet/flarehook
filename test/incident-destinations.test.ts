import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alerta } from "../src/destinations/alerta";
import { goAlert } from "../src/destinations/goalert";
import { incidentKey } from "../src/destinations/incident";
import { pagerDuty } from "../src/destinations/pagerduty";
import { resend } from "../src/destinations/resend";
import { buildSmsText, twilio } from "../src/destinations/twilio";
import type { DestinationDriver, Notification } from "../src/types";
import { alert } from "./helpers";

const url = "https://status.example.com/1";
const firing: Notification = {
  alert: alert({ title: "NAS is down", severity: "critical", status: "firing", url }),
  suppressedCount: 0,
};
const resolved: Notification = {
  alert: { ...firing.alert, title: "NAS is up", status: "resolved" },
  suppressedCount: 0,
};

describe("incident, SMS and email destinations", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("{}", { status: 202 }));
  });
  afterEach(() => fetchSpy.mockRestore());

  async function sent<C>(driver: DestinationDriver<C>, config: unknown, n = firing) {
    await driver.send(n, driver.parseConfig(config), {} as never);
    const [target, init] = fetchSpy.mock.calls.at(-1) as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    const raw = String(init.body);
    return { url: target, headers, raw, body: raw.startsWith("{") ? JSON.parse(raw) : undefined };
  }

  it("shortens long deduplication keys without mixing them up", async () => {
    expect(await incidentKey("kuma:1")).toBe("kuma:1");
    const [a, b] = await Promise.all(["a", "b"].map((c) => incidentKey("x".repeat(400) + c)));
    expect(a?.length).toBeLessThanOrEqual(255);
    expect(a).not.toBe(b);
  });

  it("PagerDuty: triggers and resolves the same incident", async () => {
    const cfg = { routingKey: "a".repeat(32) };
    const open = await sent(pagerDuty, cfg);
    expect(open.url).toBe("https://events.pagerduty.com/v2/enqueue");
    expect(open.body).toMatchObject({
      event_action: "trigger",
      payload: { summary: "NAS is down", severity: "critical" },
      links: [{ href: url }],
    });
    const close = await sent(pagerDuty, { ...cfg, eu: true }, resolved);
    expect(close.url).toBe("https://events.eu.pagerduty.com/v2/enqueue");
    expect(close.body).toEqual({
      routing_key: cfg.routingKey,
      event_action: "resolve",
      dedup_key: open.body.dedup_key,
    });
    expect(() => pagerDuty.parseConfig({ routingKey: "short" })).toThrow("32-character");
  });

  it("GoAlert: closes the alert it opened", async () => {
    const cfg = { webhookUrl: "https://goalert.example.com/api/v2/generic/incoming?token=t" };
    const open = await sent(goAlert, cfg);
    expect(open.url).toBe(cfg.webhookUrl);
    expect(open.body.action).toBeUndefined();
    const close = await sent(goAlert, cfg, resolved);
    expect(close.body).toMatchObject({ action: "close", dedup: open.body.dedup });
  });

  it("Alerta: keeps resource and event the same for the recovery", async () => {
    const cfg = { serverUrl: "https://alerta.example.com/api/", apiKey: "k" };
    const open = await sent(alerta, cfg);
    expect(open.url).toBe("https://alerta.example.com/api/alert");
    expect(open.headers.authorization).toBe("Key k");
    expect(open.body).toMatchObject({ severity: "critical", environment: "Production" });
    const close = await sent(alerta, cfg, resolved);
    expect(close.body.severity).toBe("normal");
    for (const field of ["resource", "event", "environment"]) {
      expect(close.body[field]).toBe(open.body[field]);
    }
  });

  it("Twilio: sends a form with basic auth", async () => {
    const accountSid = `AC${"0".repeat(32)}`;
    const cfg = { accountSid, secret: "s", from: "+1 (555) 123-4567", to: "+15557654321" };
    const r = await sent(twilio, cfg);
    expect(r.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`);
    expect(r.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(r.headers.authorization).toBe(`Basic ${btoa(`${accountSid}:s`)}`);
    const form = new URLSearchParams(r.raw);
    expect(form.get("From")).toBe("+15551234567");
    expect(form.get("To")).toBe("+15557654321");
    expect(form.get("Body")).toContain("[Critical] NAS is down");

    const apiKeySid = `SK${"1".repeat(32)}`;
    const service = `MG${"2".repeat(32)}`;
    const viaKey = await sent(twilio, { ...cfg, apiKeySid, from: service });
    expect(viaKey.headers.authorization).toBe(`Basic ${btoa(`${apiKeySid}:s`)}`);
    expect(new URLSearchParams(viaKey.raw).get("MessagingServiceSid")).toBe(service);
    expect(() => twilio.parseConfig({ ...cfg, to: "5551234" })).toThrow("international");
  });

  it("Twilio: limits a message to three segments and keeps the link", () => {
    const long = { ...firing, alert: { ...firing.alert, message: "x".repeat(2000) } };
    const text = buildSmsText(long);
    expect(text.length).toBeLessThanOrEqual(459);
    expect(text.endsWith(`...\n${url}`)).toBe(true);
    const longUrl = { ...long, alert: { ...long.alert, url: `${url}?${"q".repeat(600)}` } };
    expect(buildSmsText(longUrl).length).toBeLessThanOrEqual(459);
  });

  it("Resend: uses the same key for a retry and another one for a new alert", async () => {
    const cfg = { apiKey: "re_1", from: "alerts@example.com", to: "a@example.com, b@example.com" };
    const first = await sent(resend, cfg);
    expect(first.url).toBe("https://api.resend.com/emails");
    expect(first.body).toMatchObject({
      from: "Flarehook <alerts@example.com>",
      to: ["a@example.com", "b@example.com"],
      subject: "[Critical] NAS is down",
    });
    const key = first.headers["idempotency-key"];
    expect((await sent(resend, cfg)).headers["idempotency-key"]).toBe(key);
    expect((await sent(resend, cfg, resolved)).headers["idempotency-key"]).not.toBe(key);
    expect(() => resend.parseConfig({ ...cfg, to: "nobody" })).toThrow("not an email address");
  });
});
