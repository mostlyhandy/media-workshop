-- AppSettings is the sole settings payload and is stored as one typed JSON
-- document. The nullable description column belonged to the retired flat-key
-- seed catalog and has no writer or reader in the current architecture.
CREATE TABLE settings_reconciled (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT INTO settings_reconciled (key, value, updated_at)
SELECT key, value, updated_at
FROM settings;

DROP TABLE settings;
ALTER TABLE settings_reconciled RENAME TO settings;
