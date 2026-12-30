-- A successful sync can still have something worth telling the Keeper: an
-- unknown time zone falls back to the house zone. Kept apart from last_error,
-- which means the sync failed.
ALTER TABLE calendar_feeds ADD COLUMN note TEXT;
