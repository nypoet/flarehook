import { describe, expect, it } from "vitest";
import { buildDiscordPayload, discord } from "../src/destinations/discord";
import { buildEmailHtml, email } from "../src/destinations/email";
import { buildNtfyPayload, ntfy } from "../src/destinations/ntfy";
import { buildPushoverPayload, pushover } from "../src/destinations/pushover";
import { buildSlackPayload } from "../src/destinations/slack";
import {
  buildTelegramText,
  escapeMarkdownV2,
  escapeWithin,
  TELEGRAM_MAX_LENGTH,
  telegram,
} from "../src/destinations/telegram";
import { decryptJson, encryptJson } from "../src/lib/crypto";
import { alert } from "./helpers";

const firing = {
  alert: alert({ severity: "critical", tags: { host: "nas" } }),
  suppressedCount: 0,
};
const resolved = { alert: alert({ status: "resolved" }), suppressedCount: 3 };

describe("discord", () => {
  it("builds a colored embed", () => {
    const p = buildDiscordPayload(firing, { webhookUrl: "https://x" });
    expect(p.embeds[0]?.color).toBe(0xe5484d);
    expect(p.embeds[0]?.fields).toContainEqual({ name: "host", value: "nas", inline: true });
    expect(p.allowed_mentions).toEqual({ parse: [] });
  });

  it("notes suppressed repeats on recovery", () => {
    const p = buildDiscordPayload(resolved, { webhookUrl: "https://x" });
    expect(p.embeds[0]?.color).toBe(0x30a46c);
    expect(p.embeds[0]?.description).toContain("3 repeat notifications suppressed");
  });

  it("validates config", () => {
    expect(() => discord.parseConfig({ webhookUrl: "ftp://x" })).toThrow();
  });
});

describe("telegram", () => {
  it("escapes MarkdownV2", () => {
    expect(escapeMarkdownV2("a_b*c.d!(e)")).toBe("a\\_b\\*c\\.d\\!\\(e\\)");
  });

  it("formats the message", () => {
    const text = buildTelegramText({ alert: alert({ title: "Disk 95%." }), suppressedCount: 0 });
    expect(text).toContain("*Disk 95%\\.*");
    expect(text).toContain("Warning");
  });

  it("stays under the 4096 character limit for long messages", () => {
    const text = buildTelegramText({
      alert: alert({ message: ".".repeat(10_000), title: "t".repeat(256) }),
      suppressedCount: 0,
    });
    expect(text.length).toBeLessThan(4096);
  });

  it("validates the bot token", () => {
    expect(() => telegram.parseConfig({ botToken: "bad", chatId: "1" })).toThrow();
    expect(telegram.parseConfig({ botToken: "123:abc_DEF", chatId: -100 })).toMatchObject({
      chatId: "-100",
    });
  });
});

describe("ntfy", () => {
  it("maps severity to priority", () => {
    const cfg = ntfy.parseConfig({ topic: "homelab" });
    expect(cfg.serverUrl).toBe("https://ntfy.sh");
    expect(buildNtfyPayload(firing, cfg)).toMatchObject({ priority: 5, tags: ["rotating_light"] });
    expect(buildNtfyPayload(resolved, cfg)).toMatchObject({ priority: 3 });
  });
});

describe("pushover", () => {
  it("uses emergency priority only when enabled", () => {
    const cfg = pushover.parseConfig({ appToken: "a", userKey: "u" });
    expect(buildPushoverPayload(firing, cfg).priority).toBe(1);
    const urgent = buildPushoverPayload(firing, { ...cfg, emergencyForCritical: true });
    expect(urgent).toMatchObject({ priority: 2, retry: 60, expire: 3600 });
  });
});

describe("slack", () => {
  it("escapes control characters", () => {
    const p = buildSlackPayload({ alert: alert({ title: "<b>&" }), suppressedCount: 0 });
    expect(JSON.stringify(p)).toContain("&lt;b&gt;&amp;");
    expect(p.attachments[0]?.color).toBe("#f5a524");
  });
});

describe("email", () => {
  it("escapes HTML and validates addresses", () => {
    expect(buildEmailHtml({ alert: alert({ message: "<script>" }), suppressedCount: 0 })).toContain(
      "&lt;script&gt;",
    );
    expect(() => email.parseConfig({ to: "not-an-address" })).toThrow();
  });
});

describe("config encryption", () => {
  it("round-trips and rejects the wrong key", async () => {
    const one = "key-one-".padEnd(40, "1");
    const env = await encryptJson({ webhookUrl: "https://x" }, one);
    expect(env.startsWith("v1.")).toBe(true);
    await expect(decryptJson(env, one)).resolves.toEqual({ webhookUrl: "https://x" });
    await expect(decryptJson(env, "key-two-".padEnd(40, "2"))).rejects.toThrow();
  });
});

describe("Telegram message length", () => {
  it("keeps the whole message within the limit without splitting escapes", () => {
    const long = "a.b_c\\".repeat(2000);
    const build = (count: number) =>
      buildTelegramText({
        alert: alert({
          title: long,
          message: long,
          tags: Object.fromEntries(
            Array.from({ length: count }, (_, i) => [`tag_${i}`, "x".repeat(500)]),
          ),
          url: `https://example.com/${"p".repeat(1000)}`,
        }),
        suppressedCount: 3,
      });
    const some = build(5);
    expect(some.length).toBeLessThanOrEqual(TELEGRAM_MAX_LENGTH);
    expect(some).toContain("tag\\_4");
    // Too many long tags are left out rather than exceeding the limit.
    const many = build(15);
    expect(many.length).toBeLessThanOrEqual(TELEGRAM_MAX_LENGTH);
    expect(many).not.toContain("tag\\_0");

    for (let max = 0; max < 12; max++) {
      const out = escapeWithin("\\b.c", max);
      expect(out.length).toBeLessThanOrEqual(max);
      // Every backslash must escape a following character.
      expect(/(^|[^\\])(\\\\)*\\$/.test(out.replace(/…$/, ""))).toBe(false);
    }
  });
});
