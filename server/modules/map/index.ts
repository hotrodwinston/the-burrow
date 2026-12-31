import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit } from '../../audit.ts';
import { agentPerson, isAdmin } from '../../actor.ts';
import type { Actor } from '../../auth.ts';
import type { DB } from '../../db.ts';
import { badRequest, forbidden, json, notFound } from '../../lib/http.ts';
import { now } from '../../lib/ids.ts';
import { inNets, wallNets } from '../../lib/nets.ts';
import { exactKeys, fileText, jsonArray, validIso } from '../../lib/restore.ts';
import type {
  BurrowModule,
  Ctx,
  ExportFile,
  PanelApiCtx,
  ViewCtx,
} from '../../module.ts';
import {
  configureHomeAssistant,
  resetSharedHomeAssistant,
  type HomeAssistantClient,
  type HACommandRefusal,
  type HACommandResult,
  type HAState,
} from '../../ha.ts';
import {
  currentMapHomeAssistant as currentHomeAssistant,
  demoMapEntities,
  demoMapSpells,
  isMapDemo,
  sharedMapHomeAssistant as homeAssistant,
} from '../../demo/index.ts';
import { firstPanelAnswer, withLaneFields } from '../../lib/lane-seams.ts';
import { saveIntegrationSettings } from '../../integrations.ts';
import { OPENHAB_RULE_UID, openHabItemMap } from '../../openhab.ts';
import {
  openHabActionTargets,
  type OpenHabActionTargetRule,
} from '../../openhab-model.ts';
import * as timerStart from './timer-start.ts';
import * as weather from './weather.ts';
import { houseControlRoutes } from './controls.ts';
import { dinnerControl, dinnerRoute, isDinnerScript } from './dinner.ts';
import {
  authorizeDeviceCommand,
  authorizeUnknownDeviceCommand,
  type DeviceControlIdentity,
} from './ownership.ts';
import { roomsWithSomeone } from './presence.ts';
import {
  AREAS,
  findFloor,
  findRoom,
  findRoomRow,
  listFloorRows,
  listFloors,
  listRoomRows,
  listRooms,
  spellZones,
  type MapFloorRow,
  type MapRoomRow,
} from './rooms.ts';
import {
  houseDisplayName,
  mapSeedAreas,
  seedMapEntities,
} from './seed.ts';

const MAP_EXPORT_VERSION = 'rooms-v1';
const LEGACY_MAP_LAYOUT_VERSIONS = [
  'house-plan-1067-v1',
  'house-plan-1067-v2',
  'house-plan-1067-v3',
] as const;

const MOTION_RECENT_MS = 30_000;
const DOG_RESTING_MS = 20 * 60 * 1_000;
export const DOG_SENSOR_ROOMS = {
  dining: 'dining',
  dining2: 'dining',
  front_door: 'entry',
  backyard: null,
  stairs: 'stairs1',
  hallway_1: 'hallway',
  hallway_2: 'hallway',
  littles_room: 'kids-1',
  kids_room_1: 'kids-1',
  kids_room_2: 'kids-2',
  kitchen: 'kitchen',
  playroom: 'playroom',
  study: 'study',
} as const satisfies Record<string, string | null>;
const PANEL_ACTOR = {
  kind: 'agent',
  id: 'panel',
  name: 'Kitchen panel',
  scopes: [],
} as const satisfies Actor;

type MapKind = 'light' | 'switch' | 'media' | 'camera' | 'door' | 'motion' | 'temp';
type MapEntityRow = {
  entity_id: string;
  room: string | null;
  floor: number | null;
  x: number | null;
  y: number | null;
  kind: MapKind;
  display_name: string;
  hidden: number;
  placed_by: string | null;
  updated_at: string;
  hero: number;
  room_x: number | null;
  room_y: number | null;
  named_by: string | null;
  drive_by: 'adults' | 'all';
};
type MapMappingEntity = Omit<MapEntityRow, 'hidden'> & {
  hidden: boolean;
  remote_capable: boolean;
};
type MapDevice = ReturnType<typeof mapDevice>;
type MapCommandResult =
  | { ok: true; entity?: MapDevice }
  | HACommandRefusal;
type MapRefreshReport = {
  inserted: number;
  existing: number;
  renamed: number;
  missing: string[];
};
type MapSpellDomain = 'scene' | 'script' | 'automation';
type MapSpellVerb = 'scene.turn_on' | 'script.turn_on' | 'automation.trigger';
type MapSpellRow = {
  id: number;
  entity_id: string;
  display_name: string;
  glyph: string;
  sort: number;
  cast_by: 'adults' | 'all';
  zone: string | null;
};
type MapSpellCandidate = {
  entity_id: string;
  display_name: string;
  domain: MapSpellDomain;
};
type MapDogSightingRow = {
  room: string;
  at: string;
};
type MapMappingChange = Partial<
  Pick<
    MapMappingEntity,
    | 'room'
    | 'floor'
    | 'x'
    | 'y'
    | 'hidden'
    | 'display_name'
    | 'hero'
    | 'room_x'
    | 'room_y'
    | 'drive_by'
  >
>;

// `server/ha.ts` owns the shared Home Assistant instance.
export { configureHomeAssistant as configureMapHomeAssistant };

function warmHomeAssistant(): void {
  void homeAssistant().catch(() => {
    // The synchronous panel payload remains available while HA reconnects.
  });
}

function mine(ctx: Ctx): string {
  if (ctx.actor.kind === 'user') return ctx.actor.user.id;
  // ISC-532. This took `?user=` at face value. The `isAdmin` calls elsewhere in
  // this module are a separate Keeper-controls FLAG on the payload, never a
  // widening of WHOSE state is read — so there is nothing here for the agent
  // lane to mirror, and a bound token acts strictly as its own person.
  return agentPerson(ctx.db, ctx.actor, ctx.url.searchParams.get('user'));
}

function mapEntities(db: DB, visibleOnly = false): MapEntityRow[] {
  const rows = db
    .query<MapEntityRow, []>(
      `SELECT entity_id, room, floor, x, y, kind, display_name,
              hidden, placed_by, updated_at, hero, room_x, room_y, named_by,
              drive_by
         FROM map_entities
        ${visibleOnly
          ? 'WHERE hidden = 0 AND room IS NOT NULL AND floor IS NOT NULL'
          : ''}
        ORDER BY floor, room, display_name, entity_id`,
    )
    .all();
  if (rows.length === 0 && demoRowsOpen(db, 'entities')) {
    return demoMapEntities(visibleOnly) as MapEntityRow[];
  }
  return rows;
}

type DemoKind = 'entities' | 'spells';

/** A demo fallback is only used until a Keeper (or restore) owns the table. */
function demoRowsOpen(db: DB, kind: DemoKind): boolean {
  if (!isMapDemo()) return false;
  return !db.query<{ one: number }, [string]>(
    'SELECT 1 AS one FROM map_meta WHERE key = ?',
  ).get(`demo.${kind}`);
}

function claimDemo(db: DB, kind: DemoKind): void {
  db.query('INSERT OR IGNORE INTO map_meta (key) VALUES (?)').run(`demo.${kind}`);
}

const SPELL_ENTITY_ID = /^(scene|script|automation)\.[a-z0-9_]+$/;

// The closed registry of zones a spell may claim, in the order the strip
// groups them: areas first, then rooms by floor then label. The whole house
// is not a zone — it is the absence of one (zone NULL), pinned above these.
function spellZone(db: DB, value: unknown): string | null {
  if (value === null) return null;
  const ids = new Set(spellZones(db).map((zone) => zone.id));
  if (typeof value === 'string' && ids.has(value)) return value;
  throw badRequest('that is not a room or area of this house');
}

function mapSpells(db: DB): MapSpellRow[] {
  const rows = db
    .query<MapSpellRow, []>(
      `SELECT id, entity_id, display_name, glyph, sort, cast_by, zone
         FROM map_spells
        ORDER BY sort, id`,
    )
    .all();
  if (rows.length === 0 && demoRowsOpen(db, 'spells')) {
    return demoMapSpells();
  }
  return rows;
}

