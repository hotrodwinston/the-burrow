/**
 * THE HOUSE MODEL — every openHAB item, the room its own semantic model puts it
 * in, and the mark it owns on the Burrow map.
 *
 * The wall never reads openHAB item names from its own guess alone: an item is
 * named by the client's `deriveItemEntities`, and a Keeper can then say "this
 * item is the kitchen ceiling light" on one page. That answer is stored twice,
 * because the two halves answer two different questions:
 *
 *   `map_entities`          what the map draws: its room, its name, its mark
 *   `BURROW_OPENHAB_ITEMS`  which openHAB item that mark commands
 *
 * Writing both is the point of this module: a Keeper never edits the JSON by
 * hand again, and a mark can never end up placed but unable to reach its item.
 *
 * The read is one `GET /rest/items`. The semantic model lives in openHAB's item
 * tags and group membership, and its REST answer carries that metadata, so no
 * second call and no token is needed per row. An openHAB that cannot be reached
 * is an answer, not an exception: the page still explains itself.
 */
import type { DB } from './db.ts';
import type { Actor } from './auth.ts';
import { badRequest } from './lib/http.ts';
import { now } from './lib/ids.ts';
import {
  deriveItemEntities,
  isOpenHabTarget,
  markRuleConflicts,
  openHabConfig,
  openHabItemMap,
  readOpenHabRules,
  stateFromItem,
  type OpenHabItem,
  type OpenHabRuleTarget,
} from './openhab.ts';
import { deriveMapKind } from './modules/map/seed.ts';
import { findRoom, listRooms } from './modules/map/rooms.ts';
import { saveIntegrationSettings } from './integrations.ts';

/** The kinds the map can draw. A kind with no mark is an item the wall ignores. */
export type HouseModelKind = 'light' | 'switch' | 'media' | 'camera' | 'door' | 'motion' | 'temp';
export type HouseActionDomain = 'scene' | 'script' | 'automation';

export type HouseModelRoom = { id: string; label: string; floor: number };

export type HouseModelItem = {
  /** The openHAB item name. */
  item: string;
  /** The item's own label, or its name when it has none. */
  label: string;
  type: string;
  /** The Location group the item sits under, by label. Null when it has none. */
  location: string | null;
  /** Where that location came from: openHAB's semantic metadata, or its groups. */
  location_from: 'semantics' | 'group' | null;
  /** openHAB's own class for the item: a Location is a room, not a device. */
  semantics_class: 'Location' | 'Equipment' | 'Point' | null;
  /** The mark the wall gives this item, or null when the wall does not draw it. */
  entity_id: string | null;
  kind: HouseModelKind | null;
  /** An Automation action this item can run, or null when it is not one. */
  action: HouseActionDomain | null;
  /** The mark's room on the map, or null while it is unsorted. */
  room: string | null;
  /** The mark's name on the map, or null when no row exists yet. */
  display_name: string | null;
  /** True when the household mapped this item by hand already. */
  mapped: boolean;
};

export type HouseModelRule = OpenHabRuleTarget & { in_automations: boolean };

export type HouseModel = {
  transport: 'openhab' | 'home-assistant' | 'demo';
  base_url: string | null;
  reachable: boolean | null;
  problem: string | null;
  rooms: HouseModelRoom[];
  items: HouseModelItem[];
  /** openHAB rules, which can be added directly as Automations. */
  rules: HouseModelRule[];
  counts: { items: number; drawable: number; placed: number; actions: number };
  checked_at: string;
};

export type OpenHabActionTargetItem = { name: string; label: string; type: string };
export type OpenHabActionTargetRule = OpenHabRuleTarget;
export type OpenHabActionTargets = {
  transport: 'openhab' | 'home-assistant' | 'demo';
  reachable: boolean | null;
  problem: string | null;
  items: OpenHabActionTargetItem[];
  rules: OpenHabActionTargetRule[];
};

/** openHAB target types that accept an ON command. */
const ACTION_ITEM_TYPES = new Set(['Switch', 'Dimmer', 'Color']);
const ACTION_ENTITY = /^(scene|script|automation)\.[a-z0-9_]+$/;

type ModelItem = OpenHabItem & {
  /** openHAB's semantic class, e.g. `Location_Indoor_Room_Kitchen`. */
  semantics?: string;
};

