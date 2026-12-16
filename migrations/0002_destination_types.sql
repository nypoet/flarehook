-- Destination types are validated by the application, so new types no longer
-- need a schema change. SQLite cannot drop a CHECK constraint, so the table is
-- rebuilt with the same columns and rows.
CREATE TABLE destinations_new (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  type              TEXT    NOT NULL,
  -- AES-GCM envelope produced with CHANNEL_SECRET_KEY.
  encrypted_config  TEXT    NOT NULL,
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

INSERT INTO destinations_new (id, name, type, encrypted_config, enabled, created_at, updated_at)
  SELECT id, name, type, encrypted_config, enabled, created_at, updated_at FROM destinations;

DROP TABLE destinations;
ALTER TABLE destinations_new RENAME TO destinations;