/** Demo rows become real rows inside the caller's transaction. */
function materializeDemoSpells(db: DB): void {
  if (!isMapDemo()) return;
  if (db.query<{ one: number }, []>('SELECT 1 AS one FROM map_spells LIMIT 1').get()) {
    claimDemo(db, 'spells');
    return;
  }
  if (!demoRowsOpen(db, 'spells')) return;
  const insert = db.query(
    `INSERT INTO map_spells
       (id, entity_id, display_name, glyph, sort, cast_by, zone)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  demoMapSpells().forEach((spell, sort) => {
    insert.run(spell.id, spell.entity_id, spell.display_name, spell.glyph, sort, spell.cast_by, spell.zone);
  });
  claimDemo(db, 'spells');
}

function materializeDemoEntities(db: DB): void {
  if (!isMapDemo()) return;
  if (db.query<{ one: number }, []>('SELECT 1 AS one FROM map_entities LIMIT 1').get()) {
    claimDemo(db, 'entities');
    return;
  }
  if (!demoRowsOpen(db, 'entities')) return;
  const insert = db.query(
    `INSERT INTO map_entities
       (entity_id, room, floor, x, y, kind, display_name, hidden,
        placed_by, updated_at, hero, room_x, room_y, named_by, drive_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const row of demoMapEntities(false)) {
    insert.run(
      row.entity_id,
      row.room,
      row.floor,
      row.x,
      row.y,
      row.kind,
      row.display_name,
      row.hidden,
      row.placed_by,
      row.updated_at,
      row.hero,
      row.room_x,
      row.room_y,
      row.named_by,
      row.drive_by,
    );
  }
  claimDemo(db, 'entities');
}

function visibleMapSpells(db: DB, includeAdults: boolean): MapSpellRow[] {
  return mapSpells(db).filter((spell) => !isDinnerScript(spell.entity_id)
    && (includeAdults || spell.cast_by === 'all'));
}

function spellCandidates(
  client: HomeAssistantClient | undefined,
): MapSpellCandidate[] {
  if (!client) return [];
  return client
    .getStates()
    .flatMap((candidate) => {
      const match = SPELL_ENTITY_ID.exec(candidate.entity_id);
      if (!match || isDinnerScript(candidate.entity_id)) return [];
      return [{
        entity_id: candidate.entity_id,
        display_name: houseDisplayName(candidate),
        domain: match[1] as MapSpellDomain,
      }];
    })
    .toSorted((left, right) => left.entity_id.localeCompare(right.entity_id));
}

const OPENHAB_RULES_PATH = 'map/openhab.json';
const OPENHAB_ITEMS_ERROR = 'BURROW_OPENHAB_ITEMS is not valid JSON of entity ids to item names or rule:uid targets';

/** The saved BURROW_OPENHAB_ITEMS map, read from SQLite. Fail loudly when it is unreadable. */
function storedOpenHabItems(db: DB): Record<string, string> {
  const row = db
    .query<{ value: string }, []>(
      "SELECT value FROM integration_settings WHERE key = 'BURROW_OPENHAB_ITEMS'",
    )
    .get();
  if (!row) return {};
  try {
    return openHabItemMap({ BURROW_OPENHAB_ITEMS: row.value });
  } catch {
    throw new Error(OPENHAB_ITEMS_ERROR);
  }
}

function exportMap(db: DB): ExportFile[] {
  const entities = db
    .query<MapEntityRow, []>(
      `SELECT entity_id, room, floor, x, y, kind, display_name,
              hidden, placed_by, updated_at, hero, room_x, room_y, named_by,
              drive_by
         FROM map_entities
        ORDER BY entity_id`,
    )
    .all();
  const floors = listFloorRows(db);
  const rooms = listRoomRows(db);
  const spells = db
    .query<MapSpellRow, []>(
      `SELECT id, entity_id, display_name, glyph, sort, cast_by, zone
         FROM map_spells
        ORDER BY sort, id`,
    )
    .all();
  const dogSightings = db
    .query<MapDogSightingRow, []>(
      `SELECT room, at
         FROM map_dog_sightings
        ORDER BY room`,
    )
    .all();
  const meta = db
    .query<{ key: string }, []>('SELECT key FROM map_meta ORDER BY key')
    .all();
  const spellIds = new Set(spells.map((spell) => spell.entity_id));
  const ruleBindings = Object.entries(storedOpenHabItems(db))
    .flatMap(([entity_id, target]) => {
      if (
        !spellIds.has(entity_id)
        || !SPELL_ENTITY_ID.test(entity_id)
        || !target.startsWith('rule:')
        || !OPENHAB_RULE_UID.test(target.slice('rule:'.length))
      ) return [];
      return [{ entity_id, uid: target.slice('rule:'.length) }];
    })
    .toSorted((left, right) => left.entity_id.localeCompare(right.entity_id));
  return [
    {
      path: 'map/entities.json',
      content: JSON.stringify({ coordinate_system: MAP_EXPORT_VERSION, entities }, null, 2) + '\n',
    },
    {
      path: 'map/spells.json',
      content: JSON.stringify(spells, null, 2) + '\n',
    },
    {
      path: 'map/dog-sightings.json',
      content: JSON.stringify(dogSightings, null, 2) + '\n',
    },
    {
      path: 'map/floors.json',
      content: JSON.stringify(floors, null, 2) + '\n',
    },
    {
      path: 'map/rooms.json',
      content: JSON.stringify(rooms, null, 2) + '\n',
    },
    {
      path: 'map/meta.json',
      content: JSON.stringify({ keys: meta.map((row) => row.key) }, null, 2) + '\n',
    },
    {
      path: OPENHAB_RULES_PATH,
      content: JSON.stringify({ rules: ruleBindings }, null, 2) + '\n',
    },
  ];
}

/**
 * The reader of `exportMap`, and of every older Map export: a bare
 * `entities.json` array (with or without the separate `map/layout.json`
 * marker the current exporter no longer writes), a v2 envelope, and rows
 * from before `drive_by`. Older placements come back through the layout
 * version chain, so every row lands in today's coordinates.
 */
function restoreMap(db: DB, files: readonly ExportFile[]): void {
  const KNOWN = new Set<string>([...LEGACY_MAP_LAYOUT_VERSIONS, MAP_EXPORT_VERSION]);
  // The envelope format arrived with v2, so v2, v3, and current exports carry one.
  const ENVELOPED = new Set<string>([
    'house-plan-1067-v2', 'house-plan-1067-v3', MAP_EXPORT_VERSION,
  ]);
  const layoutPath = 'map/layout.json';
  const entitiesPath = 'map/entities.json';
  const spellsPath = 'map/spells.json';
  const dogSightingsPath = 'map/dog-sightings.json';
  const floorsPath = 'map/floors.json';
  const roomsPath = 'map/rooms.json';
  const metaPath = 'map/meta.json';
  const openhabPath = OPENHAB_RULES_PATH;
  const has = (path: string) => files.some((file) => file.path === path);
  const read = (path: string): string => {
    const content = fileText(files, path);
    if (content === undefined) throw new Error(`${path} is not a plain file`);
    return content;
  };
  const hasEntities = has(entitiesPath);
  const hasLayout = has(layoutPath);
  const hasSpells = has(spellsPath);
  const hasDogSightings = has(dogSightingsPath);
  const hasFloors = has(floorsPath);
  const hasRooms = has(roomsPath);
  const hasMeta = has(metaPath);
  const hasOpenhab = has(openhabPath);
  if (
    (hasLayout && !hasEntities)
    || (hasSpells && !hasEntities)
    || (hasDogSightings && (!hasEntities || !hasSpells))
    || hasFloors !== hasRooms
    || ((hasFloors || hasRooms || hasMeta) && !hasEntities)
    || (hasOpenhab && (!hasEntities || !hasSpells))
  ) {
    throw new Error(
      'map export is incomplete: entities.json is the base; spells.json is required before dog-sightings.json and openhab.json, and floors.json, rooms.json and meta.json travel with entities.json',
    );
  }
  if (!hasEntities) return;
  let metaKeys: string[] = [];
  if (hasMeta) {
    const parsedMeta: unknown = JSON.parse(read(metaPath));
    if (
      !parsedMeta || typeof parsedMeta !== 'object' || Array.isArray(parsedMeta)
      || !exactKeys(parsedMeta as Record<string, unknown>, ['keys'])
      || !Array.isArray((parsedMeta as { keys?: unknown }).keys)
    ) {
      throw new Error('map/meta.json must contain a keys array');
    }
    const seenMeta = new Set<string>();
    for (const key of (parsedMeta as { keys: unknown[] }).keys) {
      if (
        typeof key !== 'string'
        || (key !== 'demo.entities' && key !== 'demo.spells')
        || seenMeta.has(key)
      ) {
        throw new Error('map/meta.json has a malformed key');
      }
      seenMeta.add(key);
      metaKeys.push(key);
    }
  }
  let layoutVersion: string | null = null;
  const parsedEntities: unknown = JSON.parse(read(entitiesPath));
  let entities: unknown[];
  if (Array.isArray(parsedEntities)) {
    entities = parsedEntities;
  } else {
    if (!parsedEntities || typeof parsedEntities !== 'object'
      || !exactKeys(parsedEntities as Record<string, unknown>, ['coordinate_system', 'entities'])) {
      throw new Error('map/entities.json must contain an array or a coordinate_system/entities object');
    }
    const envelope = parsedEntities as Record<string, unknown>;
    if (!KNOWN.has(envelope.coordinate_system as string)) {
      throw new Error('map/entities.json has an unknown coordinate system');
    }
    if (!ENVELOPED.has(envelope.coordinate_system as string)) {
      throw new Error('map/entities.json envelope requires a v2 or v3 coordinate system');
    }
    if (!Array.isArray(envelope.entities)) {
      throw new Error('map/entities.json entities must contain an array');
    }
    layoutVersion = envelope.coordinate_system as string;
    entities = envelope.entities;
  }
  // Only legacy arrays use the separate marker. An interrupted export may leave
  // any old layout.json beside a new envelope; its coordinates carry their own marker.
  if (Array.isArray(parsedEntities) && hasLayout) {
    const layout: unknown = JSON.parse(read(layoutPath));
    if (!layout || typeof layout !== 'object' || Array.isArray(layout)
      || !exactKeys(layout as Record<string, unknown>, ['coordinate_system'])
      || !KNOWN.has((layout as Record<string, unknown>).coordinate_system as string)) {
      throw new Error('map/layout.json has an unknown coordinate system');
    }
    layoutVersion=(layout as {coordinate_system:string}).coordinate_system;
  }
  const ruleBindings: { entity_id: string; uid: string }[] = [];
  if (hasOpenhab) {
    const parsedOpenhab: unknown = JSON.parse(read(openhabPath));
    if (
      !parsedOpenhab || typeof parsedOpenhab !== 'object' || Array.isArray(parsedOpenhab)
      || !exactKeys(parsedOpenhab as Record<string, unknown>, ['rules'])
      || !Array.isArray((parsedOpenhab as { rules?: unknown }).rules)
    ) {
      throw new Error('map/openhab.json must contain a rules array');
    }
    const seenRules = new Set<string>();
    for (const [i, value] of (parsedOpenhab as { rules: unknown[] }).rules.entries()) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`map/openhab.json row ${i} is malformed`);
      }
      const row = value as Record<string, unknown>;
      if (
        !exactKeys(row, ['entity_id', 'uid'])
        || typeof row.entity_id !== 'string'
        || !SPELL_ENTITY_ID.test(row.entity_id)
        || seenRules.has(row.entity_id)
        || typeof row.uid !== 'string'
        || !OPENHAB_RULE_UID.test(row.uid)
      ) {
        throw new Error(`map/openhab.json row ${i} is malformed`);
      }
      seenRules.add(row.entity_id);
      ruleBindings.push({ entity_id: row.entity_id, uid: row.uid });
    }
  }
  const spells = hasSpells ? jsonArray(read(spellsPath), 'map/spells.json') : [];
  const dogSightings = hasDogSightings
    ? jsonArray(read(dogSightingsPath), 'map/dog-sightings.json')
    : [];
  const floorsInput = hasFloors ? jsonArray(read(floorsPath), 'map/floors.json') : [];
  const roomsInput = hasRooms ? jsonArray(read(roomsPath), 'map/rooms.json') : [];
  const parsedFloors: MapFloorRow[] = [];
  const parsedRooms: MapRoomRow[] = [];
  const floorIds = new Set<number>();
  for (const [i, value] of floorsInput.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`map/floors.json row ${i} is malformed`);
    }
    const row = value as Record<string, unknown>;
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    const floorOk = typeof row.floor === 'number' && Number.isSafeInteger(row.floor) && row.floor >= 1;
    const sortOk = typeof row.sort === 'number' && Number.isSafeInteger(row.sort) && row.sort >= 0;
    if (
      !exactKeys(row, ['floor', 'name', 'sort'])
      || !floorOk
      || !('floor' in row) || typeof row.floor !== 'number'
      || floorIds.has(row.floor)
      || !name
      || name.length > 60
      || !sortOk
    ) {
      throw new Error(`map/floors.json row ${i} is malformed`);
    }
    floorIds.add(row.floor as number);
    parsedFloors.push({ floor: row.floor as number, name, sort: row.sort as number });
  }
  const roomIds = new Set<string>();
  const reservedRoomIds = new Set<string>(AREAS.map((area) => area.id));
  for (const [i, value] of roomsInput.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`map/rooms.json row ${i} is malformed`);
    }
    const row = value as Record<string, unknown>;
    const label = typeof row.label === 'string' ? row.label.trim() : '';
    const idOk = typeof row.id === 'string' && row.id.length <= 64
      && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.id);
    const floorOk = typeof row.floor === 'number' && Number.isSafeInteger(row.floor);
    const sortOk = typeof row.sort === 'number' && Number.isSafeInteger(row.sort) && row.sort >= 0;
    if (
      !exactKeys(row, ['id', 'label', 'floor', 'sort'])
      || !idOk
      || reservedRoomIds.has(row.id as string)
      || roomIds.has(row.id as string)
      || !label
      || label.length > 60
      || !floorOk
      || !floorIds.has(row.floor as number)
      || !sortOk
    ) {
      throw new Error(`map/rooms.json row ${i} is malformed`);
    }
    roomIds.add(row.id as string);
    parsedRooms.push({
      id: row.id as string,
      label,
      floor: row.floor as number,
      sort: row.sort as number,
    });
  }
  const kinds = new Set([
    'light',
    'switch',
    'media',
    'camera',
    'door',
    'motion',
    'temp',
  ]);
  const roomFloors = new Map<string, number>(
    hasRooms
      ? parsedRooms.map((room) => [room.id, room.floor] as const)
      : listRooms(db).map((room) => [room.id, room.floor] as const),
  );
  const nullableString = (value: unknown) =>
    value === null || (typeof value === 'string' && value.length > 0);
  const nullableCoordinate = (value: unknown) =>
    value === null
    || (
      typeof value === 'number'
      && Number.isFinite(value)
      && value >= 0
      && value <= 100
    );
  db.transaction(() => {
    if (hasMeta) {
      for (const key of metaKeys) {
        db.query('INSERT INTO map_meta (key) VALUES (?)').run(key);
      }
    } else if (isMapDemo()) {
      // Older exports have no marker file. The restored tables are owned after restore,
      // so removing every row later must not bring the sample rows back.
      claimDemo(db, 'entities');
      claimDemo(db, 'spells');
    }
    if (hasFloors) {
      db.query('DELETE FROM map_rooms').run();
      db.query('DELETE FROM map_floors').run();
      const insertFloor = db.query(
        'INSERT INTO map_floors (floor, name, sort) VALUES (?, ?, ?)',
      );
      for (const floor of parsedFloors) {
        insertFloor.run(floor.floor, floor.name, floor.sort);
      }
      const insertRoom = db.query(
        'INSERT INTO map_rooms (id, label, floor, sort) VALUES (?, ?, ?, ?)',
      );
      for (const room of parsedRooms) {
        insertRoom.run(room.id, room.label, room.floor, room.sort);
      }
    }
    for (const [i, value] of entities.entries()) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`map/entities.json row ${i} is malformed`);
      }
      const row = value as Record<string, unknown>;
      const hasDriveBy = Object.hasOwn(row, 'drive_by');
      const driveBy = hasDriveBy ? row.drive_by : 'adults';
      const roomFloorMatches =
        row.room === null
          ? row.floor === null
          : typeof row.room === 'string'
            && roomFloors.get(row.room) === row.floor;
      if (
        !exactKeys(row, [
          'display_name',
          ...(hasDriveBy ? ['drive_by'] : []),
          'entity_id',
          'floor',
          'hero',
          'hidden',
          'kind',
          'named_by',
          'placed_by',
          'room',
          'room_x',
          'room_y',
          'updated_at',
          'x',
          'y',
        ])
        || typeof row.entity_id !== 'string'
        || !row.entity_id
        || !nullableString(row.room)
        || (row.floor !== null
          && (typeof row.floor !== 'number'
            || !Number.isSafeInteger(row.floor)
            || row.floor < 1))
        || !roomFloorMatches
        || !nullableCoordinate(row.x)
        || !nullableCoordinate(row.y)
        || typeof row.kind !== 'string'
        || !kinds.has(row.kind)
        || typeof row.display_name !== 'string'
        || !row.display_name.trim()
        || (driveBy !== 'adults' && driveBy !== 'all')
        || (row.hero !== 0 && row.hero !== 1)
        || (row.hidden !== 0 && row.hidden !== 1)
        || !nullableCoordinate(row.room_x)
        || !nullableCoordinate(row.room_y)
        || !nullableString(row.placed_by)
        || !nullableString(row.named_by)
        || !validIso(row.updated_at)
      ) {
        throw new Error(`map/entities.json row ${i} is malformed`);
      }
      const entity = { ...row, drive_by: driveBy } as {
        entity_id: string;
        room: string | null;
        floor: number | null;
        x: number | null;
        y: number | null;
        kind: string;
        display_name: string;
        hero: 0 | 1;
        hidden: 0 | 1;
        room_x: number | null;
        room_y: number | null;
        placed_by: string | null;
        named_by: string | null;
        drive_by: 'adults' | 'all';
        updated_at: string;
      };
      db.query(
        `INSERT INTO map_entities
           (entity_id, room, floor, x, y, kind, display_name, hidden,
            placed_by, updated_at, hero, room_x, room_y, named_by, drive_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        entity.entity_id,
        entity.room,
        entity.floor,
        entity.x,
        entity.y,
        entity.kind,
        entity.display_name,
        entity.hidden,
        entity.placed_by,
        entity.updated_at,
        entity.hero,
        entity.room_x,
        entity.room_y,
        entity.named_by,
        entity.drive_by,
      );
    }

    const spellIds = new Set<number>();
    const spellEntities = new Set<string>();
    const spellZoneIds = new Set<string>([
      ...AREAS.map((area) => area.id),
      ...roomFloors.keys(),
    ]);
    for (const [i, value] of spells.entries()) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`map/spells.json row ${i} is malformed`);
      }
      const row = value as Record<string, unknown>;
      if (
        !exactKeys(row, [
          'cast_by',
          'display_name',
          'entity_id',
          'glyph',
          'id',
          'sort',
          'zone',
        ])
        || typeof row.id !== 'number'
        || !Number.isSafeInteger(row.id)
        || row.id < 1
        || spellIds.has(row.id)
        || typeof row.entity_id !== 'string'
        || !/^(scene|script|automation)\.[a-z0-9_]+$/.test(row.entity_id)
        || spellEntities.has(row.entity_id)
        || typeof row.display_name !== 'string'
        || !row.display_name.trim()
        || typeof row.glyph !== 'string'
        || !row.glyph.trim()
        || typeof row.sort !== 'number'
        || !Number.isSafeInteger(row.sort)
        || row.sort < 0
        || (row.cast_by !== 'adults' && row.cast_by !== 'all')
        || (row.zone !== null
          && (typeof row.zone !== 'string' || !spellZoneIds.has(row.zone)))
      ) {
        throw new Error(`map/spells.json row ${i} is malformed`);
      }
      const spell = row as {
        id: number;
        entity_id: string;
        display_name: string;
        glyph: string;
        sort: number;
        cast_by: 'adults' | 'all';
        zone: string | null;
      };
      spellIds.add(spell.id);
      spellEntities.add(spell.entity_id);
      db.query(
        `INSERT INTO map_spells
           (id, entity_id, display_name, glyph, sort, cast_by, zone)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        spell.id,
        spell.entity_id,
        spell.display_name,
        spell.glyph,
        spell.sort,
        spell.cast_by,
        spell.zone,
      );
    }

    const dogRooms = new Set<string>();
    for (const [i, value] of dogSightings.entries()) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`map/dog-sightings.json row ${i} is malformed`);
      }
      const row = value as Record<string, unknown>;
      if (
        !exactKeys(row, ['at', 'room'])
        || typeof row.room !== 'string'
        || !roomFloors.has(row.room)
        || dogRooms.has(row.room)
        || !validIso(row.at)
      ) {
        throw new Error(`map/dog-sightings.json row ${i} is malformed`);
      }
      dogRooms.add(row.room);
      db.query(
        'INSERT INTO map_dog_sightings (room, at) VALUES (?, ?)',
      ).run(row.room, row.at);
    }

    if (hasOpenhab) {
      const openhabItems = storedOpenHabItems(db);
      for (const entity of spellEntities) {
        if (openhabItems[entity]?.startsWith('rule:')) delete openhabItems[entity];
      }
      for (const binding of ruleBindings) {
        if (!spellEntities.has(binding.entity_id)) {
          throw new Error(`map/openhab.json rule ${binding.entity_id} is not in map/spells.json`);
        }
        openhabItems[binding.entity_id] = `rule:${binding.uid}`;
      }
      db.query(
        `INSERT INTO integration_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run('BURROW_OPENHAB_ITEMS', JSON.stringify(openhabItems), now());
    }
  }).immediate();
}

function dogPresence(
  db: DB,
  client: HomeAssistantClient | undefined,
  at: Date,
): { room: string; at: string | null; mode: 'awake' | 'resting' | 'den' } {
  const seenAt = at.toISOString();
  const activeRooms = new Set(
    Object.entries(DOG_SENSOR_ROOMS).flatMap(([camera, room]) =>
      room !== null
        && Number(client?.getState(`sensor.${camera}_dog_active_count`)?.state) > 0
        ? [room]
        : []
    ),
  );
  if (activeRooms.size > 0) {
    if (isMapDemo()) {
      return { room: [...activeRooms][0]!, at: seenAt, mode: 'awake' };
    }
    const upsert = db.query(
      `INSERT INTO map_dog_sightings (room, at)
       VALUES (?, ?)
       ON CONFLICT(room) DO UPDATE SET at = excluded.at`,
    );
    db.transaction(() => {
      for (const room of activeRooms) {
        upsert.run(room, seenAt);
      }
    })();
  }

  const latest = db
    .query<MapDogSightingRow, []>(
      `SELECT room, at
         FROM map_dog_sightings
        ORDER BY at DESC, room
        LIMIT 1`,
    )
    .get();
  if (!latest) return { room: 'living', at: null, mode: 'den' };
  return {
    room: latest.room,
    at: latest.at,
    mode: at.getTime() - Date.parse(latest.at) >= DOG_RESTING_MS
      ? 'resting'
      : 'awake',
  };
}

function motionRecent(state: HAState | undefined, at: Date): boolean {
  if (!state) return false;
  if (state.state === 'on') return true;
  const changed = state.last_changed ?? state.last_updated;
  if (!changed) return false;
  const elapsed = at.getTime() - Date.parse(changed);
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= MOTION_RECENT_MS;
}

function remoteEntityId(entity: MapEntityRow): string | undefined {
  if (entity.kind !== 'media' || !entity.entity_id.startsWith('media_player.')) {
    return undefined;
  }
  return `remote.${entity.entity_id.slice('media_player.'.length)}`;
}

function remoteCapable(entity: MapEntityRow, client: HomeAssistantClient | undefined): boolean {
  const remoteId = remoteEntityId(entity);
  return Boolean(remoteId && client?.getState(remoteId));
}

function mediaExtra(
  entity: MapEntityRow,
  state: HAState | undefined,
  client: HomeAssistantClient | undefined,
  includeAdults: boolean,
): {
  title?: string;
  artist?: string;
  remote?: {
    entity_id: string;
    drive_by: MapEntityRow['drive_by'];
    may_drive: boolean;
    now_playing: {
      title: string;
      artist: string;
      state: string;
    } | null;
  };
} | undefined {
  const title = state?.attributes.media_title;
  const artist = state?.attributes.media_artist;
  const siblingId = remoteEntityId(entity);
  const sibling = siblingId ? client?.getState(siblingId) : undefined;
  const extra = {
    ...(typeof title === 'string' && title ? { title } : {}),
    ...(typeof artist === 'string' && artist ? { artist } : {}),
    ...(siblingId && sibling
      ? {
          remote: {
            entity_id: siblingId,
            drive_by: entity.drive_by,
            may_drive: includeAdults || entity.drive_by === 'all',
            now_playing: typeof title === 'string' && title
              ? {
                  title,
                  artist: typeof artist === 'string' ? artist : '',
                  state: state?.state ?? 'unavailable',
                }
              : null,
          },
        }
      : {}),
  };
  return Object.keys(extra).length ? extra : undefined;
}

function mapDevice(
  entity: MapEntityRow,
  haState: HAState | undefined,
  client?: HomeAssistantClient,
  includeAdults = false,
) {
  const extra = entity.kind === 'media'
    ? mediaExtra(entity, haState, client, includeAdults)
    : entity.kind === 'door'
      ? { open: haState?.state === 'on' || haState?.state === 'open' }
      : undefined;
  return {
    entity_id: entity.entity_id,
    kind: entity.kind,
    room: entity.room,
    floor: entity.floor,
    x: entity.x,
    y: entity.y,
    display_name: entity.display_name,
    hero: entity.hero,
    room_x: entity.room_x,
    room_y: entity.room_y,
    state: haState?.state ?? 'unavailable',
    ...(extra ? { extra } : {}),
  };
}

function mapCommandResult(
  entity: MapEntityRow,
  result: HACommandResult,
): MapCommandResult {
  if (!result.ok || !result.state) return result;
  return { ok: true, entity: mapDevice(entity, result.state) };
}

function state(
  db: DB,
  client: HomeAssistantClient | undefined,
  at = new Date(),
  includeAdultSpells = false,
) {
  const entities = mapEntities(db, true);
  const byRoom = new Map<string, MapEntityRow[]>();
  for (const entity of entities) {
    const roomEntities = byRoom.get(entity.room!) ?? [];
    roomEntities.push(entity);
    byRoom.set(entity.room!, roomEntities);
  }

  const floors = listFloors(db).map(({ floor, name, rooms }) => ({
    floor,
    name,
    rooms: rooms.map((room) => {
      const roomEntities = byRoom.get(room.id) ?? [];
      const temperature = roomEntities
        .filter((entity) => entity.kind === 'temp')
        .map((entity) => Number(client?.getState(entity.entity_id)?.state))
        .find(Number.isFinite);
      const hasRecentMotion = roomEntities
        .filter((entity) => entity.kind === 'motion')
        .some((entity) => motionRecent(client?.getState(entity.entity_id), at));
      return {
        ...room,
        ...(temperature !== undefined ? { temp: temperature } : {}),
        ...(hasRecentMotion ? { motionRecent: true } : {}),
      };
    }),
  }));

  return {
    floors,
    devices: entities.map((entity) => mapDevice(
      entity,
      client?.getState(entity.entity_id),
      client,
      includeAdultSpells,
    )),
    spells: visibleMapSpells(db, includeAdultSpells),
    spellZones: spellZones(db),
    dogs: dogPresence(db, client, at),
  };
}

/**
 * The two login-free panel reads (the map block in GET /api/panel and GET
 * /api/panel/m/map/state) and only they add footprints: `someone: true` on a
 * room someone is in, the key absent otherwise. `state()` is shared with the
 * signed-in Map, so footprints never enter it (wall map ISC-6).
 */
function anonymousPanelState(
  db: DB,
  client: HomeAssistantClient | undefined,
  at = new Date(),
) {
  const shown = state(db, client, at);
  const someone = roomsWithSomeone(
    mapEntities(db, true).filter((entity) => entity.kind === 'motion'),
    client,
  );
  return {
    ...shown,
    floors: shown.floors.map((floor) => ({
      ...floor,
      rooms: floor.rooms.map((room) => (someone.has(room.id) ? { ...room, someone: true as const } : room)),
    })),
  };
}

function mapping(db: DB, client: HomeAssistantClient | undefined) {
  const spells = mapSpells(db).filter(spell => !isDinnerScript(spell.entity_id));
  const openhabClient = client as (HomeAssistantClient & {
    transport?: string;
    actionTarget?: (entityId: string) => string;
  }) | undefined;
  const actionTarget = openhabClient?.transport === 'openhab' && typeof openhabClient.actionTarget === 'function'
    ? openhabClient.actionTarget.bind(openhabClient)
    : undefined;
  return {
    floors: listFloors(db),
    devices: mapEntities(db).map((entity) => ({
      ...entity,
      hidden: entity.hidden === 1,
      remote_capable: remoteCapable(entity, client),
    })),
    spells,
    spellZones: spellZones(db),
    spellEntities: spellCandidates(client),
    demo: isMapDemo(),
    openhab: actionTarget
      ? {
          bound: Object.fromEntries(spells.map((spell) => [spell.entity_id, actionTarget(spell.entity_id)])),
        }
      : null,
  };
}

/** Put a demo copy back to its sample devices and actions. */
function resetDemo(db: DB): void {
  if (!isMapDemo()) throw badRequest('sample data is only available while demo mode is on');
  db.transaction(() => {
    db.query('DELETE FROM map_entities').run();
    db.query('DELETE FROM map_spells').run();
    db.query('DELETE FROM map_meta').run();
  }).immediate();
}

function spellId(value: unknown): number {
  const parsed = typeof value === 'string' && /^\d+$/.test(value)
    ? Number(value)
    : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw badRequest('invalid spell id');
  return parsed;
}

function mapSpell(db: DB, id: number): MapSpellRow {
  const row = db
    .query<MapSpellRow, [number]>(
      `SELECT id, entity_id, display_name, glyph, sort, cast_by, zone
         FROM map_spells
        WHERE id = ?`,
    )
    .get(id);
  if (row) return row;
  if (demoRowsOpen(db, 'spells')) {
    const demo = demoMapSpells().find((s) => s.id === id);
    if (demo) return demo;
  }
  throw notFound('no such spell');
}

function mapSpellByEntity(db: DB, entityId: string): MapSpellRow {
  const row = db
    .query<MapSpellRow, [string]>(
      `SELECT id, entity_id, display_name, glyph, sort, cast_by, zone
         FROM map_spells
        WHERE entity_id = ?`,
    )
    .get(entityId);
  if (row) return row;
  if (demoRowsOpen(db, 'spells')) {
    const demo = demoMapSpells().find((s) => s.entity_id === entityId);
    if (demo) return demo;
  }
  throw notFound('no such spell');
}

const SPELL_VERB_BY_DOMAIN = {
  scene: 'scene.turn_on',
  script: 'script.turn_on',
  automation: 'automation.trigger',
} as const satisfies Record<MapSpellDomain, MapSpellVerb>;

function spellCastInput(
  db: DB,
  input: unknown,
  includeAdults: boolean,
): { spell: MapSpellRow; verb: MapSpellVerb; domain: MapSpellDomain; service: string } {
  if (
    !input
    || typeof input !== 'object'
    || Array.isArray(input)
    || Object.getPrototypeOf(input) !== Object.prototype
  ) {
    throw badRequest('expected a spell cast object');
  }
  const body = input as Record<string, unknown>;
  const keys = Object.keys(body);
  if (!keys.includes('entity_id') || !keys.includes('verb')
    || keys.some(key => !['entity_id', 'verb', 'client_id', 'control_token'].includes(key))) {
    throw badRequest('a spell cast requires entity_id and verb');
  }
  if (typeof body.entity_id !== 'string') throw badRequest('entity_id is required');
  if (isDinnerScript(body.entity_id)) throw forbidden('dinner call uses its own parent control');

  // Registry membership is intentionally resolved before verb and audience gates.
  const spell = mapSpellByEntity(db, body.entity_id);
  const domain = spell.entity_id.slice(0, spell.entity_id.indexOf('.')) as MapSpellDomain;
  const expectedVerb = SPELL_VERB_BY_DOMAIN[domain];
  if (body.verb !== expectedVerb) throw badRequest('that verb does not cast this spell');
  if (!includeAdults && spell.cast_by === 'adults') {
    throw forbidden('that quick action is for grown-ups');
  }
  const service = expectedVerb.slice(expectedVerb.indexOf('.') + 1);
  return { spell, verb: expectedVerb, domain, service };
}

async function castSpell(
  db: DB,
  actor: string,
  input: unknown,
  includeAdults: boolean,
  ownership: DeviceControlIdentity = { personId: actor },
): Promise<{
  spell: MapSpellRow;
  verb: MapSpellVerb;
  result: HACommandResult;
}> {
  const { spell, verb, domain, service } = spellCastInput(
    db,
    input,
    includeAdults,
  );
  authorizeUnknownDeviceCommand(db, ownership);
  const result = await (await requiredHomeAssistant()).callService(
    actor,
    spell.entity_id,
    domain,
    service,
  );
  return { spell, verb, result };
}

function spellText(
  value: unknown,
  field: 'display_name' | 'glyph',
  maximum: number,
): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw badRequest(`${field} is required`);
  }
  const trimmed = value.trim();
  if ([...trimmed].length > maximum) throw badRequest(`${field} is too long`);
  return trimmed;
}

function spellAudience(value: unknown): MapSpellRow['cast_by'] {
  if (value !== 'adults' && value !== 'all') {
    throw badRequest('cast_by must be adults or all');
  }
  return value;
}

function spellInput(
  input: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('expected a spell object');
  }
  const body = input as Record<string, unknown>;
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown) throw badRequest(`${unknown} cannot be changed here`);
  return body;
}

async function addSpell(db: DB, input: unknown): Promise<MapSpellRow> {
  const body = spellInput(
    input,
    ['entity_id', 'display_name', 'glyph', 'cast_by', 'zone'],
  );
  if (typeof body.entity_id !== 'string' || !SPELL_ENTITY_ID.test(body.entity_id)) {
    throw badRequest('entity_id must be a scene, script, or automation');
  }
  const entityId = body.entity_id;
  if (isDinnerScript(entityId)) throw badRequest('dinner call uses its own parent control');
  const client = await requiredHomeAssistant();
  const candidate = client.getState(entityId);
  let ruleMatch: OpenHabActionTargetRule | undefined;
  let ruleProblem: string | null = null;
  if (!candidate && entityId.startsWith('automation.rule_')) {
    const targets = await openHabActionTargets();
    ruleMatch = targets.rules.find((entry) => entry.entity_id === entityId);
    if (ruleMatch?.conflict) {
      throw badRequest(`that Automation id is used by openHAB item ${ruleMatch.conflict}; rename the item or rule`);
    }
    ruleProblem = targets.problem;
  }
  let ruleBinding: Record<string, string> | null = null;
  let defaultName: string;
  if (candidate) {
    defaultName = houseDisplayName(candidate);
  } else {
    if (!entityId.startsWith('automation.rule_')) {
      throw badRequest('that quick action is not in the house');
    }
    if (ruleProblem) throw badRequest(`openHAB could not be read: ${ruleProblem}`);
    if (!ruleMatch) throw badRequest('that quick action is not in the house');
    const rule = ruleMatch;
    defaultName = rule.name;
    let map: Record<string, string>;
    try {
      map = openHabItemMap(process.env);
    } catch {
      throw badRequest('BURROW_OPENHAB_ITEMS is not valid JSON of entity ids to item names');
    }
    ruleBinding = { ...map, [entityId]: `rule:${rule.uid}` };
  }
  const displayName = body.display_name === undefined
    ? defaultName
    : spellText(body.display_name, 'display_name', 80);
  const glyph = body.glyph === undefined
    ? '✦'
    : spellText(body.glyph, 'glyph', 8);
  const castBy = body.cast_by === undefined
    ? 'adults'
    : spellAudience(body.cast_by);
  const zone = body.zone === undefined ? null : spellZone(db, body.zone);
  let created: MapSpellRow | undefined;
  db.transaction(() => {
    materializeDemoSpells(db);
    if (db.query<{ id: number }, [string]>(
      'SELECT id FROM map_spells WHERE entity_id = ?',
    ).get(entityId)) {
      throw badRequest('that quick action is already pinned');
    }
    const sort = db
      .query<{ sort: number }, []>(
        'SELECT COALESCE(MAX(sort), -1) + 1 AS sort FROM map_spells',
      )
      .get()!.sort;
    const result = db.query(
      `INSERT INTO map_spells (entity_id, display_name, glyph, sort, cast_by, zone)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(entityId, displayName, glyph, sort, castBy, zone);
    created = mapSpell(db, Number(result.lastInsertRowid));
  }).immediate();
  if (ruleBinding) {
    try {
      saveIntegrationSettings(db, {
        set: { BURROW_OPENHAB_ITEMS: JSON.stringify(ruleBinding) },
        clear: [],
      });
    } catch (error) {
      db.query('DELETE FROM map_spells WHERE id = ?').run(created!.id);
      throw error;
    }
    resetSharedHomeAssistant();
  }
  return created!;
}