type ModelRead = {
  items: ModelItem[];
  problem: string | null;
};

type ModelOptions = {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

const ITEMS_TIMEOUT_MS = 8_000;
const MAX_BODY = 8_000_000;
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const ITEM_NAME = /^[A-Za-z0-9_]{1,120}$/;
const MAX_NAME = 80;

/** The domain each kind of mark lives in. A mark whose id disagrees is refused. */
const DOMAIN_FOR_KIND: Record<HouseModelKind, string> = {
  light: 'light',
  switch: 'switch',
  media: 'media_player',
  camera: 'camera',
  door: 'binary_sensor',
  motion: 'binary_sensor',
  temp: 'sensor',
};

/** Strip any user:password a household put in the URL: this response is a page. */
function safeBaseUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    url.username = '';
    url.password = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return baseUrl.replace(/\/\/[^/@]*@/, '//');
  }
}

function transportOf(env: Record<string, string | undefined>): HouseModel['transport'] {
  if (env.BURROW_OPENHAB_URL?.trim()) return 'openhab';
  if (env.BURROW_HASS_URL?.trim()) return 'home-assistant';
  return 'demo';
}

/** The semantic class's first word: `Location`, `Equipment`, `Point`, or null. */
function semanticClass(item: ModelItem): string | null {
  const value = item.semantics?.trim();
  if (!value) return null;
  const [first] = value.split('_');
  return first || null;
}

/**
 * One bounded read of openHAB's inventory. The fields asked for are the ones the
 * page shows and the model needs; `state` is left out on purpose, because an
 * image item's state can be megabytes and this page draws no readings.
 */
async function readItems(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ModelRead> {
  const root = baseUrl.replace(/\/+$/, '');
  const url = `${root}/rest/items?metadata=semantics&fields=name,label,type,tags,groupNames,metadata`;
  try {
    let response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    // An older openHAB may refuse the selector. The plain list still carries tags
    // and group membership, which is enough to name a location.
    if (!response.ok) {
      response = await fetchImpl(`${root}/rest/items`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    }
    if (!response.ok) {
      return { items: [], problem: `openHAB answered ${response.status} for /rest/items` };
    }
    const text = await response.text();
    if (text.length > MAX_BODY) {
      return { items: [], problem: 'openHAB answered with more than this page will read' };
    }
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      return { items: [], problem: 'openHAB did not answer with a list of items' };
    }
    const items: ModelItem[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const value = entry as Record<string, unknown>;
      if (typeof value.name !== 'string') continue;
      const tags = Array.isArray(value.tags)
        ? value.tags.filter((tag): tag is string => typeof tag === 'string')
        : [];
      const groupNames = Array.isArray(value.groupNames)
        ? value.groupNames.filter((name): name is string => typeof name === 'string')
        : [];
      const metadata = value.metadata && typeof value.metadata === 'object'
        ? value.metadata as Record<string, unknown>
        : undefined;
      const semanticsEntry = metadata?.semantics && typeof metadata.semantics === 'object'
        ? metadata.semantics as Record<string, unknown>
        : undefined;
      items.push({
        name: value.name,
        type: typeof value.type === 'string' ? value.type : '',
        state: typeof value.state === 'string' ? value.state : '',
        label: typeof value.label === 'string' ? value.label : undefined,
        tags,
        groupNames,
        semantics: typeof semanticsEntry?.value === 'string' ? semanticsEntry.value : undefined,
      });
    }
    return { items, problem: null };
  } catch {
    // The thrown value can name the endpoint and a token; say only what happened.
    return { items: [], problem: 'openHAB could not be reached from this server' };
  }
}

/**
 * The location an item belongs to: the first group up its group chain that
 * openHAB's model calls a Location. Without semantics, the outermost group's
 * label is the best answer, marked as such so the page can say where it came from.
 */
function locationOf(
  item: ModelItem,
  byName: ReadonlyMap<string, ModelItem>,
): { label: string; from: 'semantics' | 'group' } | null {
  const seen = new Set<string>([item.name]);
  let frontier = (item.groupNames ?? []).filter((name) => !seen.has(name));
  let outermost: ModelItem | null = null;
  for (let depth = 0; depth < 5 && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const name of frontier) {
      if (seen.has(name)) continue;
      seen.add(name);
      const group = byName.get(name);
      if (!group) continue;
      if (semanticClass(group) === 'Location') {
        return { label: group.label?.trim() || group.name, from: 'semantics' };
      }
      outermost = group;
      for (const parent of group.groupNames ?? []) {
        if (!seen.has(parent)) next.push(parent);
      }
    }
    frontier = next;
  }
  if (outermost && semanticClass(outermost) === null) {
    return { label: outermost.label?.trim() || outermost.name, from: 'group' };
  }
  return null;
}

