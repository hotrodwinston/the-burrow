/**
 * THE HOUSE CLIENT, SPEAKING openHAB.
 *
 * The Burrow's modules (Map, Tasks' Zone Mode, the Owlery, dinner) call
 * one client through `sharedHomeAssistant()`. Those callers were written
 * against Home Assistant's entity + service model, and their entity ids
 * (`light.kitchen`, `media_player.living_room`) are stored in SQLite and
 * rendered by the client. So this file keeps that vocabulary and translates:
 *
 *   Home Assistant            openHAB
 *   ─────────────────────     ───────────────────────────────────────────────
 *   entity_id                 item name (see `itemFor`)
 *   GET  /api/states          GET  /rest/items
 *   POST /api/services/…      PUT  /rest/items/{name}/state  (plain text)
 *   WebSocket state_changed   GET  /rest/events  (Server-Sent Events)
 *
 * `OpenHabClient` deliberately mirrors `HomeAssistantClient`'s public methods
 * one for one, so `server/ha.ts` can hand it back from `sharedHomeAssistant()`
 * without a single module changing. Features openHAB cannot represent in the
 * same shape (Music Assistant queues, camera proxies, voice timers, a daily
 * weather forecast) throw a named, readable error or return the empty answer;
 * none of them invent data.
 *
 * Configuration
 *   BURROW_OPENHAB_URL    http://openhab.local:8080      (required)
 *   BURROW_OPENHAB_TOKEN  an API token from openHAB's profile page (required;
 *                         openHAB only needs a token when it is exposed, but
 *                         the Burrow always sends Bearer auth)
 *   BURROW_OPENHAB_ITEMS  optional JSON map, entity_id → item name, for names
 *                         the convention below cannot guess:
 *                         {"light.kitchen":"Kitchen_Ceiling_Light"}
 *   BURROW_OPENHAB_WEATHER_ITEM            Number:Temperature item, e.g. LocalWeather_Temperature
 *   BURROW_OPENHAB_WEATHER_CONDITION_ITEM  String item carrying openHAB's sky word
 *
 * The default name convention (documented in .env.example) turns
 * `light.living_room` into `LivingRoom_Light`: the object id in PascalCase,
 * then the domain in PascalCase, joined by an underscore.
 *
 * The convention cannot name what openHAB actually calls its items, because
 * openHAB item names carry no dot and often no domain word (`KitchenCeiling`,
 * `Front_Door`). So an item whose name does not read as an entity id is read
 * from its **type and label** instead: a Dimmer is `light.kitchen_ceiling`, a
 * Contact a door (or motion, by its label or tags) sensor, a Number:Temperature
 * a temperature, a Player a media player — and the label supplies the words the
 * wall shows. An item's own name still wins when it reads as an id, so a house
 * already named to the convention keeps the ids it has.
 */

import type {
  HACommandRefusal,
  HACommandResult,
  HAForecastDay,
  HAState,
  HASync,
} from './ha.ts';
import type { TimerIntent } from './modules/map/timer-start.ts';

/** Mirrors `HA_POLL_INTERVAL_MS` in `server/ha.ts`; SSE replaces polling when it is up. */
export const OPENHAB_POLL_INTERVAL_MS = 15_000;
/** Mirrors the client's reconnect ceiling. */
const OPENHAB_RECONNECT_MAX_MS = 60_000;
const OPENHAB_RECONNECT_BASE_MS = 1_000;
/** Mirrors the command guards in `server/ha.ts` (kept local to avoid an import cycle). */
const OPENHAB_ENTITY_COOLDOWN_MS = 1_500;
const OPENHAB_MOMENTARY_COOLDOWN_MS = 250;
const OPENHAB_ACTOR_LIMIT = 12;
const OPENHAB_MOMENTARY_ACTOR_LIMIT = 40;
const OPENHAB_ACTOR_WINDOW_MS = 10_000;

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const ACTION_ENTITY = /^(scene|script|automation)\.[a-z0-9_]+$/;
export const OPENHAB_ITEM_NAME = /^[A-Za-z0-9_]{1,120}$/;
export const OPENHAB_RULE_UID = /^(?!\.\.?$)[A-Za-z0-9_.-]{1,120}$/;
export type OpenHabRuleTarget = {
  uid: string;
  name: string;
  tags: string[];
  entity_id: string;
  enabled: boolean | null;
  status: string | null;
  status_detail: string | null;
  /** The openHAB item that already owns this Automation id, or null. */
  conflict: string | null;
};