function editSpell(
  db: DB,
  id: number,
  input: unknown,
): { spell: MapSpellRow; changed: Record<string, unknown> } {
  const body = spellInput(input, ['display_name', 'glyph', 'cast_by', 'sort', 'zone']);
  const current = mapSpell(db, id);
  if (isDinnerScript(current.entity_id)) throw badRequest('dinner call uses its own parent control');
  const changed: Record<string, unknown> = {};
  const next = {
    display_name: current.display_name,
    glyph: current.glyph,
    cast_by: current.cast_by,
    zone: current.zone,
  };
  if ('display_name' in body) {
    next.display_name = spellText(body.display_name, 'display_name', 80);
    if (next.display_name !== current.display_name) changed.display_name = next.display_name;
  }
  if ('glyph' in body) {
    next.glyph = spellText(body.glyph, 'glyph', 8);
    if (next.glyph !== current.glyph) changed.glyph = next.glyph;
  }
  if ('cast_by' in body) {
    next.cast_by = spellAudience(body.cast_by);
    if (next.cast_by !== current.cast_by) changed.cast_by = next.cast_by;
  }
  if ('zone' in body) {
    next.zone = spellZone(db, body.zone);
    if (next.zone !== current.zone) changed.zone = next.zone;
  }
  let requestedSort: number | undefined;
  if ('sort' in body) {
    if (
      typeof body.sort !== 'number'
      || !Number.isInteger(body.sort)
      || body.sort < 0
    ) throw badRequest('sort must be a zero-based position');
    requestedSort = body.sort;
  }
  if (!Object.keys(body).length) throw badRequest('say what should change');

  let updated: MapSpellRow | undefined;
  db.transaction(() => {
    materializeDemoSpells(db);
    const persisted = mapSpell(db, id);
    db.query(
      `UPDATE map_spells
          SET display_name = ?, glyph = ?, cast_by = ?, zone = ?
        WHERE id = ?`,
    ).run(next.display_name, next.glyph, next.cast_by, next.zone, id);
    if (requestedSort !== undefined) {
      const ordered = mapSpells(db).filter((spell) => spell.id !== id);
      const position = Math.min(requestedSort, ordered.length);
      ordered.splice(position, 0, { ...persisted, ...next });
      const updateSort = db.query('UPDATE map_spells SET sort = ? WHERE id = ?');
      ordered.forEach((spell, index) => updateSort.run(index, spell.id));
      if (position !== persisted.sort) changed.sort = position;
    }
    updated = mapSpell(db, id);
  }).immediate();

  return { spell: updated!, changed };
}

