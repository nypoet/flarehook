import type { AdapterContext, RoutingRuleRow, SourceRow, UnifiedAlert } from "../src/types";

export function sourceRow(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    id: 1,
    slug: "test-source",
    name: "Test source",
    adapter_type: "generic",
    token_hash: "",
    config_json: "{}",
    store_raw: 0,
    enabled: 1,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

export function adapterCtx(overrides: Partial<SourceRow> = {}): AdapterContext {
  return {
    source: sourceRow(overrides),
    headers: new Headers(),
    now: new Date("2026-12-14T12:00:00Z"),
  };
}

export function ruleRow(overrides: Partial<RoutingRuleRow> = {}): RoutingRuleRow {
  return {
    id: 1,
    name: "Default",
    priority: 100,
    match_source: null,
    match_min_severity: "info",
    match_tags_json: "{}",
    cooldown_seconds: 300,
    quiet_hours_start: null,
    quiet_hours_end: null,
    quiet_hours_action: "digest",
    quiet_hours_allow_critical: 1,
    stop_on_match: 0,
    destination_ids_json: "[1]",
    enabled: 1,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

export function alert(overrides: Partial<UnifiedAlert> = {}): UnifiedAlert {
  return {
    source: "generic",
    sourceInstance: "test-source",
    fingerprint: "generic:test-source:thing",
    status: "firing",
    severity: "warning",
    title: "Something happened",
    message: "Details here",
    tags: {},
    timestamp: "2026-12-14T12:00:00.000Z",
    raw: {},
    ...overrides,
  };
}
