import type { DB } from '../../db.ts';

export type MapRoom = {
  id: string;
  label: string;
  floor: number;
  /** Optional legacy fields kept in the API type for old fixtures. */
  cx?: number;
  cy?: number;
};

export type MapFloor = {
  floor: number;
  name: string;
  rooms: Omit<MapRoom, 'floor'>[];
};

export type MapFloorRow = {
  floor: number;
  name: string;
  sort: number;
};

export type MapRoomRow = {
  id: string;
  label: string;
  floor: number;
  sort: number;
};

export function listFloorRows(db: DB): MapFloorRow[] {
  return db
    .query<MapFloorRow, []>(
      'SELECT floor, name, sort FROM map_floors ORDER BY sort, floor',
    )
    .all();
}

export function listRoomRows(db: DB): MapRoomRow[] {
  return db
    .query<MapRoomRow, []>(
      'SELECT id, label, floor, sort FROM map_rooms ORDER BY floor, sort, id',
    )
    .all();
}

export function listFloors(db: DB): MapFloor[] {
  const rows = db
    .query<MapRoomRow, []>(
      'SELECT id, label, floor, sort FROM map_rooms ORDER BY sort, id',
    )
    .all();
  const byFloor = new Map<number, Omit<MapRoom, 'floor'>[]>();
  for (const row of rows) {
    const list = byFloor.get(row.floor) ?? [];
    list.push({ id: row.id, label: row.label });
    byFloor.set(row.floor, list);
  }
  return listFloorRows(db).map((floor) => ({
    floor: floor.floor,
    name: floor.name,
    rooms: byFloor.get(floor.floor) ?? [],
  }));
}

export function listRooms(db: DB): MapRoom[] {
  return listFloors(db).flatMap((floor) => floor.rooms.map((room) => ({
    ...room,
    floor: floor.floor,
  })));
}

export function findFloor(db: DB, floor: number): MapFloorRow | undefined {
  return db
    .query<MapFloorRow, [number]>(
      'SELECT floor, name, sort FROM map_floors WHERE floor = ?',
    )
    .get(floor) ?? undefined;
}

export function findRoom(db: DB, id: string): MapRoom | undefined {
  const row = db
    .query<MapRoomRow, [string]>(
      'SELECT id, label, floor, sort FROM map_rooms WHERE id = ?',
    )
    .get(id);
  return row ? { id: row.id, label: row.label, floor: row.floor } : undefined;
}

export function findRoomRow(db: DB, id: string): MapRoomRow | undefined {
  return db
    .query<MapRoomRow, [string]>(
      'SELECT id, label, floor, sort FROM map_rooms WHERE id = ?',
    )
    .get(id) ?? undefined;
}

export type MapArea = {
  id: string;
  label: string;
};

// Zones a spell can apply to that are bigger than one room but smaller than
// the whole house. Ids share a namespace with room ids and must not collide.
export const AREAS = [
  { id: 'downstairs', label: 'Downstairs' },
  { id: 'upstairs', label: 'Upstairs' },
  { id: 'outside', label: 'Outside' },
] as const satisfies readonly MapArea[];

export function spellZones(
  db: DB,
): readonly { id: string; label: string; kind: 'area' | 'room' }[] {
  return [
    ...AREAS.map((area) => ({ id: area.id, label: area.label, kind: 'area' as const })),
    ...listFloors(db).flatMap((floor) => floor.rooms
      .toSorted((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id))
      .map((room) => ({ id: room.id, label: room.label, kind: 'room' as const }))),
  ];
}