function removeSpell(db: DB, id: number): MapSpellRow {
  mapSpell(db, id);
  let removed: MapSpellRow | undefined;
  db.transaction(() => {
    materializeDemoSpells(db);
    removed = mapSpell(db, id);
    db.query('DELETE FROM map_spells WHERE id = ?').run(id);
    const updateSort = db.query('UPDATE map_spells SET sort = ? WHERE id = ?');
    mapSpells(db).forEach((spell, index) => updateSort.run(index, spell.id));
  }).immediate();
  return removed!;
}

function entity(db: DB, entityId: unknown): MapEntityRow {
  if (typeof entityId !== 'string' || !entityId) throw badRequest('entity_id is required');
  const row = db
    .query<MapEntityRow, [string]>(
      `SELECT entity_id, room, floor, x, y, kind, display_name,
              hidden, placed_by, updated_at, hero, room_x, room_y, named_by,
              drive_by
         FROM map_entities
        WHERE entity_id = ?`,
    )
    .get(entityId);
  if (row) return row;
  if (demoRowsOpen(db, 'entities')) {
    const demo = demoMapEntities(false).find((e) => e.entity_id === entityId);
    if (demo) return demo as MapEntityRow;
  }
  throw notFound('no such map device');
}

async function requiredHomeAssistant(): Promise<HomeAssistantClient> {
  const client = await homeAssistant();
  if (!client) throw badRequest('the house is not connected');
  return client;
}

