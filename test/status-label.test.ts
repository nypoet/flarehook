import { describe, expect, it } from "vitest";
import { buildDiscordPayload } from "../src/destinations/discord";
import { statusLabel } from "../src/destinations/format";
import { alert } from "./helpers";

describe("statusLabel", () => {
  it.each([
    ["info", "warning", "Warning"],
    ["info", "critical", "Critical"],
    ["info", "info", "Info"],
    ["firing", "info", "Info"],
    ["firing", "critical", "Critical"],
    ["resolved", "critical", "Resolved"],
  ] as const)("%s with severity %s is %s", (status, severity, label) => {
    const a = alert({ status, severity });
    expect(statusLabel(a)).toBe(label);
    const { embeds } = buildDiscordPayload({ alert: a, suppressedCount: 0 }, { webhookUrl: "" });
    expect(embeds[0]?.fields[0]).toMatchObject({ name: "Status", value: label });
  });
});
