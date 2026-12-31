/**
 * THE OPENHAB DOCTOR — the Keeper's Desk's view of the house wiring.
 *
 * The wall asks the house for Home Assistant-shaped entity ids; `itemFor()` then
 * guesses an openHAB item name from a convention unless the household mapped it
 * explicitly in `BURROW_OPENHAB_ITEMS`. When that guess is wrong nothing throws:
 * the card simply shows less than it should. This module answers the question a
 * keeper actually has — "which of the things my house needs does openHAB not
 * have?" — without ever returning the token or writing anything.
 *
 * It reads only. The openHAB call is one `GET /rest/items`; a house that is down
 * still gets a useful answer (the list of names it will look for), marked
 * unreachable rather than as an error page.
 */
import type { DB } from './db.ts';
import { now } from './lib/ids.ts';
import {
  defaultItemFor,
  deriveItemEntities,
  itemFor,
  markRuleConflicts,
  openHabConfig,
  openHabItemMap,
  readOpenHabRules,
  type OpenHabRuleTarget,
} from './openhab.ts';
import { weatherEntity } from './modules/map/weather.ts';

/** Where the wall's need for an entity comes from. */
export type DoctorSource = 'device' | 'spell' | 'weather';
export type DoctorAction = {
  item: string;
  label: string;
  entity_id: string;
  domain: 'scene' | 'script' | 'automation';
  in_automations: boolean;
  /** Rule health, when openHAB reports it for a rule action. */
  enabled?: boolean | null;
  status?: string | null;
  status_detail?: string | null;
  /** The openHAB item that already owns this rule's Automation id, or null. */
  conflict?: string | null;
};
/** Where the item name came from: the house's own map, the item's name/type/label, or the convention. */
export type DoctorMapping = 'explicit' | 'derived' | 'convention';

export type DoctorEntity = {
  entity_id: string;
  item: string;
  mapping: DoctorMapping;
  source: DoctorSource;
  /** The name the wall shows, when the module gave it one. */
  label: string;
  /** True/false from openHAB, or null when openHAB was not asked. */
  exists: boolean | null;
  state: string | null;
  type: string | null;
};

export type OpenHabDoctor = {
  transport: 'openhab' | 'home-assistant' | 'demo';
  /** The endpoint openHAB was asked at, with any URL credentials stripped. */
  base_url: string | null;
  item_overrides: number;
  reachable: boolean | null;
  /** A plain sentence when something is wrong; never a token or a raw body. */
  problem: string | null;
  counts: { requested: number; found: number; missing: number };
  entities: DoctorEntity[];
  /** Scene, script, automation, and rule actions openHAB already has. */
  actions: DoctorAction[];
  checked_at: string;
};

