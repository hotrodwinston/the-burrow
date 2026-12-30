-- @no-transaction
--
-- Public-link calendars (up to six), stored as their own durable rows beside
-- the two built-in feeds. The mirror table's old id CHECK only allowed
-- 'family' and 'work', and SQLite cannot widen a CHECK in place, so the table
-- is rebuilt with enforcement paused and validation left to TypeScript.
--
-- The links live in calendar_public_feeds and stay out of the export like
-- integration_settings: a public iCal address can carry a private token.

PRAGMA foreign_keys = OFF;

BEGIN IMMEDIATE;

CREATE TABLE calendar_feeds_new (
  id TEXT PRIMARY KEY,
  person_id TEXT REFERENCES users(id),
  label TEXT NOT NULL,
  account_email TEXT,
  state TEXT NOT NULL
    CHECK (state IN ('not_connected', 'connected', 'disconnected', 'paused')),
  last_synced_at TEXT,
  last_error TEXT,
  paused_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  updated_at TEXT NOT NULL
);

INSERT INTO calendar_feeds_new
  (id, person_id, label, account_email, state, last_synced_at,
   last_error, paused_at, attempts, next_attempt_at, updated_at)
SELECT
  id, person_id, label, account_email, state, last_synced_at,
  last_error, paused_at, attempts, next_attempt_at, updated_at
FROM calendar_feeds;

DROP TABLE calendar_feeds;
ALTER TABLE calendar_feeds_new RENAME TO calendar_feeds;

CREATE TABLE calendar_public_feeds (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at TEXT NOT NULL
);

COMMIT;

PRAGMA foreign_keys = ON;
