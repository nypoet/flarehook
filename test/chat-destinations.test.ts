import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { escapeMarkdown } from "../src/destinations/format";
import { googleChat } from "../src/destinations/googlechat";
import { mattermost } from "../src/destinations/mattermost";
import { nextcloudTalk, signTalkMessage } from "../src/destinations/nextcloudtalk";
import { rocketChat } from "../src/destinations/rocketchat";
import { teams } from "../src/destinations/teams";
import type { DestinationDriver, Notification } from "../src/types";
import { alert } from "./helpers";

const critical: Notification = {
  alert: alert({
    title: "NAS <down>",
    message: "@all *now*\na <b>",
    severity: "critical",
    status: "firing",
    url: "https://status.example.com/1",
  }),
  suppressedCount: 2,
};
const info: Notification = {
  alert: alert({ severity: "info", status: "info", url: undefined }),
  suppressedCount: 0,
};
const access = { accessClientId: "id.access", accessClientSecret: "s3cret" };

describe("escapeMarkdown", () => {
  it.each([
    ["*a* _b_ `c` ~d~", "\\*a\\* \\_b\\_ \\`c\\` \\~d\\~"],
    ["[x](https://e.example/a_b)", "\\[x\\](https://e.example/a_b)"],
    ["see https://e.example/a_b*c now_ok", "see https://e.example/a_b*c now\\_ok"],
    ["C:\\temp #1", "C:\\temp #1"],
    ["ok\n# title\n> quote", "ok\n\\# title\n\\> quote"],
  ])("%j", (input, expected) => {
    expect(escapeMarkdown(input)).toBe(expected);
  });
});

describe("chat destinations", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("ok", { status: 200 }));
  });
  afterEach(() => fetchSpy.mockRestore());

  async function sent<C>(driver: DestinationDriver<C>, config: unknown, n = critical) {
    await driver.send(n, driver.parseConfig(config), {} as never);
    const [url, init] = fetchSpy.mock.calls.at(-1) as unknown as [string, RequestInit];
    return {
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    };
  }

  it("Teams: posts an Adaptive Card and keeps alert text literal", async () => {
    const cfg = { webhookUrl: "https://flows.example.com/hook?sp=%2Ftriggers&sig=abc" };
    const r = await sent(teams, cfg);
    expect(r.url).toBe(cfg.webhookUrl);
    expect(r.body.type).toBe("message");
    const [attachment] = r.body.attachments;
    expect(attachment.contentType).toBe("application/vnd.microsoft.card.adaptive");
    const card = attachment.content;
    expect(card.body[0].style).toBe("attention");
    expect(card.body[1]).toMatchObject({
      type: "RichTextBlock",
      inlines: [{ text: "@all *now*" }],
    });
    expect(card.actions[0].url).toBe("https://status.example.com/1");

    const quiet = (await sent(teams, cfg, info)).body.attachments[0].content;
    expect(quiet.body[0].style).toBe("accent");
    expect(quiet.actions).toBeUndefined();
  });

  it("Teams: stays under the 28 KB limit and refuses retired webhooks", async () => {
    const tags = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`tag${i}`, "é".repeat(2000)]),
    );
    const n = { alert: alert({ message: "é\n".repeat(2000), tags }), suppressedCount: 1 };
    const { body } = await sent(teams, { webhookUrl: "https://flows.example.com/hook" }, n);
    expect(new TextEncoder().encode(JSON.stringify(body)).length).toBeLessThan(28_000);
    expect(() => teams.parseConfig({ webhookUrl: "https://x.webhook.office.com/a" })).toThrow(
      "retired",
    );
  });

  it("Google Chat: posts a card with escaped text", async () => {
    const webhookUrl = "https://chat.googleapis.com/v1/spaces/A/messages?key=k&token=t";
    const r = await sent(googleChat, { webhookUrl });
    expect(r.url).toBe(webhookUrl);
    expect(r.body.fallbackText).toBe("[Critical] NAS <down>");
    const { widgets } = r.body.cardsV2[0].card.sections[0];
    expect(widgets[0].textParagraph.text).toContain("Critical");
    expect(widgets[1].textParagraph.text).toBe("@all *now*<br>a &lt;b&gt;");
    expect(widgets.at(-1).buttonList.buttons[0].onClick.openLink.url).toBe(
      "https://status.example.com/1",
    );
  });

  it.each([
    ["Mattermost", mattermost],
    ["Rocket.Chat", rocketChat],
  ] as const)("%s: posts an attachment without mentions or Markdown", async (_name, driver) => {
    const webhookUrl = "https://chat.example.com/hooks/abc";
    const r = await sent(driver as DestinationDriver<unknown>, { webhookUrl, ...access });
    expect(r.url).toBe(webhookUrl);
    expect(r.headers["cf-access-client-id"]).toBe("id.access");
    const [attachment] = r.body.attachments;
    expect(attachment.color).toBe("#e5484d");
    if (driver === rocketChat) expect(r.body.text).toBe("Critical: NAS <down>");
    expect(JSON.stringify(attachment)).toContain("https://status.example.com/1");
    expect(attachment.text).not.toContain("@all");
    expect(attachment.text).toContain("\\*now\\*");
  });

  it("Nextcloud Talk: signs the message as the bot", async () => {
    const cfg = {
      serverUrl: "https://cloud.example.com/",
      conversation: "https://cloud.example.com/call/abc12345",
      secret: "s".repeat(64),
    };
    const r = await sent(nextcloudTalk, cfg);
    expect(r.url).toBe(
      "https://cloud.example.com/ocs/v2.php/apps/spreed/api/v1/bot/abc12345/message",
    );
    expect(r.headers["ocs-apirequest"]).toBe("true");
    const random = r.headers["x-nextcloud-talk-bot-random"] ?? "";
    expect(random).toMatch(/^[0-9a-f]{64}$/);
    expect(r.headers["x-nextcloud-talk-bot-signature"]).toBe(
      await signTalkMessage(cfg.secret, random, r.body.message),
    );
    expect(r.body.message).toContain("https://status.example.com/1");
    expect(r.body.message).not.toContain("@all");
    expect(() => nextcloudTalk.parseConfig({ ...cfg, conversation: "Bad Token!" })).toThrow(
      "conversation",
    );
  });
});
