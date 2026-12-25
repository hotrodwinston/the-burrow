-- Transient: why the last poll failed, as a short code the Memories surfaces
-- turn into words. Null when the last poll succeeded or has not run yet.
ALTER TABLE pensieve_sync ADD COLUMN problem TEXT;
