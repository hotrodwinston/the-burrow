CREATE TABLE map_floors (
  floor INTEGER PRIMARY KEY,
  name  TEXT NOT NULL,
  sort  INTEGER NOT NULL
);

CREATE TABLE map_rooms (
  id    TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  floor INTEGER NOT NULL REFERENCES map_floors(floor) ON UPDATE CASCADE ON DELETE RESTRICT,
  sort  INTEGER NOT NULL
);

CREATE INDEX map_rooms_floor_sort ON map_rooms(floor, sort);

INSERT INTO map_floors (floor, name, sort) VALUES
  (1, 'Ground floor', 0),
  (2, 'Upstairs', 1);

INSERT INTO map_rooms (id, label, floor, sort) VALUES
  ('kitchen', 'Kitchen', 1, 0),
  ('living', 'Living Room', 1, 1),
  ('dining', 'Dining Room', 1, 2),
  ('entry', 'Entry', 1, 3),
  ('study', 'Study', 1, 4),
  ('pantry', 'Pantry', 1, 5),
  ('guest-bath', 'Guest Bath', 1, 6),
  ('porch', 'Front Porch', 1, 7),
  ('garage', 'Garage', 1, 8),
  ('stairs1', 'Stairs', 1, 9),
  ('hallway', 'Upstairs Hall', 2, 10),
  ('master', 'Primary Bedroom', 2, 11),
  ('master-bath', 'Primary Bath', 2, 12),
  ('kids-1', 'Kids Room 1', 2, 13),
  ('kids-2', 'Kids Room 2', 2, 14),
  ('bath', 'Family Bath', 2, 15),
  ('laundry', 'Laundry', 2, 16),
  ('playroom', 'Playroom', 2, 17),
  ('stairs2', 'Stairs', 2, 18);