function actorKey(actor: Actor): string {
  if (actor.kind === 'user') return `user:${actor.user.id}`;
  if (actor.kind === 'agent') return `agent:${actor.id}`;
  return 'anon';
}

async function toggle(
  db: DB,
  actor: string,
  entityId: unknown,
  ownership: DeviceControlIdentity = { personId: actor },
  state?: 'on' | 'off',
): Promise<MapCommandResult> {
  const row = entity(db, entityId);
  if (row.kind !== 'light' && row.kind !== 'switch') {
    throw badRequest('only candles and switches can toggle');
  }
  authorizeDeviceCommand(db, ownership, [row.entity_id]);
  const result = await (await requiredHomeAssistant()).callService(
    actor,
    row.entity_id,
    row.kind,
    state ? `turn_${state}` : 'toggle',
    state ? { desiredState: state } : undefined,
  );
  return mapCommandResult(row, result);
}

async function media(
  db: DB,
  actor: string,
  entityId: unknown,
  action: unknown,
  ownership: DeviceControlIdentity = { personId: actor },
): Promise<MapCommandResult> {
  const row = entity(db, entityId);
  if (row.kind !== 'media') throw badRequest('that is not a media player');
  if (
    action !== 'play'
    && action !== 'pause'
    && action !== 'next'
    && action !== 'volume_up'
    && action !== 'volume_down'
  ) {
    throw badRequest('action must be play, pause, next, volume_up, or volume_down');
  }
  const ha = await requiredHomeAssistant();
  const current = ha.getState(row.entity_id);
  authorizeDeviceCommand(db, ownership, [row.entity_id]);
  let result: HACommandResult;
  if (action === 'play' || action === 'pause') {
    result = await ha.callService(
      actor,
      row.entity_id,
      'media_player',
      action === 'play' ? 'media_play' : 'media_pause',
    );
  } else if (action === 'next') {
    result = await ha.callService(
      actor,
      row.entity_id,
      'media_player',
      'media_next_track',
      { momentary: true },
    );
  } else {
    const currentVol = typeof current?.attributes.volume_level === 'number'
      && Number.isFinite(current.attributes.volume_level)
      ? current.attributes.volume_level
      : 0.25;
    const nextVol = Math.round(
      Math.min(1, Math.max(0, currentVol + (action === 'volume_up' ? 0.05 : -0.05))) * 100,
    ) / 100;
    result = await ha.callService(
      actor,
      row.entity_id,
      'media_player',
      'volume_set',
      { data: { volume_level: nextVol } },
    );
  }
  return mapCommandResult(row, result);
}

