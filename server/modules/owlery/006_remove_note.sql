-- Remove the retired kitchen wall note board. The feature, its API, and its
-- exports are gone; this clears the two tables an older database still holds.
DROP TABLE IF EXISTS owlery_note_strokes;
DROP TABLE IF EXISTS owlery_note_sheets;
