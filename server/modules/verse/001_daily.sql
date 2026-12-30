-- Today's Verse: one cached verse per house day, read from bible.com's Verse of
-- the Day. A cache only; the export leaves it out and the next 5am read fills it.
CREATE TABLE IF NOT EXISTS daily_verses (
  day TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  text TEXT NOT NULL,
  version TEXT,
  fetched_at TEXT NOT NULL
);
