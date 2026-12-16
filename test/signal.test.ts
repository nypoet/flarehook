import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSignalPayload, parseRecipients, signal } from "../src/destinations/signal";
import { DeliveryError } from "../src/types";
import { alert } from "./helpers";

const base = {
  serverUrl: "https://signal.example.com/",
  number: "+1 (555) 123-4567",
  recipients: "+15557654321, group.YWJjMTIz=",
};

describe("signal", () => {
  afterEach(() => vi.restoreAllMocks());

  it("parses numbers, group IDs and the server URL", () => {
    const cfg = signal.parseConfig(base);
    expect(cfg).toEqual({
      serverUrl: "https://signal.example.com",
      number: "+15551234567",
      recipients: ["+15557654321", "group.YWJjMTIz="],
      username: undefined,
      password: undefined,
      accessClientId: undefined,
      accessClientSecret: undefined,
    });
    expect(parseRecipients(["+15557654321", "+15557654321"])).toEqual(["+15557654321"]);
  });

  it("rejects invalid settings", () => {
    expect(() => signal.parseConfig({ ...base, number: "5551234567" })).toThrow(
      "international format",
    );
    expect(() => signal.parseConfig({ ...base, recipients: "" })).toThrow("recipients is required");
    expect(() => signal.parseConfig({ ...base, recipients: "bob" })).toThrow('"bob"');
    expect(() => signal.parseConfig({ ...base, accessClientId: "id" })).toThrow("together");
  });

  it("builds the message with the subject first", () => {
    const cfg = signal.parseConfig(base);
    const p = buildSignalPayload(
      { alert: alert({ title: "NAS is down", severity: "critical" }), suppressedCount: 0 },
      cfg,
    );
    expect(p.message.startsWith("[Critical] NAS is down\n\n")).toBe(true);
    expect(p).toMatchObject({ number: "+15551234567", recipients: cfg.recipients });
  });

  it("posts to /v2/send with basic auth and Access service token headers", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"timestamp":"1"}', { status: 201 }));
    const cfg = signal.parseConfig({
      ...base,
      username: "u",
      password: "p",
      accessClientId: "id.access",
      accessClientSecret: "secret",
    });
    await signal.send({ alert: alert(), suppressedCount: 0 }, cfg, {} as never);

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://signal.example.com/v2/send");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Basic ${btoa("u:p")}`);
    expect(headers["cf-access-client-id"]).toBe("id.access");
    expect(headers["cf-access-client-secret"]).toBe("secret");
  });

  it("reports server errors as retryable", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("busy", { status: 503 }));
    const err = await signal
      .send({ alert: alert(), suppressedCount: 0 }, signal.parseConfig(base), {} as never)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeliveryError);
    expect((err as DeliveryError).retryable).toBe(true);
  });
});

describe("delivery redirects", () => {
  afterEach(() => vi.restoreAllMocks());

  it("fails instead of following a redirect to a login page", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login?kid=x" },
      }),
    );
    const err = await signal
      .send({ alert: alert(), suppressedCount: 0 }, signal.parseConfig(base), {} as never)
      .catch((e: unknown) => e);
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init?.redirect).toBe("manual");
    expect(err).toBeInstanceOf(DeliveryError);
    expect((err as DeliveryError).message).toContain(
      "redirected the request to https://team.cloudflareaccess.com/cdn-cgi/access/login.",
    );
    expect((err as DeliveryError).retryable).toBe(false);
  });
});
