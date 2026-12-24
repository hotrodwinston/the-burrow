-- Holiday preferences: which built-in US federal holidays show on the calendar.
-- The single row stores the enabled slugs in catalog order, comma separated.
-- An empty string means every holiday is turned off. The export writes
-- `calendar/holidays.json` only when the choice differs from the default.

CREATE TABLE calendar_holiday_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled TEXT NOT NULL DEFAULT 'new-years,mlk,presidents,memorial,juneteenth,independence,labor,columbus,veterans,thanksgiving,christmas'
);
INSERT INTO calendar_holiday_settings (id) VALUES (1);
