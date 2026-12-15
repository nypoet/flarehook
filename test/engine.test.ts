import { describe, expect, it } from "vitest";
import { decide, effectiveSeverity } from "../src/engine/deduplicate";
import { inWindow, minutesInZone, route } from "../src/engine/router";
import type { AlertStateRow } from "../src/types";
import { alert, ruleRow } from "./helpers";

const NOW = Date.parse("2026-12-14T12:00:00Z");

function state(overrides: Partial<AlertStateRow> = {}): AlertStateRow {
  return {
    fingerprint_hash: "h",
    fingerprint: "f",
    source_slug: "test-source",
    last_status: "firing",
    last_severity: "warning",
    last_notified_at: NOW - 60_000,
    suppressed_count: 0,
    pending_json: null,
    pending_due_at: null,
    updated_at: NOW - 60_000,
    ...overrides,
  };
}

describe("decide", () => {
  it("notifies a new firing alert", () => {
    expect(decide(null, alert(), NOW, 300)).toEqual({ kind: "notify", suppressedCount: 0 });
  });

  it("does not notify a recovery with no known incident", () => {
    expect(decide(null, alert({ status: "resolved" }), NOW, 300)).toMatchObject({
      kind: "suppress",
      reason: "no-incident",
    });
  });

  it("suppresses repeats inside the cooldown", () => {
    expect(decide(state(), alert(), NOW, 300)).toMatchObject({
      kind: "suppress",
      reason: "repeat",
    });
  });

  it("re-notifies after the cooldown with the suppressed count", () => {
    const s = state({ last_notified_at: NOW - 301_000, suppressed_count: 4 });
    expect(decide(s, alert(), NOW, 300)).toEqual({ kind: "notify", suppressedCount: 4 });
  });

  it("always notifies an escalation", () => {
    expect(decide(state(), alert({ severity: "critical" }), NOW, 300).kind).toBe("notify");
  });

  it("always notifies a recovery from a delivered incident", () => {
    const s = state({ last_notified_at: NOW - 1000, suppressed_count: 3 });
    expect(decide(s, alert({ status: "resolved" }), NOW, 300)).toEqual({
      kind: "notify",
      suppressedCount: 3,
    });
  });

  it("holds a re-fire that follows a recent recovery", () => {
    const s = state({ last_status: "resolved" });
    expect(decide(s, alert(), NOW, 300)).toEqual({
      kind: "suppress",
      reason: "flap",
      hold: { dueAt: s.last_notified_at + 300_000 },
    });
  });

  it("delivers a firing alert that follows an info notification", () => {
    const s = state({ last_status: "info" });
    expect(decide(s, alert(), NOW, 300).kind).toBe("notify");
  });

  it("cancels a held re-fire when the recovery arrives", () => {
    const s = state({ last_status: "resolved", pending_json: "{}" });
    expect(decide(s, alert({ status: "resolved" }), NOW, 300)).toMatchObject({
      kind: "suppress",
      reason: "flap",
      clearPending: true,
    });
  });

  it("recoveries inherit the incident severity", () => {
    const s = state({ last_severity: "critical" });
    expect(effectiveSeverity(alert({ status: "resolved", severity: "info" }), s)).toBe("critical");
    expect(effectiveSeverity(alert({ severity: "info" }), s)).toBe("info");
    const warning = state({ last_severity: "warning" });
    expect(effectiveSeverity(alert({ status: "resolved", severity: "critical" }), warning)).toBe(
      "warning",
    );
  });
});

describe("route", () => {
  const at = new Date(NOW);

  it("matches on source, severity and tags", () => {
    const rules = [
      ruleRow({ id: 1, match_source: "other" }),
      ruleRow({ id: 2, match_min_severity: "critical" }),
      ruleRow({ id: 3, match_tags_json: '{"env":"prod"}', destination_ids_json: "[3]" }),
      ruleRow({ id: 4, destination_ids_json: "[4]" }),
    ];
    const r = route(alert({ tags: { env: "prod" } }), rules, "UTC", at);
    expect(r.matched.map((x) => x.id)).toEqual([3, 4]);
    expect(r.deliver.sort()).toEqual([3, 4]);
  });

  it("stops at stop_on_match and uses the shortest cooldown", () => {
    const rules = [
      ruleRow({ id: 1, cooldown_seconds: 600, destination_ids_json: "[1, 2]" }),
      ruleRow({ id: 2, cooldown_seconds: 60, stop_on_match: 1, destination_ids_json: "[2]" }),
      ruleRow({ id: 3, destination_ids_json: "[9]" }),
    ];
    const r = route(alert(), rules, "UTC", at);
    expect(r.matched.map((x) => x.id)).toEqual([1, 2]);
    expect(r.cooldownSeconds).toBe(60);
    expect(r.deliver.sort()).toEqual([1, 2]);
  });

  it("queues for digest during quiet hours", () => {
    const rules = [ruleRow({ id: 7, quiet_hours_start: "11:00", quiet_hours_end: "13:00" })];
    const r = route(alert(), rules, "UTC", at);
    expect(r.deliver).toEqual([]);
    expect([...r.digest]).toEqual([[1, 7]]);
  });

  it("lets critical alerts through quiet hours when allowed", () => {
    const rules = [ruleRow({ quiet_hours_start: "11:00", quiet_hours_end: "13:00" })];
    expect(route(alert({ severity: "critical" }), rules, "UTC", at).deliver).toEqual([1]);
    const strict = [
      ruleRow({ ...rules[0], quiet_hours_allow_critical: 0, quiet_hours_action: "drop" }),
    ];
    const r = route(alert({ severity: "critical" }), strict, "UTC", at);
    expect(r.deliver).toEqual([]);
    expect(r.dropped).toBe(true);
  });

  it("prefers immediate delivery over digest for the same destination", () => {
    const rules = [
      ruleRow({ id: 1, quiet_hours_start: "11:00", quiet_hours_end: "13:00" }),
      ruleRow({ id: 2 }),
    ];
    const r = route(alert(), rules, "UTC", at);
    expect(r.deliver).toEqual([1]);
    expect(r.digest.size).toBe(0);
  });

  it("evaluates quiet hours in the configured time zone", () => {
    // 12:00 UTC is 07:00 in New York.
    const rules = [ruleRow({ quiet_hours_start: "22:00", quiet_hours_end: "08:00" })];
    expect(route(alert(), rules, "America/New_York", at).deliver).toEqual([]);
    expect(route(alert(), rules, "UTC", at).deliver).toEqual([1]);
  });
});

describe("quiet hour helpers", () => {
  it("handles windows that cross midnight", () => {
    expect(inWindow(23 * 60, "22:00", "07:00")).toBe(true);
    expect(inWindow(6 * 60 + 59, "22:00", "07:00")).toBe(true);
    expect(inWindow(7 * 60, "22:00", "07:00")).toBe(false);
    expect(inWindow(12 * 60, "22:00", "22:00")).toBe(false);
  });

  it("converts to local minutes", () => {
    expect(minutesInZone(new Date(NOW), "Asia/Kolkata")).toBe(17 * 60 + 30);
  });
});