function openHabRuleHash(uid: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < uid.length; index += 1) {
    hash ^= uid.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * The Automations entity id for one openHAB rule; the rule itself is stored as
 * `rule:<uid>`. A simple lowercase uid keeps its name. Any other uid gets a
 * slug plus a short stable hash, so different spellings do not share one id.
 */
export function openHabRuleEntityId(uid: string): string {
  if (/^[a-z0-9_]{1,80}$/.test(uid)) return `automation.rule_${uid}`;
  const slug = uid.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'rule';
  return `automation.rule_${slug}_${openHabRuleHash(uid)}`;
}

/** One bounded read of openHAB's rules, shared by the model, doctor, and target picker. */
export async function readOpenHabRules(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8_000,
): Promise<{ rules: OpenHabRuleTarget[]; problem: string | null }> {
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/rest/rules`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return { rules: [], problem: `openHAB answered ${response.status} for /rest/rules` };
    }
    const text = await response.text();
    if (text.length > 1_000_000) {
      return { rules: [], problem: 'openHAB answered with more rules than this page will read' };
    }
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      return { rules: [], problem: 'openHAB did not answer with a list of rules' };
    }
    const rules = parsed.flatMap((entry): OpenHabRuleTarget[] => {
      if (!entry || typeof entry !== 'object') return [];
      const value = entry as Record<string, unknown>;
      if (typeof value.uid !== 'string' || !OPENHAB_RULE_UID.test(value.uid)) return [];
      const uid = value.uid;
      const nested = value.statusInfo ?? value.status;
      const info = nested && typeof nested === 'object' && !Array.isArray(nested)
        ? nested as Record<string, unknown>
        : null;
      const status = typeof value.status === 'string' && value.status.trim()
        ? value.status.trim()
        : typeof info?.status === 'string' && info.status.trim()
          ? info.status.trim()
          : null;
      const rawDetail = typeof value.statusDetail === 'string' && value.statusDetail.trim()
        ? value.statusDetail.trim()
        : typeof info?.statusDetail === 'string' && info.statusDetail.trim()
          ? info.statusDetail.trim()
          : '';
      const description = typeof info?.description === 'string'
        ? info.description.trim().slice(0, 160)
        : '';
      return [{
        uid,
        name: typeof value.name === 'string' && value.name.trim() ? value.name.trim() : uid,
        tags: Array.isArray(value.tags)
          ? value.tags.filter((tag): tag is string => typeof tag === 'string')
          : [],
        entity_id: openHabRuleEntityId(uid),
        enabled: typeof value.enabled === 'boolean' ? value.enabled : null,
        status,
        status_detail: rawDetail && rawDetail !== 'NONE' ? rawDetail.slice(0, 80) : description || null,
        conflict: null,
      }];
    }).toSorted((left, right) => left.name.localeCompare(right.name) || left.uid.localeCompare(right.uid));
    return { rules, problem: null };
  } catch {
    return { rules: [], problem: 'openHAB rules could not be read' };
  }
}
/** Name the item that already uses a rule's Automation id, when one does. */
export function markRuleConflicts(
  rules: readonly OpenHabRuleTarget[],
  derived: ReadonlyMap<string, string>,
): OpenHabRuleTarget[] {
  const itemById = new Map<string, string>();
  for (const [item, id] of derived) itemById.set(id, item);
  return rules.map((rule) => {
    const conflict = itemById.get(rule.entity_id) ?? null;
    return conflict === rule.conflict ? rule : { ...rule, conflict };
  });
}

const ITEM_NAME = OPENHAB_ITEM_NAME;

/** A BURROW_OPENHAB_ITEMS value: an item name, or `rule:<uid>` to run a rule. */
export function isOpenHabTarget(value: string): boolean {
  return value.startsWith('rule:')
    ? OPENHAB_RULE_UID.test(value.slice('rule:'.length))
    : OPENHAB_ITEM_NAME.test(value);
}

/** Domains the rest of the app knows how to draw and command. */
const KNOWN_DOMAINS = new Set([
  'light', 'switch', 'camera', 'media_player', 'sensor', 'binary_sensor',
  'scene', 'script', 'automation', 'text', 'cover', 'weather',
]);
/** The words households actually put after the last underscore, read as domains. */
const DOMAIN_ALIAS: Readonly<Record<string, string>> = {
  mediaplayer: 'media_player', player: 'media_player',
  binarysensor: 'binary_sensor', contact: 'binary_sensor', door: 'binary_sensor', motion: 'binary_sensor',
  temperature: 'sensor', temp: 'sensor',
  dimmer: 'light', color: 'light',
  rollershutter: 'cover',
};
/** The domain an item's own type implies, when its name says nothing usable. */
const TYPE_DOMAIN: Readonly<Record<string, string>> = {
  Switch: 'switch',
  Dimmer: 'light',
  Color: 'light',
  Player: 'media_player',
  Contact: 'binary_sensor',
};
/** A Contact's own words, read for the device class openHAB does not carry. */
const MOTION_WORDS = /(?:^|\W)(motion|presence)(?:\W|$)/;
const WINDOW_WORDS = /(?:^|\W)window(?:\W|$)/;

export type OpenHabItem = {
  name: string;
  type: string;
  state: string;
  label?: string;
  stateDescription?: { pattern?: string; min?: number; max?: number; step?: number; readOnly?: boolean; options?: { value: string; label: string }[] };
  groupNames?: string[];
  tags?: string[];
  unit?: string;
};

export type OpenHabConfig = { baseUrl: string; token: string };

export type OpenHabOptions = {
  fetch?: typeof fetch;
  now?: () => number;
  setTimeout?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (handle: ReturnType<typeof setTimeout>) => void;
  setInterval?: (callback: () => void, delay: number) => ReturnType<typeof setInterval>;
  clearInterval?: (handle: ReturnType<typeof setInterval>) => void;
  /** entity_id → openHAB item name overrides. */
  items?: Record<string, string>;
  /** A Number:Temperature item for the wall's current reading. */
  temperatureItem?: string;
  /** A String item holding openHAB's sky word. */
  conditionItem?: string;
};

// ── configuration ────────────────────────────────────────────────────────────

/** The configured openHAB endpoint, or undefined when the app should stay in demo mode. */
export function openHabConfig(env: Record<string, string | undefined> = process.env): OpenHabConfig | undefined {
  const baseUrl = env.BURROW_OPENHAB_URL?.trim();
  const token = env.BURROW_OPENHAB_TOKEN?.trim();
  if (!baseUrl && !token) return undefined;
  if (!baseUrl || !token) throw new Error('openHAB configuration is incomplete');
  return { baseUrl, token };
}

/** The explicit entity → item map from `BURROW_OPENHAB_ITEMS`, or nothing. */
export function openHabItemMap(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const raw = env.BURROW_OPENHAB_ITEMS?.trim();
  if (!raw) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('BURROW_OPENHAB_ITEMS must be JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('BURROW_OPENHAB_ITEMS must be a JSON object');
  const out: Record<string, string> = {};
  for (const [entity, item] of Object.entries(parsed as Record<string, unknown>)) {
    if (!ENTITY_ID.test(entity)) throw new Error(`BURROW_OPENHAB_ITEMS: ${entity} is not an entity id`);
    if (typeof item !== 'string' || !isOpenHabTarget(item)) throw new Error(`BURROW_OPENHAB_ITEMS: ${item} is not an openHAB item name or rule:uid`);
    out[entity] = item;
  }
  return out;
}

const pascal = (segment: string): string =>
  segment
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join('');

/**
 * `light.living_room` → `LivingRoom_Light`.
 *
 * The convention is a convenience, not a promise: openHAB item names are
 * whatever the household chose, so any real installation should use
 * `BURROW_OPENHAB_ITEMS` for at least the devices it cares about.
 */
export function defaultItemFor(entityId: string): string {
  const dot = entityId.indexOf('.');
  if (dot <= 0) return entityId;
  const domain = entityId.slice(0, dot);
  const object = entityId.slice(dot + 1);
  return `${pascal(object)}_${pascal(domain)}`;
}

export function itemFor(entityId: string, env: Record<string, string | undefined> = process.env): string {
  return openHabItemMap(env)[entityId] ?? defaultItemFor(entityId);
}

/** The entity id an item's own name reads as, or undefined when it reads as none. */
function entityIdFromName(name: string): string | undefined {
  const match = /^(.+)_([A-Z][A-Za-z0-9]*)$/.exec(name);
  if (!match) return undefined;
  const raw = match[2]!.toLowerCase();
  const domain = DOMAIN_ALIAS[raw] ?? raw;
  if (!KNOWN_DOMAINS.has(domain)) return undefined;
  const object = match[1]!
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
  if (!ENTITY_ID.test(`${domain}.${object}`)) return undefined;
  return `${domain}.${object}`;
}

/** A label's words as an entity id's object: `Kitchen Ceiling` → `kitchen_ceiling`. */
function slugOf(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .replace(/^(?=\d)/, 'x');
}

/**
 * What the wall calls one openHAB item.
 *
 * The item's own name wins when it reads as an entity id (`Kitchen_Light` →
 * `light.kitchen`), so a house already named to the convention keeps the ids it
 * has. openHAB names have no dots and often no domain word (`KitchenCeiling`),
 * so otherwise the item's own **type and label** decide: a Dimmer is a light, a
 * Contact a door sensor, a Number:Temperature a temperature, a Player a media
 * player, and the label supplies the object id the wall shows. A plain Number
 * (power, a counter, a setpoint openHAB types as Number) is not a reading the
 * wall draws, so it is not given an id; a temperature is.
 */
export function entityIdForItem(item: Pick<OpenHabItem, 'name' | 'type' | 'label'>): string | undefined {
  const byName = entityIdFromName(item.name);
  if (byName) return byName;
  const base = slugOf(item.label?.trim() || '') || slugOf(item.name);
  if (!base) return undefined;
  if (item.type === 'Number:Temperature') return `sensor.${base}`;
  const domain = TYPE_DOMAIN[item.type];
  return domain ? `${domain}.${base}` : undefined;
}

/**
 * Name every item the wall can address.
 *
 * The household's explicit mapping is claimed first, then the ids the items'
 * own names give, then the ones their type and label give, so a new item can
 * never rename one that already had a good id. Two items that read as the same
 * id get `_2`, `_3`. The wall's client and the Keeper's Desk both call this, so
 * a page and the wall can never disagree about what a device is called.
 */
export function deriveItemEntities(
  items: Iterable<Pick<OpenHabItem, 'name' | 'type' | 'label'>>,
  overrides: Record<string, string> = {},
): Map<string, string> {
  const derived = new Map<string, string>();
  const taken = new Set<string>();
  const claim = (name: string, id: string): void => {
    if (derived.has(name) || taken.has(id)) return;
    taken.add(id);
    derived.set(name, id);
  };
  for (const [entity, name] of Object.entries(overrides)) {
    // Action bindings also live in BURROW_OPENHAB_ITEMS, but they point one
    // action at an item or rule. They must not rename that item or block the id
    // its own name or type gives it.
    if (/^(scene|script|automation)\./.test(entity) || name.startsWith('rule:')) continue;
    claim(name, entity);
  }
  const byName = new Map<string, Pick<OpenHabItem, 'name' | 'type' | 'label'>>();
  for (const item of items) byName.set(item.name, item);
  const names = [...byName.keys()].sort();
  for (const name of names) {
    const id = entityIdFromName(name);
    if (id) claim(name, id);
  }
  for (const name of names) {
    if (derived.has(name)) continue;
    const id = entityIdForItem(byName.get(name)!);
    if (!id) continue;
    let unique = id;
    let suffix = 2;
    while (taken.has(unique)) unique = `${id}_${suffix++}`;
    claim(name, unique);
  }
  return derived;
}

// ── openHAB state → Home Assistant state ─────────────────────────────────────

const SKY = new Map<string, string>([
  ['clear', 'sunny'], ['sunny', 'sunny'], ['clear-night', 'clear-night'],
  ['clouds', 'cloudy'], ['cloudy', 'cloudy'], ['partly-cloudy', 'partlycloudy'], ['partlycloudy', 'partlycloudy'],
  ['rain', 'rainy'], ['rainy', 'rainy'], ['shower', 'rainy'], ['drizzle', 'rainy'],
  ['pouring', 'pouring'], ['heavy-rain', 'pouring'],
  ['thunderstorm', 'lightning'], ['thunderstorm-rain', 'lightning-rainy'], ['lightning', 'lightning'], ['lightning-rainy', 'lightning-rainy'],
  ['snow', 'snowy'], ['snowy', 'snowy'], ['sleet', 'snowy-rainy'], ['snowy-rainy', 'snowy-rainy'], ['hail', 'hail'],
  ['fog', 'fog'], ['mist', 'fog'], ['haze', 'fog'], ['smoke', 'fog'], ['dust', 'fog'],
  ['windy', 'windy'], ['wind', 'windy'], ['exceptional', 'exceptional'],
]);

const numeric = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseFloat(value) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** HSB (openHAB Color: hue 0–360, sat 0–100, bright 0–100) → RGB 0–255. */
export function hsbToRgb(h: number, s: number, b: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.min(100, Math.max(0, s)) / 100;
  const val = Math.min(100, Math.max(0, b)) / 100;
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  const [r, g, bl] = hue < 60 ? [c, x, 0]
    : hue < 120 ? [x, c, 0]
      : hue < 180 ? [0, c, x]
        : hue < 240 ? [0, x, c]
          : hue < 300 ? [x, 0, c]
            : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((bl + m) * 255)];
}

const LIGHT_ON = new Set(['ON', 'on']);
const LIGHT_OFF = new Set(['OFF', 'off']);
const PLAYER: Record<string, string> = { PLAY: 'playing', PAUSE: 'paused', OFF: 'off', ON: 'on' };

/** A Contact says what it guards in its label or tags; openHAB has no device class. */
function contactDeviceClass(item: OpenHabItem): string {
  const words = `${item.label ?? ''} ${(item.tags ?? []).join(' ')}`.toLowerCase();
  if (MOTION_WORDS.test(words)) return 'motion';
  if (WINDOW_WORDS.test(words)) return 'window';
  return 'door';
}

/**
 * One openHAB item as the Home Assistant-ish `HAState` the rest of the app
 * already reads. Numbers keep their unit as `unit_of_measurement`, a Dimmer
 * carries `brightness` 1–255, and a Color item carries `rgb_color`.
 */
export function stateFromItem(item: OpenHabItem, entityId: string, at: string): HAState {
  const raw = typeof item.state === 'string' ? item.state : 'unknown';
  const attributes: Record<string, unknown> = { friendly_name: item.label ?? item.name };
  let state = raw.toLowerCase();

  if (item.type === 'Switch') {
    state = LIGHT_ON.has(raw) ? 'on' : LIGHT_OFF.has(raw) ? 'off' : state;
  } else if (item.type === 'Dimmer') {
    // Usually a percentage, but a dimmer can report ON/OFF before its level
    // arrives; that is on, not off.
    const pct = numeric(raw);
    state = pct !== null
      ? (pct > 0 ? 'on' : 'off')
      : LIGHT_ON.has(raw) ? 'on' : LIGHT_OFF.has(raw) ? 'off' : state;
    attributes.brightness = pct !== null
      ? Math.max(1, Math.min(255, Math.round((pct / 100) * 255)))
      : state === 'on' ? 255 : 0;
    attributes.supported_color_modes = ['brightness'];
  } else if (item.type === 'Color') {
    if (LIGHT_ON.has(raw) || LIGHT_OFF.has(raw)) {
      state = LIGHT_ON.has(raw) ? 'on' : 'off';
      attributes.brightness = state === 'on' ? 255 : 0;
    } else {
      const [h, s, b] = raw.split(',').map((part) => numeric(part) ?? 0);
      state = (b ?? 0) > 0 ? 'on' : 'off';
      attributes.brightness = Math.max(1, Math.min(255, Math.round(((b ?? 0) / 100) * 255)));
      attributes.rgb_color = hsbToRgb(h ?? 0, s ?? 0, b ?? 0);
    }
    attributes.supported_color_modes = ['hs', 'rgb'];
  } else if (item.type === 'Player') {
    state = PLAYER[raw] ?? state;
    attributes.supported_features = 4 | 8 | 128 | 256;
  } else if (item.type === 'Number' || item.type === 'Number:Temperature' || item.type === 'Number:Dimensionless') {
    const match = /^\s*(-?\d+(?:\.\d+)?)\s*(.*)$/.exec(raw);
    if (match) {
      const value = Number.parseFloat(match[1]!);
      const unit = match[2]?.trim() || item.unit || '';
      state = String(value);
      attributes.unit_of_measurement = unit || null;
      if (item.type === 'Number:Temperature') {
        attributes.temperature = value;
        attributes.temperature_unit = unit || null;
        attributes.device_class = 'temperature';
      }
    }
  } else if (item.type === 'Contact') {
    state = raw === 'OPEN' ? 'open' : raw === 'CLOSED' ? 'closed' : state;
    attributes.device_class = contactDeviceClass(item);
  } else if (item.type === 'Rollershutter') {
    const pct = numeric(raw);
    state = pct === null ? state : String(100 - pct);
    attributes.current_position = pct;
  }

  return { entity_id: entityId, state, attributes, last_changed: at, last_updated: at };
}

function skyOf(value: string): string {
  const word = value.trim().toLowerCase().replace(/_/g, '-');
  return SKY.get(word) ?? 'unknown';
}

// ── the client ───────────────────────────────────────────────────────────────

const ALLOWED: Record<string, ReadonlySet<string>> = {
  light: new Set(['turn_on', 'turn_off', 'toggle']),
  switch: new Set(['turn_on', 'turn_off', 'toggle']),
  media_player: new Set(['media_play', 'media_pause', 'media_play_pause', 'turn_on', 'turn_off', 'volume_set', 'volume_mute', 'media_next_track', 'media_previous_track']),
  scene: new Set(['turn_on']),
  script: new Set(['turn_on']),
  automation: new Set(['trigger']),
};

type TimerHandle = ReturnType<typeof setTimeout>;

export class OpenHabClient {
  readonly transport = 'openhab' as const;
  private readonly authority: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly setTimeoutFn: (callback: () => void, delay: number) => TimerHandle;
  private readonly clearTimeoutFn: (handle: TimerHandle) => void;
  private readonly setIntervalFn: (callback: () => void, delay: number) => ReturnType<typeof setInterval>;
  private readonly clearIntervalFn: (handle: ReturnType<typeof setInterval>) => void;
  private readonly items: Record<string, string>;
  private readonly temperatureItem: string | undefined;
  private readonly conditionItem: string | undefined;

  /** Items by name, as openHAB last answered. */
  private inventory = new Map<string, OpenHabItem>();
  /** item name → the entity id the rest of the app calls it. */
  private derived = new Map<string, string>();
  /** entity id → the item it came from, so a command reaches the right item. */
  private itemById = new Map<string, string>();
  private cache = new Map<string, HAState>();
  private readonly entityCommands = new Map<string, number>();
  private readonly actorCommands = new Map<string, number[]>();
  private readonly momentaryActorCommands = new Map<string, number[]>();

  private sse: AbortController | undefined;
  private sseReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private reconnectTimer: TimerHandle | undefined;
  private reconnectAttempt = 0;
  private started = false;
  private stopped = true;
  private pushReady = false;
  private syncHealthy = false;
  private lastSuccess: number | undefined;
  private lifecycle = 0;
  private stateEpoch = 0;
  private readonly entityEpochs = new Map<string, number>();
  /** Listeners for item changes openHAB pushes (see onStateChange). */
  private readonly listeners = new Set<(entityId: string) => void>();

  constructor(baseUrl: string, token: string, options: OpenHabOptions = {}) {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new TypeError('openHAB URL must use http or https');
    if (!token) throw new TypeError('openHAB token is required');
    this.authority = parsed.origin;
    this.token = token;
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.setTimeoutFn = options.setTimeout ?? ((callback, delay) => setTimeout(callback, delay));
    this.clearTimeoutFn = options.clearTimeout ?? ((handle) => clearTimeout(handle));
    this.setIntervalFn = options.setInterval ?? ((callback, delay) => setInterval(callback, delay));
    this.clearIntervalFn = options.clearInterval ?? ((handle) => clearInterval(handle));
    this.items = { ...(options.items ?? openHabItemMap()) };
    this.temperatureItem = options.temperatureItem ?? (process.env.BURROW_OPENHAB_WEATHER_ITEM?.trim() || undefined);
    this.conditionItem = options.conditionItem ?? (process.env.BURROW_OPENHAB_WEATHER_CONDITION_ITEM?.trim() || undefined);
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.started) return;
    const lifecycle = ++this.lifecycle;
    this.started = true;
    this.stopped = false;
    try {
      await this.refresh(lifecycle);
    } catch (error) {
      if (this.lifecycle === lifecycle) { this.started = false; this.stopped = true; }
      throw error;
    }
    if (this.lifecycle === lifecycle && !this.stopped) this.connectEvents();
  }

  /**
   * Listen for item state changes openHAB pushes over /rest/events. Returns the
   * unsubscribe. The wall's live feed is the only caller: it turns these into
   * "read the panel now" rather than patching values in place.
   */
  onStateChange(listener: (entityId: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Tell every listener; one that throws (a closed wall) must not stop the rest. */
  private emitStateChange(entityId: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(entityId);
      } catch {
        /* a closed wall stream is not openHAB's problem */
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.started = false;
    this.pushReady = false;
    this.syncHealthy = false;
    this.lifecycle += 1;
    this.stopPolling();
    this.clearReconnect();
    this.sse?.abort();
    this.sse = undefined;
    void this.sseReader?.cancel().catch(() => {});
    this.sseReader = undefined;
  }

  /** What one entity maps to in BURROW_OPENHAB_ITEMS: an item name or `rule:<uid>`. */
  actionTarget(entityId: string): string {
    return this.items[entityId] ?? defaultItemFor(entityId);
  }

  getState(entityId: string): HAState | undefined {
    const cached = this.cache.get(entityId);
    if (cached) return cached;
    // A weather entity is synthesized from the configured items: openHAB has no
    // weather entity of its own, but every module asks for one by this name.
    if (entityId.startsWith('weather.') && (this.temperatureItem || this.conditionItem)) {
      return this.weatherState(entityId);
    }
    const item = this.inventory.get(this.itemNameFor(entityId));
    return item ? stateFromItem(item, entityId, new Date(this.now()).toISOString()) : undefined;
  }

  getStates(): HAState[] {
    const out = new Map<string, HAState>();
    const at = new Date(this.now()).toISOString();
    for (const [name, item] of this.inventory) {
      const entityId = this.derived.get(name);
      if (entityId) out.set(entityId, stateFromItem(item, entityId, at));
    }
    // An explicit action mapping (scene.movie_time -> MovieTime) offers that
    // action without taking the item's own device identity away.
    for (const [entity, target] of Object.entries(this.items)) {
      if (!ACTION_ENTITY.test(entity) || target.startsWith('rule:') || out.has(entity)) continue;
      const item = this.inventory.get(target);
      if (item) out.set(entity, stateFromItem(item, entity, at));
    }
    for (const [id, state] of this.cache) out.set(id, state);
    const weather = this.weatherState();
    if (weather) out.set(weather.entity_id, weather);
    return [...out.values()];
  }

  getSync(): HASync {
    const push = !this.stopped && this.pushReady;
    const age = this.lastSuccess === undefined ? Infinity : this.now() - this.lastSuccess;
    const maxAge = push ? OPENHAB_POLL_INTERVAL_MS * 2 : OPENHAB_POLL_INTERVAL_MS * 2;
    const fresh = !this.stopped && this.syncHealthy && age >= 0 && age <= maxAge;
    return {
      mode: fresh ? (push ? 'push' : 'poll') : 'offline',
      fresh,
      last_success: this.lastSuccess === undefined ? null : new Date(this.lastSuccess).toISOString(),
    };
  }

  // ── reads ──────────────────────────────────────────────────────────────────

  async readEntityState(entityId: string, signal?: AbortSignal): Promise<HAState | undefined> {
    try {
      const weather = this.weatherState(entityId);
      if (weather) return weather;
      const name = this.itemNameFor(entityId);
      const response = await this.request(`/rest/items/${encodeURIComponent(name)}`, {
        method: 'GET',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2000)]) : AbortSignal.timeout(2000),
      });
      if (!response.ok) return undefined;
      const item = await response.json() as OpenHabItem;
      if (!item || typeof item !== 'object' || typeof item.name !== 'string' || typeof item.state !== 'string') return undefined;
      this.derived.set(item.name, entityId);
      this.itemById.set(entityId, item.name);
      this.inventory.set(item.name, item);
      const state = stateFromItem(item, entityId, new Date(this.now()).toISOString());
      this.cacheState(state);
      return state;
    } catch {
      return undefined;
    }
  }

  async observeEntities(ids: string[], signal?: AbortSignal): Promise<HAState[] | undefined> {
    const states = await Promise.all(ids.map((id) => this.readEntityState(id, signal)));
    return states.some((state) => !state) ? undefined : states as HAState[];
  }

  // ── commands ───────────────────────────────────────────────────────────────

  reserveCommands(actor: string, entityIds: string[], momentary = false): HACommandRefusal | undefined {
    const now = this.now();
    const cooldown = momentary ? OPENHAB_MOMENTARY_COOLDOWN_MS : OPENHAB_ENTITY_COOLDOWN_MS;
    const last = Math.max(...entityIds.map((id) => this.entityCommands.get(id) ?? -Infinity));
    if (last !== -Infinity && now - last < cooldown) {
      return { ok: false, reason: 'entity_cooldown', message: 'That device needs a moment.', retryAfterMs: cooldown - (now - last) };
    }
    const windowStart = now - OPENHAB_ACTOR_WINDOW_MS;
    const ledger = momentary ? this.momentaryActorCommands : this.actorCommands;
    const limit = momentary ? OPENHAB_MOMENTARY_ACTOR_LIMIT : OPENHAB_ACTOR_LIMIT;
    const window = (ledger.get(actor) ?? []).filter((timestamp) => timestamp > windowStart);
    if (window.length >= limit) {
      return { ok: false, reason: 'actor_budget', message: 'Let’s give the house a moment.', retryAfterMs: window[0]! + OPENHAB_ACTOR_WINDOW_MS - now };
    }
    for (const id of entityIds) this.entityCommands.set(id, now);
    window.push(now);
    ledger.set(actor, window);
    return undefined;
  }

  async callService(
    actor: string,
    entityId: string,
    domain: string,
    service: string,
    opts?: { data?: Record<string, unknown>; momentary?: boolean; desiredState?: 'on' | 'off' },
  ): Promise<HACommandResult> {
    const notAllowed: HACommandResult = { ok: false, reason: 'not_allowed', message: 'That command is not available.' };
    if (!ALLOWED[domain]?.has(service) || !ENTITY_ID.test(entityId) || !entityId.startsWith(`${domain}.`)) return notAllowed;
    const data = opts?.data ?? {};
    const keys = Object.keys(data).toSorted();
    if (domain === 'light' && service === 'turn_on') {
      if (keys.some((key) => !['brightness', 'rgb_color'].includes(key))) return notAllowed;
      if ('brightness' in data && (!Number.isInteger(data.brightness) || Number(data.brightness) < 1 || Number(data.brightness) > 255)) return notAllowed;
      if ('rgb_color' in data && (!Array.isArray(data.rgb_color) || data.rgb_color.length !== 3
        || data.rgb_color.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255))) return notAllowed;
    } else if (domain === 'media_player' && service === 'volume_set') {
      if (keys.join() !== 'volume_level' || typeof data.volume_level !== 'number' || !Number.isFinite(data.volume_level) || data.volume_level < 0 || data.volume_level > 1) return notAllowed;
    } else if (domain === 'media_player' && service === 'volume_mute') {
      if (keys.join() !== 'is_volume_muted' || typeof data.is_volume_muted !== 'boolean') return notAllowed;
    } else if (keys.length) return notAllowed;

    const refused = this.reserveCommands(actor, [entityId], opts?.momentary === true);
    if (refused) return refused;
    const before = this.cache.get(entityId);

    const rule = this.actionRule(entityId, domain);
    if (rule) {
      await this.runRule(rule);
      return before ? { ok: true, state: before } : { ok: true };
    }

    if (service === 'volume_mute') {
      await this.command(this.muteName(entityId), data.is_volume_muted ? 'ON' : 'OFF');
      return { ok: true, state: before };
    }
    if (service === 'volume_set') {
      await this.command(this.volumeName(entityId), String(Math.round(Number(data.volume_level) * 100)));
      return { ok: true, state: before };
    }

    const name = this.itemNameFor(entityId);
    const verb = this.commandFor(domain, service, opts?.desiredState, before);
    if (!verb) return notAllowed;
    await this.command(name, verb);

    if (domain === 'light' && service === 'turn_on') {
      if (typeof data.brightness === 'number') {
        await this.command(name, String(Math.max(0, Math.min(100, Math.round((Number(data.brightness) / 255) * 100))))).catch(() => {});
      }
      if (Array.isArray(data.rgb_color)) {
        const [r, g, b] = data.rgb_color.map(Number) as [number, number, number];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const delta = max - min;
        let hue = 0;
        if (delta !== 0) {
          if (max === r) hue = 60 * (((g - b) / delta) % 6);
          else if (max === g) hue = 60 * ((b - r) / delta + 2);
          else hue = 60 * ((r - g) / delta + 4);
        }
        const sat = max === 0 ? 0 : Math.round((delta / max) * 100);
        await this.command(name, `${Math.round((hue + 360) % 360)},${sat},${Math.round((max / 255) * 100)}`).catch(() => {});
      }
    }

    if (opts?.momentary) return { ok: true, state: before };
    let lastSeen: HAState | undefined;
    for (const gap of [0, 300, 400, 500, 700]) {
      if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
      const confirmed = await this.readEntityState(entityId);
      if (!confirmed) break;
      lastSeen = confirmed;
      if (opts?.desiredState ? confirmed.state === opts.desiredState : before === undefined || confirmed.state !== before.state) break;
    }
    return lastSeen ? { ok: true, state: lastSeen } : { ok: true };
  }

  /**
   * Say one sentence on the household's announcement target. Only a `text.*`
   * entity is accepted, so this can never command an arbitrary item; the item
   * behind it is the household's own, mapped like every other entity.
   */
  async announce(entityId: string, text: string): Promise<void> {
    if (!entityId.startsWith('text.')) throw new Error('the announcement target must be a text entity');
    await this.command(this.itemNameFor(entityId), text);
  }

  /** A scene, script, or automation bound to `rule:<uid>` runs that rule directly. */
  private actionRule(entityId: string, domain: string): string | undefined {
    if (domain !== 'scene' && domain !== 'script' && domain !== 'automation') return undefined;
    const target = this.items[entityId];
    return target?.startsWith('rule:') ? target.slice('rule:'.length) : undefined;
  }

  private async runRule(
    ruleUid: string,
    variables: Record<string, string> = {},
    signal?: AbortSignal,
  ): Promise<void> {
    if (!OPENHAB_RULE_UID.test(ruleUid)) throw new Error('openHAB rule name is not valid');
    signal?.throwIfAborted();
    const response = await this.request(`/rest/rules/${encodeURIComponent(ruleUid)}/runnow`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(variables),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`openHAB rule call failed (${response.status})`);
  }

  /**
   * Run one house rule (`script.zone_mode` → openHAB rule `zone_mode`), which is
   * how openHAB expresses Home Assistant's `script.turn_on`. The variables are
   * passed as the rule's context, the same flat string names the caller sends.
   */
  async runScript(entityId: string, variables: Record<string, string>, signal?: AbortSignal): Promise<HACommandResult> {
    const names = Object.keys(variables);
    if (!/^script\.[a-z0-9_]+$/.test(entityId)
      || Object.getPrototypeOf(variables) !== Object.prototype
      || names.length === 0 || names.length > 8
      || names.some((name) => !/^[a-z_]{1,20}$/.test(name) || typeof variables[name] !== 'string' || variables[name]!.length > 2_000)) {
      return { ok: false, reason: 'not_allowed', message: 'That command is not available.' };
    }
    const target = this.items[entityId];
    if (target && !target.startsWith('rule:')) {
      await this.command(target, 'ON');
      return { ok: true };
    }
    const rule = target?.startsWith('rule:')
      ? target.slice('rule:'.length)
      : entityId.slice('script.'.length);
    await this.runRule(rule, variables, signal);
    return { ok: true };
  }

  /**
   * openHAB exposes no daily weather forecast. The current reading is served
   * from `BURROW_OPENHAB_WEATHER_ITEM`, and the forecast stays empty rather
   * than inventing days.
   */
  async weatherForecasts(_entityId: string, _signal?: AbortSignal): Promise<HAForecastDay[]> {
    throw new Error('openHAB has no daily weather forecast; the wall shows the current reading only.');
  }

  async timerIntent(_body: TimerIntent, _signal?: AbortSignal): Promise<unknown> {
    throw new Error('openHAB timers need a rule named by BURROW_ZONE_TIMER_RULE; the Home Assistant intent door is gone.');
  }

  async artwork(_entityId: string): Promise<Response> {
    throw new Error('openHAB items do not carry artwork.');
  }

  async snapshot(_entityId: string): Promise<Response> {
    throw new Error('openHAB has no camera proxy; expose the camera image through a URL item.');
  }

  async stream(_entityId: string): Promise<Response> {
    throw new Error('openHAB has no camera proxy stream.');
  }

  // ── transport ──────────────────────────────────────────────────────────────

  /** The openHAB item behind one entity id: its override, else what it was derived from, else the convention. */
  private itemNameFor(entityId: string): string {
    return this.itemById.get(entityId) ?? itemFor(entityId, this.items);
  }

  /** A player's volume and mute items, beside the player unless named. */
  private volumeName(entityId: string): string {
    return this.items[`${entityId}:volume`] ?? `${this.itemNameFor(entityId)}_Volume`;
  }

  private muteName(entityId: string): string {
    return this.items[`${entityId}:mute`] ?? `${this.itemNameFor(entityId)}_Mute`;
  }

  /** Name every item the wall can address, exactly as the Keeper's Desk does. */
  private derive(inventory: Map<string, OpenHabItem>): void {
    const derived = deriveItemEntities(inventory.values(), this.items);
    const byId = new Map<string, string>();
    for (const [name, id] of derived) byId.set(id, name);
    this.derived = derived;
    this.itemById = byId;
  }

  private commandFor(domain: string, service: string, _desired: 'on' | 'off' | undefined, before: HAState | undefined): string | undefined {
    if (service === 'turn_on') return 'ON';
    if (service === 'turn_off') return 'OFF';
    if (service === 'toggle') return 'TOGGLE';
    if (service === 'trigger' || (domain === 'scene' && service === 'turn_on')) return 'ON';
    if (domain !== 'media_player') return undefined;
    if (service === 'media_play') return 'PLAY';
    if (service === 'media_pause') return 'PAUSE';
    if (service === 'media_next_track') return 'NEXT';
    if (service === 'media_previous_track') return 'PREVIOUS';
    if (service === 'media_play_pause') return before?.state === 'playing' ? 'PAUSE' : 'PLAY';
    return undefined;
  }

  /** PUT a command to one item. openHAB takes the command as the plain body. */
  private async command(name: string, value: string): Promise<void> {
    if (!ITEM_NAME.test(name)) throw new Error('That device has no openHAB item.');
    const response = await this.request(`/rest/items/${encodeURIComponent(name)}/state`, {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body: value,
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error(`openHAB command failed (${response.status})`);
  }

  private endpoint(path: string): URL {
    const url = new URL(path, `${this.authority}/`);
    if (url.origin !== this.authority) throw new Error('openHAB request escaped its configured authority');
    return url;
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${this.token}`);
    return this.fetchFn(this.endpoint(path), { ...init, headers, redirect: 'error' });
  }

  private cacheState(state: HAState): void {
    this.entityEpochs.set(state.entity_id, ++this.stateEpoch);
    this.cache.set(state.entity_id, state);
  }

  /** A weather reading synthesized from openHAB items, or undefined when not configured. */
  private weatherState(entityId = process.env.BURROW_WEATHER_ENTITY?.trim() || 'weather.forecast_home'): HAState | undefined {
    if (!this.temperatureItem && !this.conditionItem) return undefined;
    const at = new Date(this.now()).toISOString();
    const attributes: Record<string, unknown> = {};
    const tempItem = this.temperatureItem ? this.inventory.get(this.temperatureItem) : undefined;
    const temp = tempItem ? numeric(tempItem.state) : null;
    const unit = tempItem ? (/^\s*-?\d+(?:\.\d+)?\s*(.+)$/.exec(tempItem.state)?.[1]?.trim() ?? '') : '';
    if (temp !== null) {
      attributes.temperature = temp;
      attributes.temperature_unit = unit || null;
    }
    const conditionItem = this.conditionItem ? this.inventory.get(this.conditionItem) : undefined;
    const condition = conditionItem ? skyOf(conditionItem.state) : 'unknown';
    if (!tempItem && !conditionItem) return undefined;
    return {
      entity_id: entityId,
      state: condition,
      attributes,
      last_changed: at,
      last_updated: at,
    };
  }

  private async refresh(lifecycle: number): Promise<void> {
    const response = await this.request('/rest/items', { method: 'GET', signal: AbortSignal.timeout(8_000) });
    if (!response.ok) throw new Error(`openHAB inventory failed (${response.status})`);
    const items = await response.json() as unknown;
    if (!Array.isArray(items)) throw new Error('openHAB inventory was not an array');
    if (this.stopped || lifecycle !== this.lifecycle) return;
    const next = new Map<string, OpenHabItem>();
    const at = new Date(this.now()).toISOString();
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as OpenHabItem;
      if (typeof item.name !== 'string' || typeof item.state !== 'string' || typeof item.type !== 'string') continue;
      next.set(item.name, item);
    }
    this.derive(next);
    for (const [name, item] of next) {
      const entityId = this.derived.get(name);
      if (entityId) this.cache.set(entityId, stateFromItem(item, entityId, at));
    }
    this.inventory = next;
    this.lastSuccess = this.now();
    this.syncHealthy = true;
  }

  /** Server-Sent Events: openHAB's push door, equivalent to HA's state_changed socket. */
  private connectEvents(): void {
    if (this.stopped || this.sse) return;
    const controller = new AbortController();
    this.sse = controller;
    const lifecycle = this.lifecycle;
    void (async () => {
      try {
        const response = await this.request('/rest/events', { method: 'GET', signal: controller.signal, headers: { accept: 'text/event-stream' } });
        if (!response.ok || !response.body) throw new Error(`openHAB events failed (${response.status})`);
        this.pushReady = true;
        this.stopPolling();
        const reader = response.body.getReader();
        this.sseReader = reader;
        const decoder = new TextDecoder();
        let buffer = '';
        while (!this.stopped && this.lifecycle === lifecycle) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let split = buffer.indexOf('\n\n');
          while (split !== -1) {
            const frame = buffer.slice(0, split);
            buffer = buffer.slice(split + 2);
            this.onEventFrame(frame);
            split = buffer.indexOf('\n\n');
          }
        }
        throw new Error('openHAB event stream ended');
      } catch {
        if (this.sse === controller) this.sse = undefined;
        this.pushReady = false;
        this.sseReader = undefined;
        if (!this.stopped && this.lifecycle === lifecycle) {
          this.startPolling();
          this.scheduleReconnect();
        }
      }
    })();
  }

  private onEventFrame(frame: string): void {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('');
    if (!data) return;
    let event: { topic?: string; payload?: unknown; type?: string };
    try { event = JSON.parse(data); } catch { return; }
    const topic = typeof event.topic === 'string' ? event.topic : '';
    const match = /^openhab\/items\/([^/]+)\/statechanged$/.exec(topic);
    if (!match) return;
    const name = decodeURIComponent(match[1]!);
    let payload: { value?: unknown; oldState?: unknown } | undefined;
    if (typeof event.payload === 'string') {
      try { payload = JSON.parse(event.payload); } catch { payload = undefined; }
    } else if (event.payload && typeof event.payload === 'object') {
      payload = event.payload as { value?: unknown };
    }
    const value = payload?.value;
    const item = this.inventory.get(name);
    if (!item || typeof value !== 'string') return;
    const next: OpenHabItem = { ...item, state: value };
    this.inventory.set(name, next);
    this.lastSuccess = this.now();
    this.syncHealthy = true;
    const entityId = this.derived.get(name);
    if (entityId) {
      this.entityEpochs.set(entityId, ++this.stateEpoch);
      this.cache.set(entityId, stateFromItem(next, entityId, new Date(this.now()).toISOString()));
      this.emitStateChange(entityId);
    }
  }

  private startPolling(): void {
    if (this.stopped || this.pollTimer !== undefined) return;
    this.pollTimer = this.setIntervalFn(() => {
      const lifecycle = this.lifecycle;
      void this.refresh(lifecycle).catch(() => { if (this.lifecycle === lifecycle) this.syncHealthy = false; });
    }, OPENHAB_POLL_INTERVAL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer === undefined) return;
    this.clearIntervalFn(this.pollTimer);
    this.pollTimer = undefined;
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== undefined) return;
    const delay = Math.min(OPENHAB_RECONNECT_BASE_MS * (2 ** this.reconnectAttempt), OPENHAB_RECONNECT_MAX_MS);
    this.reconnectAttempt += 1;
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = undefined;
      this.connectEvents();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer === undefined) return;
    this.clearTimeoutFn(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }
}