const MAP_REMOTE_COMMANDS = new Set([
  'up',
  'down',
  'left',
  'right',
  'select',
  'menu',
  'home',
  'play_pause',
] as const);
type MapRemoteCommand =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'select'
  | 'menu'
  | 'home'
  | 'play_pause';

function mapRemoteCommand(value: unknown): MapRemoteCommand {
  if (typeof value !== 'string' || !MAP_REMOTE_COMMANDS.has(value as MapRemoteCommand)) {
    throw badRequest('command is not available');
  }
  return value as MapRemoteCommand;
}

function mapRemoteCommandResult(
  entity: MapEntityRow,
  command: MapRemoteCommand,
  result: HACommandResult,
): MapCommandResult {
  if (!result.ok || command === 'play_pause') {
    return mapCommandResult(entity, result);
  }
  return { ok: true };
}

async function remote(
  db: DB,
  actor: string,
  includeAdults: boolean,
  entityId: unknown,
  command: MapRemoteCommand,
  ownership: DeviceControlIdentity = { personId: actor },
): Promise<{
  remoteId: string;
  result: HACommandResult;
  response: MapCommandResult;
}> {
  const row = entity(db, entityId);
  const client = await requiredHomeAssistant();
  const remoteId = remoteEntityId(row);
  if (!remoteId || !client.getState(remoteId)) {
    throw badRequest('that screen has no remote');
  }
  if (!includeAdults && row.drive_by === 'adults') {
    throw forbidden('that remote is for grown-ups');
  }
  authorizeDeviceCommand(db, ownership, [row.entity_id]);
  const result = command === 'play_pause'
    ? await client.callService(
        actor,
        row.entity_id,
        'media_player',
        'media_play_pause',
      )
    : await client.callService(
        actor,
        remoteId,
        'remote',
        'send_command',
        { data: { command }, momentary: true },
      );
  return {
    remoteId,
    result,
    response: mapRemoteCommandResult(row, command, result),
  };
}

async function snapshot(db: DB, entityId: unknown): Promise<Response> {
  const row = entity(db, entityId);
  if (row.kind !== 'camera') throw badRequest('that is not a camera');
  return (await requiredHomeAssistant()).snapshot(row.entity_id);
}

async function stream(db: DB, entityId: unknown): Promise<Response> {
  const row = entity(db, entityId);
  if (row.kind !== 'camera') throw badRequest('that is not a camera');
  return (await requiredHomeAssistant()).stream(row.entity_id);
}

function placedBy(actor: Actor): string | null {
  if (actor.kind === 'user') return actor.user.id;
  if (actor.kind === 'agent') return actor.id;
  return null;
}

function mappingValue(
  db: DB,
  actor: Actor,
  input: Record<string, unknown>,
  client: HomeAssistantClient | undefined,
): { entity: MapMappingEntity; changed: MapMappingChange } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('say what should change');
  }
  const current = entity(db, input.entity_id);
  const allowed = new Set([
    'entity_id',
    'room',
    'floor',
    'hidden',
    'display_name',
    'hero',
    'drive_by',
  ]);
  const unknown = Object.keys(input).find((key) => !allowed.has(key));
  if (unknown) throw badRequest(`${unknown} cannot be changed here`);

  const next: MapMappingChange = {};
  const nextRoom = 'room' in input ? input.room : current.room;
  const nextFloor = 'floor' in input ? input.floor : current.floor;
  const roomDefinition = typeof nextRoom === 'string'
    ? findRoom(db, nextRoom)
    : undefined;

  if ('room' in input) {
    if (
      input.room !== null
      && (typeof input.room !== 'string' || !roomDefinition)
    ) {
      throw badRequest('room must be a map room or null');
    }
    next.room = input.room;
  }

  if ('floor' in input) {
    if (
      input.floor !== null
      && (typeof input.floor !== 'number'
        || !Number.isSafeInteger(input.floor)
        || !findFloor(db, input.floor))
    ) {
      throw badRequest('floor must be a known floor or null');
    }
    if (roomDefinition && input.floor !== roomDefinition.floor) {
      throw badRequest(`${roomDefinition.label} belongs on floor ${roomDefinition.floor}`);
    }
    next.floor = input.floor;
  } else if (roomDefinition && nextFloor !== roomDefinition.floor) {
    next.floor = roomDefinition.floor;
  }

  if ('hidden' in input) {
    if (typeof input.hidden !== 'boolean') throw badRequest('hidden must be true or false');
    next.hidden = input.hidden;
  }

  if ('display_name' in input) {
    if (typeof input.display_name !== 'string' || !input.display_name.trim()) {
      throw badRequest('display_name is required');
    }
    const displayName = input.display_name.trim();
    next.display_name = displayName;
  }

  if ('hero' in input) {
    if (input.hero !== 0 && input.hero !== 1) {
      throw badRequest('hero must be 0 or 1');
    }
    next.hero = input.hero;
  }

  if ('drive_by' in input) {
    if (current.kind !== 'media') {
      throw badRequest('only media marks have a remote');
    }
    if (input.drive_by !== 'adults' && input.drive_by !== 'all') {
      throw badRequest('drive_by must be adults or all');
    }
    next.drive_by = input.drive_by;
  }

  const supplied = Object.keys(next) as (keyof MapMappingChange)[];
  if (!supplied.length) throw badRequest('say what should change');

  const currentMapping: MapMappingEntity = {
    ...current,
    hidden: current.hidden === 1,
    remote_capable: remoteCapable(current, client),
  };
  const changed: MapMappingChange = {};
  for (const key of supplied) {
    if (next[key] !== currentMapping[key]) {
      (changed as Record<string, unknown>)[key] = next[key];
    }
  }

  const changedKeys = Object.keys(changed) as (keyof MapMappingChange)[];
  if (changedKeys.length) {
    const assignments = changedKeys.map((key) => `${key} = ?`);
    const values = changedKeys.map((key) =>
      key === 'hidden' ? (changed.hidden ? 1 : 0) : changed[key] ?? null
    ) as Array<string | number | null>;
    if (changedKeys.includes('room') || changedKeys.includes('floor')) {
      assignments.push('x = NULL', 'y = NULL','room_x = NULL', 'room_y = NULL', 'placed_by = ?');
      values.push(placedBy(actor));
    }
    if (changedKeys.includes('display_name')) {
      // A Keeper-chosen name is owned: the house's refresh never overwrites it.
      assignments.push('named_by = ?');
      values.push(placedBy(actor));
    }
    assignments.push('updated_at = ?');
    values.push(now());
    db.transaction(() => {
      materializeDemoEntities(db);
      db.query(
        `UPDATE map_entities SET ${assignments.join(', ')} WHERE entity_id = ?`,
      ).run(...values, current.entity_id);
    }).immediate();
  }

  const updated = entity(db, current.entity_id);
  return {
    entity: {
      ...updated,
      hidden: updated.hidden === 1,
      remote_capable: remoteCapable(updated, client),
    },
    changed,
  };
}

/**
 * Ask the running Home Assistant client for every state the house knows:
 * insert the new eligible entities (existing rows byte-untouched), correct
 * display names ONLY where no Keeper has ever named the mark, and report the
 * marks the house no longer answers for. Nothing is ever deleted or re-placed.
 */
async function refreshMapping(db: DB): Promise<MapRefreshReport> {
  const client = await requiredHomeAssistant();
  const states = client.getStates();
  if (!states.length) throw badRequest('the house has nothing to report');

  const seeded = seedMapEntities(db, states, mapSeedAreas());
  const byId = new Map(states.map((state) => [state.entity_id, state]));
  const rows = db
    .query<{ entity_id: string; display_name: string; named_by: string | null }, []>(
      `SELECT entity_id, display_name, named_by
         FROM map_entities
        ORDER BY entity_id`,
    )
    .all();
  const rename = db.query(
    `UPDATE map_entities SET display_name = ?, updated_at = ? WHERE entity_id = ?`,
  );

  let renamed = 0;
  const missing: string[] = [];
  const at = now();
  db.transaction(() => {
    for (const row of rows) {
      const state = byId.get(row.entity_id);
      if (!state) {
        missing.push(row.entity_id);
        continue;
      }
      if (row.named_by !== null) continue;
      const houseName = houseDisplayName(state);
      if (houseName !== row.display_name) {
        rename.run(houseName, at, row.entity_id);
        renamed += 1;
      }
    }
  })();

  return {
    inserted: seeded.inserted,
    existing: seeded.existing,
    renamed,
    missing,
  };
}

function auditPanel(
  db: DB,
  action: string,
  target: string,
  meta: Record<string, unknown>,
): void {
  audit(db, PANEL_ACTOR, action, target, meta);
}

async function panelBody(ctx: PanelApiCtx): Promise<Record<string, unknown>> {
  const value = await ctx.body();
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('expected a JSON object');
  }
  return value as Record<string, unknown>;
}

/**
 * The login-free panel commands only what its own state shows. A row the Map
 * hides, or one not yet placed on it, is no device to that route: it is not
 * found, the house hears nothing and nothing is audited. The rule is the one
 * the panel's state is built from (mapEntities' visible rows), so the two can
 * never disagree about what is on the wall.
 */
function panelDevice(db: DB, entityId: unknown): void {
  const row = entity(db, entityId);
  if (!mapEntities(db, true).some(shown => shown.entity_id === row.entity_id)) {
    throw notFound('no such map device');
  }
}

function floorIdParam(value: unknown): number {
  const parsed = typeof value === 'string' && /^\d+$/.test(value)
    ? Number(value)
    : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw badRequest('invalid floor id');
  return parsed;
}