async function readModel(options: ModelOptions): Promise<{ model: ModelRead; config: ReturnType<typeof openHabConfig> }> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? ITEMS_TIMEOUT_MS;
  const config = openHabConfig(env);
  if (!config) return { model: { items: [], problem: null }, config };
  const model = await readItems(config.baseUrl, config.token, fetchImpl, timeoutMs);
  return { model, config };
}

/**
 * What the wall draws this item as. The read leaves `state` out to keep the
 * payload small, so a temperature's device class comes from its type here: an
 * unparsed reading is still a temperature, not an unknown thing.
 */
function kindFor(item: ModelItem, entityId: string | null, at: string): HouseModelKind | null {
  if (!entityId) return null;
  const state = stateFromItem(item, entityId, at);
  if (item.type === 'Number:Temperature') state.attributes.device_class = 'temperature';
  return (deriveMapKind(state) as HouseModelKind | undefined) ?? null;
}

type EntityRow = { entity_id: string; room: string | null; display_name: string | null };

function entityRows(db: DB): Map<string, EntityRow> {
  const rows = db
    .query<EntityRow, []>('SELECT entity_id, room, display_name FROM map_entities')
    .all();
  return new Map(rows.map((row) => [row.entity_id, row]));
}

/**
 * Every openHAB item, the room openHAB puts it in, and the mark it owns here.
 * Read only: one openHAB call and one SQLite read.
 */
export async function houseModel(db: DB, options: ModelOptions = {}): Promise<HouseModel> {
  const env = options.env ?? process.env;
  const { model, config } = await readModel(options);
  const at = now();

  let problem = model.problem;
  let overrides: Record<string, string> = {};
  try {
    overrides = openHabItemMap(env);
  } catch {
    problem = problem ?? 'BURROW_OPENHAB_ITEMS is not valid JSON of entity ids to item names';
  }

  let rules: OpenHabRuleTarget[] = [];
  if (config && !model.problem) {
    const readRules = await readOpenHabRules(
      config.baseUrl,
      config.token,
      options.fetchImpl ?? fetch,
      options.timeoutMs ?? ITEMS_TIMEOUT_MS,
    );
    rules = readRules.rules;
    if (readRules.problem) problem = problem ?? readRules.problem;
  }

  const byName = new Map(model.items.map((item) => [item.name, item]));
  const derived = deriveItemEntities(
    model.items.map((item) => ({ name: item.name, type: item.type, label: item.label })),
    overrides,
  );
  rules = markRuleConflicts(rules, derived);
  const spellEntities = new Set(
    db.query<{ entity_id: string }, []>('SELECT entity_id FROM map_spells').all()
      .map((row) => row.entity_id),
  );
  const rows = entityRows(db);
  const explicitEntities = new Set(Object.keys(overrides));

  const items: HouseModelItem[] = model.items
    .map((item) => {
      const location = locationOf(item, byName);
      const entityId = derived.get(item.name) ?? null;
      const actionMatch = entityId ? ACTION_ENTITY.exec(entityId) : null;
      const action = actionMatch ? actionMatch[1] as HouseActionDomain : null;
      const kind = action ? null : kindFor(item, entityId, at);
      const row = entityId ? rows.get(entityId) : undefined;
      return {
        item: item.name,
        label: item.label?.trim() || item.name,
        type: item.type || 'item',
        location: location?.label ?? null,
        location_from: location?.from ?? null,
        semantics_class: semanticClass(item) as HouseModelItem['semantics_class'],
        entity_id: entityId,
        kind,
        action,
        room: row?.room ?? null,
        display_name: row?.display_name ?? null,
        mapped: entityId ? explicitEntities.has(entityId) && overrides[entityId] === item.name : false,
      };
    })
    .sort((a, b) => {
      const room = (a.location ?? '\uffff').localeCompare(b.location ?? '\uffff');
      return room !== 0 ? room : a.label.localeCompare(b.label);
    });

  return {
    transport: transportOf(env),
    base_url: config ? safeBaseUrl(config.baseUrl) : null,
    reachable: config ? model.problem === null : null,
    problem,
    rooms: listRooms(db).map((room) => ({ id: room.id, label: room.label, floor: room.floor })),
    items,
    rules: rules.map((rule) => ({ ...rule, in_automations: spellEntities.has(rule.entity_id) })),
    counts: {
      items: items.length,
      drawable: items.filter((item) => item.kind !== null).length,
      placed: items.filter((item) => item.room !== null).length,
      actions: items.filter((item) => item.action !== null).length,
    },
    checked_at: at,
  };
}

