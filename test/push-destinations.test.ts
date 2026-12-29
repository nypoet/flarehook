import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apprise } from "../src/destinations/apprise";
import { bark } from "../src/destinations/bark";
import { gotify } from "../src/destinations/gotify";
import { homeAssistantNotify } from "../src/destinations/homeassistant";
import { matrix } from "../src/destinations/matrix";
import { ntfy } from "../src/destinations/ntfy";
import { pushbullet } from "../src/destinations/pushbullet";
import { webhook } from "../src/destinations/webhook";
import type { DestinationDriver } from "../src/types";
import { alert } from "./helpers";

const critical = {
  alert: alert({
    title: "NAS <down>",
    severity: "critical",
    status: "firing",
    url: "https://status.example.com/1",
  }),
  suppressedCount: 2,
};
const info = { alert: alert({ severity: "info", status: "info" }), suppressedCount: 0 };
const access = { accessClientId: "id.access", accessClientSecret: "s3cret" };

describe("push and webhook destinations", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("{}", { status: 200 }));
  });
  afterEach(() => fetchSpy.mockRestore());

  async function sent<C>(driver: DestinationDriver<C>, config: unknown, n = critical) {
    await driver.send(n, driver.parseConfig(config), {} as never);
    const [url, init] = fetchSpy.mock.calls.at(-1) as unknown as [string, RequestInit];
    return {
      url,
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    };
  }

  it("Gotify: posts with the application token and Access headers", async () => {
    const r = await sent(gotify, {
      serverUrl: "https://gotify.example.com/",
      appToken: "app",
      ...access,
    });
    expect(r.url).toBe("https://gotify.example.com/message");
    expect(r.headers).toMatchObject({
      "x-gotify-key": "app",
      "cf-access-client-id": "id.access",
      "cf-access-client-secret": "s3cret",
    });
    expect(r.body).toMatchObject({ title: "[Critical] NAS <down>", priority: 8 });
    expect(() => gotify.parseConfig({ serverUrl: "https://x.example" })).toThrow("appToken");
  });

  it("Apprise: uses a stored configuration or URLs, never both", async () => {
    const serverUrl = "https://apprise.example.com/";
    const stored = await sent(apprise, { serverUrl, key: "homelab", tag: "phone", ...access });
    expect(stored.url).toBe("https://apprise.example.com/notify/homelab");
    expect(stored.headers["cf-access-client-id"]).toBe("id.access");
    expect(stored.body).toMatchObject({
      title: "[Critical] NAS <down>",
      type: "failure",
      format: "text",
      tag: "phone",
    });
    expect(stored.body.urls).toBeUndefined();

    const all = await sent(apprise, { serverUrl, key: "homelab" });
    expect(all.body.tag).toBe("all");

    const urls = "json://a.example.com/\n\n  json://b.example.com/ ";
    const direct = await sent(apprise, { serverUrl, urls }, info);
    expect(direct.url).toBe("https://apprise.example.com/notify");
    expect(direct.body).toMatchObject({
      type: "info",
      urls: "json://a.example.com/, json://b.example.com/",
    });

    for (const bad of [{}, { key: "k", urls }, { urls, tag: "phone" }, { key: "../add/x" }]) {
      expect(() => apprise.parseConfig({ serverUrl, ...bad })).toThrow();
    }
  });

  it("Matrix: sends escaped HTML to a room ID", async () => {
    const r = await sent(matrix, {
      homeserverUrl: "https://matrix.example.org",
      accessToken: "tok",
      room: "!abc:example.org",
    });
    expect(r.method).toBe("PUT");
    expect(r.url).toMatch(
      /^https:\/\/matrix\.example\.org\/_matrix\/client\/v3\/rooms\/!abc%3Aexample\.org\/send\/m\.room\.message\/[\w-]+$/,
    );
    expect(r.headers.authorization).toBe("Bearer tok");
    expect(r.body.msgtype).toBe("m.text");
    expect(r.body.formatted_body).toContain("NAS &lt;down&gt;");
    expect(r.body.formatted_body).not.toContain("<down>");
  });

  it("Matrix: resolves an alias first and rejects bad rooms", async () => {
    fetchSpy.mockImplementationOnce(async () => Response.json({ room_id: "!xyz:example.org" }));
    const cfg = { homeserverUrl: "https://matrix.example.org", accessToken: "tok" };
    const r = await sent(matrix, { ...cfg, room: "#alerts:example.org" });
    const lookup = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(lookup[0]).toContain("/directory/room/%23alerts%3Aexample.org");
    expect(lookup[1].method).toBe("GET");
    expect(r.url).toContain("/rooms/!xyz%3Aexample.org/");
    expect(() => matrix.parseConfig({ ...cfg, room: "alerts" })).toThrow("room must be");
  });

  it("Home Assistant: calls the notify action, with app data only for companion apps", async () => {
    const cfg = { serverUrl: "https://ha.example.com", token: "llat" };
    const phone = await sent(homeAssistantNotify, { ...cfg, service: "notify.mobile_app_phone" });
    expect(phone.url).toBe("https://ha.example.com/api/services/notify/mobile_app_phone");
    expect(phone.headers.authorization).toBe("Bearer llat");
    expect(phone.body.data).toMatchObject({ ttl: 0, priority: "high" });
    const other = await sent(homeAssistantNotify, { ...cfg, service: "family" });
    expect(other.body.data).toBeUndefined();
    expect(() => homeAssistantNotify.parseConfig({ ...cfg, service: "../../states" })).toThrow(
      "notify action",
    );
  });

  it("Bark: defaults to the public server and maps levels", async () => {
    const r = await sent(bark, { deviceKey: "key" });
    expect(r.url).toBe("https://api.day.app/push");
    expect(r.body).toMatchObject({
      device_key: "key",
      group: "Flarehook",
      level: "timeSensitive",
    });
    const bypass = await sent(bark, { deviceKey: "key", criticalBypass: true });
    expect(bypass.body.level).toBe("critical");
    expect((await sent(bark, { deviceKey: "key" }, info)).body.level).toBe("passive");
  });

  it("ntfy: sends its token and the Access headers together", async () => {
    const r = await sent(ntfy, {
      serverUrl: "https://ntfy.example.com",
      topic: "lab",
      token: "tk_1",
      ...access,
    });
    expect(r.headers).toMatchObject({
      authorization: "Bearer tk_1",
      "cf-access-client-id": "id.access",
    });
  });

  it("Pushbullet: sends a link when the alert has a URL", async () => {
    const r = await sent(pushbullet, { accessToken: "o.tok" });
    expect(r.url).toBe("https://api.pushbullet.com/v2/pushes");
    expect(r.headers["access-token"]).toBe("o.tok");
    expect(r.body).toMatchObject({ type: "link", url: "https://status.example.com/1" });
    expect((await sent(pushbullet, { accessToken: "o.tok" }, info)).body.type).toBe("note");
  });

  it("Webhook: posts the documented body with custom headers", async () => {
    const r = await sent(webhook, {
      url: "https://example.com/hook?key=1",
      headers: "Authorization: Bearer a:b\n\nX-Env: lab",
    });
    expect(r.url).toBe("https://example.com/hook?key=1");
    expect(r.headers).toMatchObject({ authorization: "Bearer a:b", "x-env": "lab" });
    expect(Object.keys(r.body)).toEqual([
      "version",
      "status",
      "severity",
      "label",
      "subject",
      "title",
      "message",
      "url",
      "source",
      "sourceInstance",
      "fingerprint",
      "tags",
      "timestamp",
      "suppressedCount",
    ]);
    expect(r.body).toMatchObject({ version: 1, suppressedCount: 2, severity: "critical" });
    const parse = (headers: string) => () =>
      webhook.parseConfig({ url: "https://x.example", headers });
    expect(parse("no colon")).toThrow("Name: value");
    expect(parse("Host: evil")).toThrow("cannot be set");
  });
});