type DoctorOptions = {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

const ITEMS_TIMEOUT_MS = 5_000;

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

function transportOf(env: Record<string, string | undefined>): OpenHabDoctor['transport'] {
  if (env.BURROW_OPENHAB_URL?.trim()) return 'openhab';
  if (env.BURROW_HASS_URL?.trim()) return 'home-assistant';
  return 'demo';
}

type EntityRow = { entity_id: string; display_name: string | null; hidden: number | null };

/** Every entity id the house asks for, deduplicated, in the order the wall cares. */
function requested(db: DB, env: Record<string, string | undefined>): Omit<DoctorEntity, 'item' | 'mapping' | 'exists' | 'state' | 'type'>[] {
  const wanted: Omit<DoctorEntity, 'item' | 'mapping' | 'exists' | 'state' | 'type'>[] = [];
  const seen = new Set<string>();
  const add = (entity_id: string, source: DoctorSource, label: string) => {
    if (!entity_id || seen.has(entity_id)) return;
    seen.add(entity_id);
    wanted.push({ entity_id, source, label });
  };

  for (const row of db
    .query<EntityRow, []>(
      `SELECT entity_id, display_name, hidden FROM map_entities ORDER BY display_name, entity_id`,
    )
    .all()) {
    add(row.entity_id, 'device', row.display_name ?? row.entity_id);
  }
  for (const row of db
    .query<EntityRow, []>(`SELECT entity_id, display_name FROM map_spells ORDER BY sort, id`)
    .all()) {
    add(row.entity_id, 'spell', row.display_name ?? row.entity_id);
  }
  const sky = weatherEntity(env);
  if (sky) add(sky, 'weather', 'The weather');
  return wanted;
}

type OpenHabItems = Map<string, { state: string; type: string; label?: string }>;
const ACTION_ENTITY = /^(scene|script|automation)\.[a-z0-9_]+$/;

/** One bounded read of openHAB's inventory. Answers the failure, never throws it. */
async function readItems(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ items: OpenHabItems | null; problem: string | null }> {
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/rest/items?fields=name,state,type,label`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return { items: null, problem: `openHAB answered ${response.status} for /rest/items` };
    }
    const text = await response.text();
    if (text.length > 5_000_000) return { items: null, problem: 'openHAB answered with more than this page will read' };
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return { items: null, problem: 'openHAB did not answer with a list of items' };
    const items: OpenHabItems = new Map();
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const { name, state, type, label } = entry as { name?: unknown; state?: unknown; type?: unknown; label?: unknown };
      if (typeof name !== 'string') continue;
      items.set(name, {
        state: typeof state === 'string' ? state : '',
        type: typeof type === 'string' ? type : '',
        label: typeof label === 'string' ? label : undefined,
      });
    }
    return { items, problem: null };
  } catch {
    // The thrown value can name the endpoint and a token; say only what happened.
    return { items: null, problem: 'openHAB could not be reached from this server' };
  }
}

export async function openHabDoctor(db: DB, options: DoctorOptions = {}): Promise<OpenHabDoctor> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? ITEMS_TIMEOUT_MS;

  let problem: string | null = null;
  let overrides: Record<string, string> = {};
  try {
    overrides = openHabItemMap(env);
  } catch {
    problem = 'BURROW_OPENHAB_ITEMS is not valid JSON of entity ids to item names';
  }

  let config: ReturnType<typeof openHabConfig>;
  try {
    config = openHabConfig(env);
  } catch {
    problem = 'BURROW_OPENHAB_URL and BURROW_OPENHAB_TOKEN must be set together';
    config = undefined;
  }

  const wanted = requested(db, env);
  const spellEntityIds = new Set(
    wanted.filter((entry) => entry.source === 'spell').map((entry) => entry.entity_id),
  );

  let inventory: OpenHabItems | null = null;
  let ruleUids: Set<string> | null = null;
  let rules: OpenHabRuleTarget[] = [];
  if (config) {
    const read = await readItems(config.baseUrl, config.token, fetchImpl, timeoutMs);
    inventory = read.items;
    if (read.problem) problem = problem ?? read.problem;
    if (inventory) {
      const readRules = await readOpenHabRules(config.baseUrl, config.token, fetchImpl, timeoutMs);
      rules = readRules.rules;
      ruleUids = readRules.problem ? null : new Set(rules.map((rule) => rule.uid));
      if (readRules.problem) problem = problem ?? readRules.problem;
    }
  }

  /*
   * The item each entity resolves to: the household's own mapping, then an item
   * the wall's client also names (`KitchenCeiling` is the light kitchen_ceiling,
   * duplicates told apart with `_2`), then the name convention for what is left.
   * `deriveItemEntities` is the client's own function, so a device the wall can
   * drive is never reported missing here.
   */
  const derivedItems = new Map<string, string>();
  const actions: DoctorAction[] = [];
  if (inventory) {
    const derived = deriveItemEntities(
      [...inventory].map(([name, entry]) => ({ name, type: entry.type, label: entry.label })),
      overrides,
    );
    for (const [name, id] of derived) {
      derivedItems.set(id, name);
      const match = ACTION_ENTITY.exec(id);
      if (!match) continue;
      const entry = inventory.get(name)!;
      actions.push({
        item: name,
        label: entry.label?.trim() || name,
        entity_id: id,
        domain: match[1] as DoctorAction['domain'],
        in_automations: spellEntityIds.has(id),
      });
    }
    // An explicit action mapping to a plain item also counts as an action item.
    for (const [entity, target] of Object.entries(overrides)) {
      const match = ACTION_ENTITY.exec(entity);
      if (!match || target.startsWith('rule:') || actions.some((action) => action.entity_id === entity)) continue;
      const entry = inventory.get(target);
      if (!entry) continue;
      actions.push({
        item: target,
        label: entry.label?.trim() || target,
        entity_id: entity,
        domain: match[1] as DoctorAction['domain'],
        in_automations: spellEntityIds.has(entity),
      });
    }
    // openHAB rules are actions too: Automations can add them directly.
    for (const rule of markRuleConflicts(rules, derived)) {
      actions.push({
        item: `rule:${rule.uid}`,
        label: rule.name,
        entity_id: rule.entity_id,
        domain: 'automation',
        in_automations: spellEntityIds.has(rule.entity_id),
        enabled: rule.enabled,
        status: rule.status,
        status_detail: rule.status_detail,
        conflict: rule.conflict,
      });
    }
  }

  const entities: DoctorEntity[] = wanted.map((entry) => {
    const explicit = overrides[entry.entity_id];
    const derived = derivedItems.get(entry.entity_id);
    let item: string;
    try {
      item = explicit ?? derived ?? itemFor(entry.entity_id, env);
    } catch {
      item = explicit ?? derived ?? defaultItemFor(entry.entity_id);
    }
    if (explicit?.startsWith('rule:')) {
      const uid = explicit.slice('rule:'.length);
      const exists = inventory ? (ruleUids ? ruleUids.has(uid) : null) : null;
      return {
        ...entry,
        item,
        mapping: 'explicit',
        exists,
        state: null,
        type: exists === true ? 'openHAB rule' : null,
      };
    }
    const found = inventory?.get(item);
    return {
      ...entry,
      item,
      mapping: explicit ? 'explicit' : derived ? 'derived' : 'convention',
      exists: inventory ? Boolean(found) : null,
      state: found ? found.state : null,
      type: found ? found.type : null,
    };
  });

  const found = entities.filter((entity) => entity.exists === true).length;
  const missing = entities.filter((entity) => entity.exists === false).length;
  return {
    transport: transportOf(env),
    base_url: config ? safeBaseUrl(config.baseUrl) : null,
    item_overrides: Object.keys(overrides).length,
    reachable: inventory ? true : config ? false : null,
    problem,
    counts: { requested: entities.length, found, missing },
    entities,
    actions: actions.toSorted((left, right) => (
      left.entity_id.localeCompare(right.entity_id) || left.item.localeCompare(right.item)
    )),
    checked_at: now(),
  };
}