function actorId(actor: Actor): string | null {
  if (actor.kind === 'user') return actor.user.id;
  if (actor.kind === 'agent') return actor.id;
  return null;
}

export type HouseModelSave = {
  item: string;
  entity_id: string;
  display_name: string;
  room: string | null;
};

export type HouseModelSaved = {
  item: string;
  entity_id: string;
  display_name: string;
  room: string | null;
  floor: number | null;
};

/**
 * Place one openHAB item on the map and point that mark at the item.
 *
 * The item has to be in openHAB's answer right now, and its type has to be one
 * the map draws, or the save is refused with the reason: a mark the wall cannot
 * draw is worse than no mark, because it looks like a working control.
 */
export async function placeHouseModelItem(
  db: DB,
  actor: Actor,
  input: unknown,
  options: ModelOptions = {},
): Promise<HouseModelSaved> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('say which item to place');
  }
  const { item, entity_id: rawEntity, display_name: rawName, room: rawRoom } =
    input as Record<string, unknown>;
  if (typeof item !== 'string' || !ITEM_NAME.test(item)) {
    throw badRequest('item is not an openHAB item name');
  }
  if (typeof rawEntity !== 'string' || !ENTITY_ID.test(rawEntity)) {
    throw badRequest('the Burrow id must look like light.kitchen_ceiling');
  }
  const entityId = rawEntity;
  if (typeof rawName !== 'string' || !rawName.trim()) {
    throw badRequest('the name is required');
  }
  const displayName = rawName.trim();
  if (displayName.length > MAX_NAME) throw badRequest('the name is too long');
  if (rawRoom !== null && typeof rawRoom !== 'string') {
    throw badRequest('room must be a map room or null');
  }
  const roomId = rawRoom as string | null;
  const room = roomId === null ? undefined : findRoom(db, roomId);
  if (roomId !== null && !room) throw badRequest('room must be a map room or null');

  const current = await houseModel(db, options);
  const found = current.items.find((entry) => entry.item === item);
  if (!found) {
    throw badRequest(
      current.reachable === false
        ? 'openHAB could not be reached, so nothing was changed'
        : 'openHAB does not have that item',
    );
  }
  if (!found.kind) {
    throw badRequest('the wall does not draw this kind of item');
  }
  const domain = entityId.slice(0, entityId.indexOf('.'));
  if (domain !== DOMAIN_FOR_KIND[found.kind]) {
    throw badRequest(`a ${found.kind} mark must be named ${DOMAIN_FOR_KIND[found.kind]}.something`);
  }

  // One mark, one item. An id another item already owns is refused, never
  // taken: the second save used to win silently and leave the first item as
  // `_2`, which a Keeper never asked for and could not see happen.
  const owner = current.items.find((entry) => entry.entity_id === entityId);
  if (owner && owner.item !== item) {
    throw badRequest(`${entityId} already belongs to ${owner.label} (${owner.item})`);
  }

  const placedAt = now();
  const placedBy = actorId(actor);
  db.query(
    `INSERT INTO map_entities
       (entity_id, room, floor, x, y, kind, display_name, hidden,
        placed_by, updated_at, named_by)
     VALUES (?, ?, ?, NULL, NULL, ?, ?, 0, ?, ?, ?)
     ON CONFLICT(entity_id) DO UPDATE SET
       room = excluded.room,
       floor = excluded.floor,
       display_name = excluded.display_name,
       placed_by = excluded.placed_by,
       named_by = excluded.named_by,
       updated_at = excluded.updated_at`,
  ).run(
    entityId,
    room?.id ?? null,
    room?.floor ?? null,
    found.kind,
    displayName,
    placedBy,
    placedAt,
    placedBy,
  );

  // The mark and the item are one choice: store the mapping with the placement.
  const env = options.env ?? process.env;
  const map = { ...itemMapSafely(env), [entityId]: item };
  saveIntegrationSettings(db, { set: { BURROW_OPENHAB_ITEMS: JSON.stringify(map) }, clear: [] }, env);

  return {
    item,
    entity_id: entityId,
    display_name: displayName,
    room: room?.id ?? null,
    floor: room?.floor ?? null,
  };
}

