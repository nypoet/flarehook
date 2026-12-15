-- Flarehook initial schema.
-- Timestamps are stored as integer Unix epoch milliseconds unless noted.

CREATE TABLE sources (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  slug          TEXT    NOT NULL UNIQUE,
  name          TEXT    NOT NULL,
  adapter_type  TEXT    NOT NULL,
  -- SHA-256 hex digest of the ingest token. The token itself is never stored.
  token_hash    TEXT    NOT NULL,
  -- Adapter-specific options, e.g. the generic mapper definition.
  config_json   TEXT    NOT NULL DEFAULT '{}',
  -- When 1, raw inbound payloads are kept in alert_logs for debugging.
  store_raw     INTEGER NOT NULL DEFAULT 0 CHECK (store_raw IN (0, 1)),
  enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE destinations (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  type              TEXT    NOT NULL
                    CHECK (type IN ('discord', 'telegram', 'ntfy', 'pushover', 'slack', 'email')),
  -- AES-GCM envelope produced with CHANNEL_SECRET_KEY.
  encrypted_config  TEXT    NOT NULL,
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE routing_rules (
  id                          INTEGER PRIMARY KEY AUTOINCREMENT,
  name                        TEXT    NOT NULL,
  -- Lower numbers are evaluated first.
  priority                    INTEGER NOT NULL DEFAULT 100,
  -- NULL matches every source.
  match_source                TEXT,
  match_min_severity          TEXT    NOT NULL DEFAULT 'info'
                              CHECK (match_min_severity IN ('info', 'warning', 'critical')),
  -- JSON object of tag key/value pairs that must all be present. '{}' matches anything.
  match_tags_json             TEXT    NOT NULL DEFAULT '{}',
  cooldown_seconds            INTEGER NOT NULL DEFAULT 300 CHECK (cooldown_seconds >= 0),
  -- Local time "HH:MM" in the configured time zone. Both NULL disables quiet hours.
  quiet_hours_start           TEXT,
  quiet_hours_end             TEXT,
  quiet_hours_action          TEXT    NOT NULL DEFAULT 'digest'
                              CHECK (quiet_hours_action IN ('drop', 'digest')),
  quiet_hours_allow_critical  INTEGER NOT NULL DEFAULT 1 CHECK (quiet_hours_allow_critical IN (0, 1)),
  stop_on_match               INTEGER NOT NULL DEFAULT 0 CHECK (stop_on_match IN (0, 1)),
  -- JSON array of destination ids.
  destination_ids_json        TEXT    NOT NULL DEFAULT '[]',
  enabled                     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL
);

CREATE INDEX idx_routing_rules_priority ON routing_rules (enabled, priority);

CREATE TABLE alert_state (
  -- SHA-256 hex digest of the readable fingerprint.
  fingerprint_hash  TEXT    PRIMARY KEY,
  fingerprint       TEXT    NOT NULL,
  source_slug       TEXT    NOT NULL,
  -- Last status that was actually delivered (or queued for digest).
  last_status       TEXT    NOT NULL CHECK (last_status IN ('firing', 'resolved', 'info')),
  last_severity     TEXT    NOT NULL CHECK (last_severity IN ('info', 'warning', 'critical')),
  last_notified_at  INTEGER NOT NULL,
  -- Notifications held back since the last delivery.
  suppressed_count  INTEGER NOT NULL DEFAULT 0,
  -- A state change held back by flap damping, delivered later by the scheduler
  -- if it is still current once the cooldown has passed.
  pending_json      TEXT,
  pending_due_at    INTEGER,
  updated_at        INTEGER NOT NULL
);

CREATE INDEX idx_alert_state_pending ON alert_state (pending_due_at) WHERE pending_due_at IS NOT NULL;
CREATE INDEX idx_alert_state_updated ON alert_state (updated_at);

CREATE TABLE alert_logs (
  id                          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint                 TEXT    NOT NULL,
  source_slug                 TEXT    NOT NULL,
  status                      TEXT    NOT NULL,
  severity                    TEXT    NOT NULL,
  title                       TEXT    NOT NULL,
  message                     TEXT    NOT NULL,
  action_taken                TEXT    NOT NULL
                              CHECK (action_taken IN ('sent', 'partial', 'failed', 'deduplicated',
                                                      'queued_digest', 'dropped', 'no_route')),
  destinations_notified_json  TEXT    NOT NULL DEFAULT '[]',
  raw_json                    TEXT,
  created_at                  INTEGER NOT NULL
);

CREATE INDEX idx_alert_logs_created ON alert_logs (created_at);
CREATE INDEX idx_alert_logs_fingerprint ON alert_logs (fingerprint);

CREATE TABLE digest_queue (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id         INTEGER NOT NULL,
  destination_id  INTEGER NOT NULL,
  alert_json      TEXT    NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX idx_digest_queue_rule ON digest_queue (rule_id, destination_id);

CREATE TABLE delivery_retries (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  destination_id  INTEGER NOT NULL,
  alert_log_id    INTEGER,
  payload_json    TEXT    NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  next_attempt_at INTEGER NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX idx_delivery_retries_next ON delivery_retries (next_attempt_at);

CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

INSERT INTO settings (key, value) VALUES
  ('timezone', 'UTC'),
  ('log_retention_days', '30');