function nameField(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw badRequest(`${label} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > 60) throw badRequest(`${label} is too long`);
  return trimmed;
}

function roomBody(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) {
    throw badRequest(message);
  }
  return value as Record<string, unknown>;
}

function rejectKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown) throw badRequest(`${unknown} cannot be changed here`);
}

function directionField(value: unknown): 'up' | 'down' {
  if (value !== 'up' && value !== 'down') throw badRequest('direction must be up or down');
  return value;
}

function newRoomId(db: DB, label: string): string {
  const base = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
    .replace(/-+$/g, '') || 'room';
  const taken = new Set([
    ...listRoomRows(db).map((room) => room.id),
    ...AREAS.map((area) => area.id),
  ]);
  let candidate = base;
  let suffix = 2;
  while (taken.has(candidate)) {
    const tail = `-${suffix}`;
    candidate = `${base.slice(0, 64 - tail.length).replace(/-+$/g, '')}${tail}`;
    suffix += 1;
  }
  return candidate;
}

function createFloor(db: DB, input: unknown): MapFloorRow {
  const body = roomBody(input, 'expected a floor object');
  rejectKeys(body, ['name']);
  const name = nameField(body.name, 'floor name');
  const floor = db.query<{ next: number }, []>(
    'SELECT COALESCE(MAX(floor), 0) + 1 AS next FROM map_floors',
  ).get()!.next;
  const sort = db.query<{ next: number }, []>(
    'SELECT COALESCE(MAX(sort), -1) + 1 AS next FROM map_floors',
  ).get()!.next;
  db.query('INSERT INTO map_floors (floor, name, sort) VALUES (?, ?, ?)')
    .run(floor, name, sort);
  return findFloor(db, floor)!;
}

function editFloor(db: DB, floor: number, input: unknown): MapFloorRow {
  const current = findFloor(db, floor);
  if (!current) throw notFound('no such floor');
  const body = roomBody(input, 'expected a floor change');
  rejectKeys(body, ['name', 'direction']);
  if (!Object.keys(body).length) throw badRequest('say what should change');
  const name = 'name' in body ? nameField(body.name, 'floor name') : current.name;
  let swap: { other: number; sort: number; otherSort: number } | null = null;
  if ('direction' in body) {
    const direction = directionField(body.direction);
    const ordered = listFloorRows(db);
    const index = ordered.findIndex((row) => row.floor === floor);
    const other = ordered[index + (direction === 'up' ? -1 : 1)];
    if (other) swap = { other: other.floor, sort: other.sort, otherSort: current.sort };
  }
  db.transaction(() => {
    db.query('UPDATE map_floors SET name = ? WHERE floor = ?').run(name, floor);
    if (swap) {
      const update = db.query('UPDATE map_floors SET sort = ? WHERE floor = ?');
      update.run(swap.sort, floor);
      update.run(swap.otherSort, swap.other);
    }
  }).immediate();
  return findFloor(db, floor)!;
}

function removeFloor(db: DB, floor: number): MapFloorRow {
  const current = findFloor(db, floor);
  if (!current) throw notFound('no such floor');
  const rooms = listRoomRows(db).filter((room) => room.floor === floor);
  if (rooms.length > 0) throw badRequest('move or remove the rooms on this floor first');
  const total = listFloorRows(db).length;
  if (total <= 1) throw badRequest('keep at least one floor');
  const used = db.query<{ n: number }, [number]>(
    'SELECT COUNT(*) AS n FROM map_entities WHERE floor = ?',
  ).get(floor)!.n;
  if (used > 0) throw badRequest('move or remove the devices on this floor first');
  db.query('DELETE FROM map_floors WHERE floor = ?').run(floor);
  return current;
}

function createRoom(db: DB, input: unknown): MapRoomRow {
  const body = roomBody(input, 'expected a room object');
  rejectKeys(body, ['label', 'floor']);
  const label = nameField(body.label, 'room name');
  if (typeof body.floor !== 'number' || !Number.isSafeInteger(body.floor)
    || !findFloor(db, body.floor)) {
    throw badRequest('floor must be a known floor');
  }
  const floor = body.floor;
  const id = newRoomId(db, label);
  const sort = db.query<{ next: number }, [number]>(
    'SELECT COALESCE(MAX(sort), -1) + 1 AS next FROM map_rooms WHERE floor = ?',
  ).get(floor)!.next;
  db.query('INSERT INTO map_rooms (id, label, floor, sort) VALUES (?, ?, ?, ?)')
    .run(id, label, floor, sort);
  return findRoomRow(db, id)!;
}

function editRoom(db: DB, id: string, input: unknown): MapRoomRow {
  const current = findRoomRow(db, id);
  if (!current) throw notFound('no such room');
  const body = roomBody(input, 'expected a room change');
  rejectKeys(body, ['label', 'floor', 'direction']);
  if (!Object.keys(body).length) throw badRequest('say what should change');
  const label = 'label' in body ? nameField(body.label, 'room name') : current.label;
  let floor = current.floor;
  let sort = current.sort;
  let moved = false;
  if ('floor' in body) {
    if (typeof body.floor !== 'number' || !Number.isSafeInteger(body.floor)
      || !findFloor(db, body.floor)) {
      throw badRequest('floor must be a known floor');
    }
    if (body.floor !== current.floor) {
      floor = body.floor;
      moved = true;
      sort = db.query<{ next: number }, [number]>(
        'SELECT COALESCE(MAX(sort), -1) + 1 AS next FROM map_rooms WHERE floor = ?',
      ).get(floor)!.next;
    }
  }
  let swap: { other: string; sort: number; otherSort: number } | null = null;
  if ('direction' in body) {
    if (moved) throw badRequest('move a room or change its order, not both');
    const direction = directionField(body.direction);
    const ordered = listRoomRows(db)
      .filter((room) => room.floor === floor)
      .toSorted((left, right) => left.sort - right.sort || left.id.localeCompare(right.id));
    const index = ordered.findIndex((room) => room.id === id);
    const other = ordered[index + (direction === 'up' ? -1 : 1)];
    if (other) swap = { other: other.id, sort: other.sort, otherSort: current.sort };
  }
  db.transaction(() => {
    db.query('UPDATE map_rooms SET label = ?, floor = ?, sort = ? WHERE id = ?')
      .run(label, floor, sort, id);
    if (swap) {
      const update = db.query('UPDATE map_rooms SET sort = ? WHERE id = ?');
      update.run(swap.sort, id);
      update.run(swap.otherSort, swap.other);
    }
    if (moved) {
      db.query('UPDATE map_entities SET floor = ? WHERE room = ?').run(floor, id);
    }
  }).immediate();
  return findRoomRow(db, id)!;
}

function removeRoom(db: DB, id: string): MapRoomRow {
  const current = findRoomRow(db, id);
  if (!current) throw notFound('no such room');
  const at = now();
  db.transaction(() => {
    db.query(
      `UPDATE map_entities
          SET room = NULL, floor = NULL, x = NULL, y = NULL,
              room_x = NULL, room_y = NULL, placed_by = NULL, updated_at = ?
        WHERE room = ?`,
    ).run(at, id);
    db.query('UPDATE map_spells SET zone = NULL WHERE zone = ?').run(id);
    db.query('DELETE FROM map_dog_sightings WHERE room = ?').run(id);
    db.query('DELETE FROM map_rooms WHERE id = ?').run(id);
  }).immediate();
  return current;
}

async function panelApi(ctx: PanelApiCtx): Promise<Response | null> {
  if (ctx.method === 'GET' && ctx.subPath === '/state') {
    const client = await homeAssistant();
    return json(anonymousPanelState(ctx.db, client));
  }

  if (ctx.method === 'POST' && ctx.subPath === '/toggle') {
    const nets = wallNets() ?? '127.0.0.1,::1';
    if (!inNets(ctx.ip || '127.0.0.1', nets)) throw notFound();
    const body = await panelBody(ctx);
    // The wall asks for the state its control names (ISC-190). A body with no
    // state still toggles: after a deploy the wall runs the previous build's
    // page, which sends none, for up to five minutes.
    if (body.state !== undefined && body.state !== 'on' && body.state !== 'off') {
      throw badRequest('state must be on or off');
    }
    panelDevice(ctx.db, body.entity_id);
    const result = await toggle(ctx.db, 'panel', body.entity_id, {
      personId: 'panel', clientId: body.client_id, controlToken: body.control_token,
    }, body.state);
    auditPanel(ctx.db, 'map.panel.toggle', String(body.entity_id), { ...result });
    return json(result);
  }

  if (ctx.method === 'POST' && ctx.subPath === '/media') {
    const nets = wallNets() ?? '127.0.0.1,::1';
    if (!inNets(ctx.ip || '127.0.0.1', nets)) throw notFound();
    const body = await panelBody(ctx);
    panelDevice(ctx.db, body.entity_id);
    const result = await media(ctx.db, 'panel', body.entity_id, body.action, {
      personId: 'panel', clientId: body.client_id, controlToken: body.control_token,
    });
    auditPanel(ctx.db, 'map.panel.media', String(body.entity_id), {
      action: body.action,
      ...result,
    });
    return json(result);
  }

  // The wall's TV remote (run ISA burrow-wall-map ISC-23 to 25): the phone's
  // command at kid level. A screen a parent kept for grown-ups is refused here
  // exactly as it is for a child signed in on a phone, before the house hears it.
  if (ctx.method === 'POST' && ctx.subPath === '/remote') {
    const nets = wallNets() ?? '127.0.0.1,::1';
    if (!inNets(ctx.ip || '127.0.0.1', nets)) throw notFound();
    const body = await panelBody(ctx);
    const command = mapRemoteCommand(body.command);
    panelDevice(ctx.db, body.entity_id);
    const controlled = await remote(ctx.db, 'panel', false, body.entity_id, command, {
      personId: 'panel', clientId: body.client_id, controlToken: body.control_token,
    });
    auditPanel(ctx.db, 'map.panel.remote', controlled.remoteId, {
      command,
      ...controlled.result,
    });
    return json(controlled.response);
  }

  if (ctx.method === 'POST' && ctx.subPath === '/spells/cast') {
    const nets = wallNets() ?? '127.0.0.1,::1';
    if (!inNets(ctx.ip || '127.0.0.1', nets)) throw notFound();
    const body = await panelBody(ctx);
    const cast = await castSpell(ctx.db, 'panel', body, false, {
      personId: 'panel', clientId: body.client_id, controlToken: body.control_token,
    });
    auditPanel(
      ctx.db,
      'map.panel.spell.cast',
      cast.spell.entity_id,
      { verb: cast.verb, ...cast.result },
    );
    return json(cast.result);
  }

  if (ctx.method === 'GET' && ctx.subPath.startsWith('/snapshot/')) {
    const entityId = decodeURIComponent(ctx.subPath.slice('/snapshot/'.length));
    panelDevice(ctx.db, entityId);
    return snapshot(ctx.db, entityId);
  }

  // The lanes' wall routes, each only while its lane is on (wall beats Skylight, foundation A-R1).
  return firstPanelAnswer(ctx, () => null, [[timerStart, timerStart.timerStartPanelApi]]);
}

export const map: BurrowModule = {
  id: 'map',
  title: 'Rooms',
  nav: {
    label: 'Rooms',
    glyph: '🗺',
    href: '/map',
    order: 60,
  },

  migrations: [
    {
      name: 'map/001_map.sql',
      sql: readFileSync(join(import.meta.dir, 'schema.sql'), 'utf8'),
    },
    {
      name: 'map/002_hero.sql',
      sql: readFileSync(join(import.meta.dir, 'migrations', '002_hero.sql'), 'utf8'),
    },
    {
      name: 'map/003_named_by.sql',
      sql: readFileSync(
        join(import.meta.dir, 'migrations', '003_named_by.sql'),
        'utf8',
      ),
    },
    {
      name: 'map/004_spells.sql',
      sql: readFileSync(
        join(import.meta.dir, 'migrations', '004_spells.sql'),
        'utf8',
      ),
    },
    {
      name: 'map/005_dogs.sql',
      sql: readFileSync(
        join(import.meta.dir, 'migrations', '005_dogs.sql'),
        'utf8',
      ),
    },
    {
      name: 'map/006_zones.sql',
      sql: readFileSync(
        join(import.meta.dir, 'migrations', '006_zones.sql'),
        'utf8',
      ),
    },
    {
      name: 'map/007_remote.sql',
      sql: readFileSync(
        join(import.meta.dir, 'migrations', '007_remote.sql'),
        'utf8',
      ),
    },
    {
      name: 'map/008_drop_oath.sql',
      sql: readFileSync(join(import.meta.dir, 'migrations', '008_drop_oath.sql'), 'utf8'),
    },
    {
      name: 'map/009_house_plan',
      sql: 'SELECT 1;', // Retired placement projection, kept for ledger history.
    },
    {
      name: 'map/010_roomier_plan',
      sql: 'SELECT 1;', // Retired placement projection, kept for ledger history.
    },
    {
      name: 'map/011_same_walls',
      sql: 'SELECT 1;', // Retired placement projection, kept for ledger history.
    },
    {
      name: 'map/012_wall_expansion',
      sql: 'SELECT 1;', // Retired placement projection, kept for ledger history.
    },
    {
      name: 'map/013_rooms.sql',
      sql: readFileSync(join(import.meta.dir, 'migrations', '013_rooms.sql'), 'utf8'),
    },
    {
      name: 'map/014_map_meta.sql',
      sql: readFileSync(join(import.meta.dir, 'migrations', '014_map_meta.sql'), 'utf8'),
    },
  ],

  routes: [
    dinnerRoute,
    ...houseControlRoutes({ homeAssistant, current: currentHomeAssistant, person: mine,
      actor: ctx => actorKey(ctx.actor), spells: visibleMapSpells,
      devices: (db, client, adults) => mapEntities(db, true).map(row => mapDevice(row, client?.getState(row.entity_id), client, adults)),
    }),
    {
      method: 'GET',
      path: '/state',
      scope: 'map:read',
      handler: async (ctx) => {
        mine(ctx);
        const house = await homeAssistant();
        const dinner = dinnerControl(ctx, house);
        return { ...state(ctx.db, house, new Date(), isAdmin(ctx.actor)), ...(dinner ? { dinner } : {}) };
      },
    },
    {
      method: 'POST',
      path: '/toggle',
      scope: 'map:write',
      handler: async (ctx) => {
        const body = await ctx.body<Record<string, unknown>>();
        const result = await toggle(ctx.db, actorKey(ctx.actor), body?.entity_id, {
          personId: mine(ctx), clientId: body?.client_id, controlToken: body?.control_token,
        });
        audit(ctx.db, ctx.actor, 'map.toggle', String(body?.entity_id), { ...result });
        return result;
      },
    },
    {
      method: 'POST',
      path: '/media',
      scope: 'map:write',
      handler: async (ctx) => {
        const body = await ctx.body<Record<string, unknown>>();
        const result = await media(
          ctx.db,
          actorKey(ctx.actor),
          body?.entity_id,
          body?.action,
          { personId: mine(ctx), clientId: body?.client_id, controlToken: body?.control_token },
        );
        audit(ctx.db, ctx.actor, 'map.media', String(body?.entity_id), {
          action: body?.action,
          ...result,
        });
        return result;
      },
    },
    {
      method: 'POST',
      path: '/remote',
      scope: 'map:write',
      handler: async (ctx) => {
        const body = await ctx.body<Record<string, unknown>>();
        const command = mapRemoteCommand(body?.command);
        const controlled = await remote(
          ctx.db,
          actorKey(ctx.actor),
          isAdmin(ctx.actor),
          body?.entity_id,
          command,
          { personId: mine(ctx), clientId: body?.client_id, controlToken: body?.control_token },
        );
        audit(ctx.db, ctx.actor, 'map.remote', controlled.remoteId, {
          command,
          ...controlled.result,
        });
        return controlled.response;
      },
    },
    {
      method: 'GET',
      path: '/snapshot/:entityId',
      scope: 'map:read',
      handler: (ctx) => snapshot(ctx.db, ctx.params.entityId),
    },
    {
      method: 'GET',
      path: '/stream/:entityId',
      scope: 'map:read',
      handler: (ctx) => stream(ctx.db, ctx.params.entityId),
    },
    {
      method: 'GET',
      path: '/mapping',
      scope: 'map:read',
      admin: true,
      handler: async (ctx) => mapping(ctx.db, await homeAssistant()),
    },
    {
      method: 'POST',
      path: '/mapping',
      scope: 'map:write',
      admin: true,
      handler: async (ctx) => {
        const body = await ctx.body<Record<string, unknown>>();
        const updated = mappingValue(ctx.db, ctx.actor, body, await homeAssistant());
        audit(
          ctx.db,
          ctx.actor,
          'map.mapping',
          updated.entity.entity_id,
          updated.changed,
        );
        return updated.entity;
      },
    },
    {
      method: 'POST',
      path: '/mapping/refresh',
      scope: 'map:write',
      admin: true,
      handler: async (ctx) => {
        const report = await refreshMapping(ctx.db);
        audit(ctx.db, ctx.actor, 'map.refresh', null, {
          inserted: report.inserted,
          renamed: report.renamed,
          missing: report.missing.length,
        });
        return report;
      },
    },
    {
      method: 'POST',
      path: '/demo/reset',
      scope: 'map:write',
      admin: true,
      handler: (ctx) => {
        resetDemo(ctx.db);
        audit(ctx.db, ctx.actor, 'map.demo.reset', null, {});
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/spells',
      scope: 'map:write',
      admin: true,
      handler: async (ctx) => {
        const spell = await addSpell(ctx.db, await ctx.body<unknown>());
        audit(ctx.db, ctx.actor, 'map.spell.add', spell.entity_id, {
          id: spell.id,
          cast_by: spell.cast_by,
        });
        return spell;
      },
    },
    {
      method: 'POST',
      path: '/spells/cast',
      scope: 'map:write',
      handler: async (ctx) => {
        const body = await ctx.body<Record<string, unknown>>();
        const cast = await castSpell(
          ctx.db,
          actorKey(ctx.actor),
          body,
          isAdmin(ctx.actor),
          { personId: mine(ctx), clientId: body?.client_id, controlToken: body?.control_token },
        );
        audit(ctx.db, ctx.actor, 'map.spell.cast', cast.spell.entity_id, {
          verb: cast.verb,
          ...cast.result,
        });
        return cast.result;
      },
    },
    {
      method: 'PATCH',
      path: '/spells/:id',
      scope: 'map:write',
      admin: true,
      handler: async (ctx) => {
        const updated = editSpell(
          ctx.db,
          spellId(ctx.params.id),
          await ctx.body<unknown>(),
        );
        audit(
          ctx.db,
          ctx.actor,
          'map.spell.edit',
          updated.spell.entity_id,
          updated.changed,
        );
        return updated.spell;
      },
    },
    {
      method: 'DELETE',
      path: '/spells/:id',
      scope: 'map:write',
      admin: true,
      handler: (ctx) => {
        const removed = removeSpell(ctx.db, spellId(ctx.params.id));
        audit(ctx.db, ctx.actor, 'map.spell.remove', removed.entity_id, {
          id: removed.id,
        });
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/floors',
      scope: 'map:write',
      admin: true,
      handler: async (ctx) => {
        const floor = createFloor(ctx.db, await ctx.body<unknown>());
        audit(ctx.db, ctx.actor, 'map.floor.add', String(floor.floor), {
          name: floor.name,
        });
        return { ok: true, floor };
      },
    },
    {
      method: 'PATCH',
      path: '/floors/:floor',
      scope: 'map:write',
      admin: true,
      handler: async (ctx) => {
        const floor = editFloor(
          ctx.db,
          floorIdParam(ctx.params.floor),
          await ctx.body<unknown>(),
        );
        audit(ctx.db, ctx.actor, 'map.floor.edit', String(floor.floor), {
          name: floor.name,
          sort: floor.sort,
        });
        return { ok: true, floor };
      },
    },
    {
      method: 'DELETE',
      path: '/floors/:floor',
      scope: 'map:write',
      admin: true,
      handler: (ctx) => {
        const floor = removeFloor(ctx.db, floorIdParam(ctx.params.floor));
        audit(ctx.db, ctx.actor, 'map.floor.remove', String(floor.floor), {
          name: floor.name,
        });
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/rooms',
      scope: 'map:write',
      admin: true,
      handler: async (ctx) => {
        const room = createRoom(ctx.db, await ctx.body<unknown>());
        audit(ctx.db, ctx.actor, 'map.room.add', room.id, {
          label: room.label,
          floor: room.floor,
        });
        return { ok: true, room };
      },
    },
    {
      method: 'PATCH',
      path: '/rooms/:id',
      scope: 'map:write',
      admin: true,
      handler: async (ctx) => {
        const room = editRoom(ctx.db, ctx.params.id, await ctx.body<unknown>());
        audit(ctx.db, ctx.actor, 'map.room.edit', room.id, {
          label: room.label,
          floor: room.floor,
          sort: room.sort,
        });
        return { ok: true, room };
      },
    },
    {
      method: 'DELETE',
      path: '/rooms/:id',
      scope: 'map:write',
      admin: true,
      handler: (ctx) => {
        const room = removeRoom(ctx.db, ctx.params.id);
        audit(ctx.db, ctx.actor, 'map.room.remove', room.id, {
          label: room.label,
          floor: room.floor,
        });
        return { ok: true };
      },
    },
  ],

  widget: (_ctx: ViewCtx) => ({ candles: 0, quiet: true }),

  panel: (ctx: ViewCtx) => {
    warmHomeAssistant();
    const client = currentHomeAssistant();
    // The weather is lane D3's (`weather.ts`); while it is off the block is the house state alone.
    return withLaneFields(anonymousPanelState(
      ctx.db,
      client,
      ctx.today,
    ), [['weather', weather, () => weather.panelWeather(ctx.db, client, ctx.today)]]);
  },

  panelApi,

  exportContent: exportMap,
  restore: restoreMap,
};
