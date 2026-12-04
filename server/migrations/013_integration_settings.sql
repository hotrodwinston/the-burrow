-- Integration endpoints and tokens the keeper types in the UI.
--
-- Values here win over the matching environment variables, so a household can
-- connect openHAB, Music Assistant or Immich without editing an env file. The
-- env keys stay the fallback (and the only path for a headless install).
CREATE TABLE IF NOT EXISTS integration_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
