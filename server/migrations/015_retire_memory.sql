-- Retire the former Memory (scriptorium) module. Its tables are dropped on
-- existing family databases; IF EXISTS also covers fresh installs where the
-- module was never registered. Child tables go first so this stays safe with
-- foreign key enforcement enabled on an existing family DB.
DROP TABLE IF EXISTS scriptorium_undo_options;
DROP TABLE IF EXISTS scriptorium_undo_state;
DROP TABLE IF EXISTS scriptorium_undo;
DROP TABLE IF EXISTS scriptorium_answers;
DROP TABLE IF EXISTS scriptorium_actions;
DROP TABLE IF EXISTS scriptorium_finished_days;
DROP TABLE IF EXISTS scriptorium_card_state;
DROP TABLE IF EXISTS scriptorium_cards;
DROP TABLE IF EXISTS scriptorium_pile_saves;
DROP TABLE IF EXISTS scriptorium_meaning_drafts;
DROP TABLE IF EXISTS scriptorium_note_media;
DROP TABLE IF EXISTS scriptorium_notes;
DROP TABLE IF EXISTS scriptorium_verses;
DROP TABLE IF EXISTS scriptorium_person_limits;
DROP TABLE IF EXISTS scriptorium_deck_members;
DROP TABLE IF EXISTS scriptorium_deck_options;
DROP TABLE IF EXISTS scriptorium_decks;
DROP TABLE IF EXISTS scriptorium_params;
DROP TABLE IF EXISTS scriptorium_switch;
DROP TABLE IF EXISTS guided_events;
DROP TABLE IF EXISTS guided_barriers;
DROP TABLE IF EXISTS guided_sessions;
DROP TABLE IF EXISTS guided_days;
DROP TABLE IF EXISTS guided_passages;
DROP TABLE IF EXISTS reviews;
DROP TABLE IF EXISTS review_state;
DROP TABLE IF EXISTS verse_state;
DROP TABLE IF EXISTS cards;
DROP TABLE IF EXISTS notes;
DROP TABLE IF EXISTS notes_new;
DROP TABLE IF EXISTS deck_members;
DROP TABLE IF EXISTS decks;
DROP TABLE IF EXISTS draft_sets;
DROP TABLE IF EXISTS anki_switch;
DROP TABLE IF EXISTS anki_deleted_notes;
DROP TABLE IF EXISTS anki_publication;
DROP TABLE IF EXISTS ai_settings;
DROP TABLE IF EXISTS scheduler_prefs;
DROP TABLE IF EXISTS scheduler_params;
DELETE FROM module_grants WHERE module_id = 'scriptorium';
