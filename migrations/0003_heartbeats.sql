-- Check-in state of heartbeat sources. A source without a row has not checked
-- in since it was created or last enabled, and is not watched yet.
CREATE TABLE heartbeats (
  source_id     INTEGER PRIMARY KEY,
  last_seen_at  INTEGER NOT NULL,
  -- Silence is counted from here when it is later than last_seen_at. Moved
  -- forward after Flarehook itself was not running.
  watched_from  INTEGER NOT NULL,
  -- last_seen_at at the time the source was reported offline, else NULL.
  down_since    INTEGER,
  -- When the offline alert or its latest reminder was sent.
  reminded_at   INTEGER
);
