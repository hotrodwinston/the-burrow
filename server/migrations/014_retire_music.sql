-- Retire the former Music Assistant module. Its tables are dropped on existing
-- family databases; IF EXISTS also covers fresh installs where the module was
-- never registered.
DROP TABLE IF EXISTS music_hearts;
DROP TABLE IF EXISTS music_home_speakers;
DROP TABLE IF EXISTS music_recents;
DROP TABLE IF EXISTS music_last_room;
DROP TABLE IF EXISTS music_play_records;