/** The household's own map, or nothing when it is unset or unreadable. */
function itemMapSafely(env: Record<string, string | undefined>): Record<string, string> {
  try {
    return openHabItemMap(env);
  } catch {
    return {};
  }
}

/**
 * What a Keeper can bind an Automation action to: Switch/Dimmer/Color items
 * (which take ON) and openHAB rules (which run directly).
 */
export async function openHabActionTargets(options: ModelOptions = {}): Promise<OpenHabActionTargets> {
  const env = options.env ?? process.env;
  const { model, config } = await readModel(options);
  const transport = transportOf(env);
  if (!config) {
    return {
      transport,
      reachable: transport === 'openhab' ? false : null,
      problem: null,
      items: [],
      rules: [],
    };
  }
  const byName = new Map(model.items.map((item) => [item.name, item]));
  const items = model.items
    .filter((item) => ACTION_ITEM_TYPES.has(item.type) && semanticClass(item) !== 'Location')
    .map((item) => ({
      name: item.name,
      label: item.label?.trim() || byName.get(item.name)?.name || item.name,
      type: item.type,
    }))
    .toSorted((left, right) => left.label.localeCompare(right.label) || left.name.localeCompare(right.name));

  let rules: OpenHabActionTargetRule[] = [];
  let problem = model.problem;
  if (!model.problem) {
    const read = await readOpenHabRules(
      config.baseUrl,
      config.token,
      options.fetchImpl ?? fetch,
      options.timeoutMs ?? ITEMS_TIMEOUT_MS,
    );
    rules = read.rules;
    if (read.problem) problem = problem ?? read.problem;
  }
  rules = markRuleConflicts(rules, deriveItemEntities(model.items, itemMapSafely(env)));
  return {
    transport,
    reachable: model.problem === null,
    problem,
    items,
    rules,
  };
}

export type HouseActionBinding = {
  entity_id: string;
  target: string | null;
};

/** Bind one Automation action to an openHAB item or rule in BURROW_OPENHAB_ITEMS. */
export async function bindHouseAction(
  db: DB,
  input: unknown,
  options: ModelOptions = {},
): Promise<HouseActionBinding> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('say which action to bind');
  }
  const { entity_id: rawEntity, target: rawTarget } = input as Record<string, unknown>;
  if (typeof rawEntity !== 'string' || !ACTION_ENTITY.test(rawEntity)) {
    throw badRequest('entity_id must be a scene, script, or automation');
  }
  if (rawTarget !== null && (typeof rawTarget !== 'string' || !isOpenHabTarget(rawTarget))) {
    throw badRequest('target must be an openHAB item, rule:<uid>, or null');
  }
  const target = rawTarget as string | null;
  if (target !== null) {
    const available = await openHabActionTargets(options);
    if (available.reachable !== true) {
      throw badRequest(
        available.problem
          ? `openHAB could not be read, so nothing was changed: ${available.problem}`
          : 'openHAB could not be reached, so nothing was changed',
      );
    }
    if (target.startsWith('rule:')) {
      const uid = target.slice('rule:'.length);
      if (!available.rules.some((rule) => rule.uid === uid)) {
        throw badRequest('openHAB does not have that rule');
      }
    } else if (!available.items.some((item) => item.name === target)) {
      throw badRequest('choose an openHAB Switch, Dimmer, or Color item, or a rule');
    }
  }
  const env = options.env ?? process.env;
  const map = { ...itemMapSafely(env) };
  if (target === null) delete map[rawEntity];
  else map[rawEntity] = target;
  saveIntegrationSettings(db, { set: { BURROW_OPENHAB_ITEMS: JSON.stringify(map) }, clear: [] }, env);
  return { entity_id: rawEntity, target };
}

