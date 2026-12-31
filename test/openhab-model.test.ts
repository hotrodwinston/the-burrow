/**
 * The Keeper's Desk's openHAB model page.
 *
 * Two things must hold, or the page is worse than the JSON it replaces. A read
 * must name the room from openHAB's own semantic model, not from a demo fixture.
 * A save must write the mark and the item together, so a placed device is also a
 * device the wall can command.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { openDb, type DB } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  bindHouseAction,
  houseModel,
  openHabActionTargets,
  placeHouseModelItem,
} from '../server/openhab-model.ts';
import type { Actor } from '../server/auth.ts';
import { openHabRuleEntityId } from '../server/openhab.ts';

const ENV = {
  BURROW_OPENHAB_URL: 'http://openhab.local:8080',
  BURROW_OPENHAB_TOKEN: 'oh.secret-token',
};

const KEEPER: Actor = { kind: 'agent', id: 'test-keeper', name: 'Test keeper', scopes: [] };

const openDbs: DB[] = [];

function house(): DB {
  const db = openDb(':memory:', allMigrations());
  openDbs.push(db);
  return db;
}

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
});

type Fixture = {
  name: string;
  type: string;
  label?: string;
  tags?: string[];
  groupNames?: string[];
  semantics?: string;
};

const ITEMS: Fixture[] = [
  { name: 'Kitchen', type: 'Group', label: 'Kitchen', tags: ['Kitchen'], semantics: 'Location_Indoor_Room_Kitchen' },
  { name: 'Entry', type: 'Group', label: 'Entry', tags: ['Entry'], semantics: 'Location_Indoor_Room_Entry' },
  { name: 'KitchenCeiling', type: 'Group', label: 'Kitchen Ceiling', groupNames: ['Kitchen'], semantics: 'Equipment_Light' },
  { name: 'KitchenCeilingLight', type: 'Dimmer', label: 'Kitchen Ceiling Light', groupNames: ['KitchenCeiling'], semantics: 'Point_Light' },
  { name: 'KitchenSensor', type: 'Number:Temperature', label: 'Kitchen Temperature', groupNames: ['Kitchen'], semantics: 'Point_Measurement' },
  { name: 'LivingRoom', type: 'Group', label: 'Living Room', tags: ['LivingRoom'], semantics: 'Location_Indoor_Room_LivingRoom' },
  { name: 'LivingLamp', type: 'Dimmer', label: 'Living Room Lamp', groupNames: ['LivingRoom'], semantics: 'Point_Light' },
  { name: 'EntryDoor', type: 'Group', label: 'Front Door', groupNames: ['Entry'], semantics: 'Equipment_Door' },
  { name: 'FrontDoorContact', type: 'Contact', label: 'Front Door Contact', groupNames: ['EntryDoor'], semantics: 'Point_Status' },
  { name: 'SystemMessage', type: 'String', label: 'System Message' },
  { name: 'MovieTime_Scene', type: 'Switch', label: 'Movie Time' },
];

type RuleFixture = {
  uid: string;
  name: string;
  tags?: string[];
  enabled?: boolean | null;
  status?: string | null;
  statusDetail?: string;
  statusInfo?: Record<string, unknown>;
};

const RULES = [{
  uid: 'bedtime_rule',
  name: 'Bedtime Rule',
  tags: ['Automation'],
  entity_id: 'automation.rule_bedtime_rule',
  enabled: null,
  status: null,
  status_detail: null,
  conflict: null,
}];

function openhab(items: Fixture[] = ITEMS, rules: RuleFixture[] = RULES): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/rules')) return Response.json(rules);
    if (!url.includes('/rest/items')) throw new Error(`unexpected call ${url}`);
    return new Response(JSON.stringify(items.map((item) => ({
      name: item.name,
      type: item.type,
      label: item.label ?? item.name,
      state: '',
      tags: item.tags ?? [],
      groupNames: item.groupNames ?? [],
      metadata: item.semantics ? { semantics: { value: item.semantics } } : {},
    }))), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

function row(db: DB, entityId: string) {
  return db
    .query<{ room: string | null; floor: number | null; kind: string; display_name: string; named_by: string | null }, [string]>(
      'SELECT room, floor, kind, display_name, named_by FROM map_entities WHERE entity_id = ?',
    )
    .get(entityId);
}

describe('the model page names every item and the room openHAB puts it in', () => {
  test('a light takes its room from the Location group two steps up', async () => {
    const db = house();
    const model = await houseModel(db, { env: ENV, fetchImpl: openhab() });

    expect(model.transport).toBe('openhab');
    expect(model.reachable).toBe(true);
    expect(model.base_url).toBe('http://openhab.local:8080');
    expect(model.problem).toBeNull();

    const light = model.items.find((item) => item.item === 'KitchenCeilingLight')!;
    expect(light.location).toBe('Kitchen');
    expect(light.location_from).toBe('semantics');
    expect(light.entity_id).toBe('light.kitchen_ceiling_light');
    expect(light.kind).toBe('light');
    expect(light.room).toBeNull();
    expect(light.mapped).toBe(false);
  });

  test('a contact is a door mark in its own room, and a temperature is a sensor', async () => {
    const db = house();
    const model = await houseModel(db, { env: ENV, fetchImpl: openhab() });

    const door = model.items.find((item) => item.item === 'FrontDoorContact')!;
    expect(door.kind).toBe('door');
    expect(door.entity_id).toBe('binary_sensor.front_door_contact');
    expect(door.location).toBe('Entry');

    const sensor = model.items.find((item) => item.item === 'KitchenSensor')!;
    expect(sensor.kind).toBe('temp');
    expect(sensor.entity_id).toBe('sensor.kitchen_temperature');
    expect(sensor.location).toBe('Kitchen');
  });

  test('an item the wall cannot draw is listed with no mark and no room', async () => {
    const db = house();
    const model = await houseModel(db, { env: ENV, fetchImpl: openhab() });

    const text = model.items.find((item) => item.item === 'SystemMessage')!;
    expect(text.entity_id).toBeNull();
    expect(text.kind).toBeNull();
    expect(text.location).toBeNull();
    expect(model.counts.items).toBe(ITEMS.length);
    expect(model.rooms.some((room) => room.id === 'kitchen')).toBe(true);
  });

  test('a scene item is an Automations candidate, not a map device', async () => {
    const db = house();
    const model = await houseModel(db, { env: ENV, fetchImpl: openhab() });

    const action = model.items.find((item) => item.item === 'MovieTime_Scene')!;
    expect(action.entity_id).toBe('scene.movie_time');
    expect(action.action).toBe('scene');
    expect(action.kind).toBeNull();
    expect(model.counts.actions).toBe(1);
    expect(model.counts.drawable).toBe(4);
  });

  test('a placed mark shows the room and name already saved for it', async () => {
    const db = house();
    db.query(
      `INSERT INTO map_entities (entity_id, room, floor, x, y, kind, display_name, hidden, placed_by, updated_at, named_by)
       VALUES ('light.kitchen_ceiling_light', 'kitchen', 1, 40, 40, 'light', 'Ceiling', 0, NULL, '2026-01-01T00:00:00.000Z', 'alex')`,
    ).run();
    const model = await houseModel(db, { env: ENV, fetchImpl: openhab() });

    const light = model.items.find((item) => item.item === 'KitchenCeilingLight')!;
    expect(light.room).toBe('kitchen');
    expect(light.display_name).toBe('Ceiling');
    expect(model.counts.placed).toBe(1);
  });

  test('an unmapped mark keeps using the item openHAB actually has', async () => {
    const db = house();
    const model = await houseModel(db, {
      env: { ...ENV, BURROW_OPENHAB_ITEMS: '{"light.kitchen":"KitchenCeilingLight"}' },
      fetchImpl: openhab(),
    });

    const light = model.items.find((item) => item.item === 'KitchenCeilingLight')!;
    expect(light.entity_id).toBe('light.kitchen');
    expect(light.mapped).toBe(true);
  });

  test('an unreachable openHAB is an answer, not a throw', async () => {
    const db = house();
    const model = await houseModel(db, {
      env: ENV,
      fetchImpl: (async () => new Response('no', { status: 503 })) as unknown as typeof fetch,
    });

    expect(model.reachable).toBe(false);
    expect(model.problem).toContain('503');
    expect(model.items).toEqual([]);
  });
});

describe('a save writes the mark and the item together', () => {
  test('placing a light stores its room, its name and the item that mark commands', async () => {
    const db = house();
    const env: Record<string, string | undefined> = { ...ENV, BURROW_OPENHAB_ITEMS: '{"light.study":"Study_Light"}' };

    const saved = await placeHouseModelItem(db, KEEPER, {
      item: 'KitchenCeilingLight',
      entity_id: 'light.kitchen',
      display_name: 'Kitchen Light',
      room: 'kitchen',
    }, { env, fetchImpl: openhab() });

    expect(saved).toEqual({
      item: 'KitchenCeilingLight',
      entity_id: 'light.kitchen',
      display_name: 'Kitchen Light',
      room: 'kitchen',
      floor: 1,
    });

    const stored = row(db, 'light.kitchen')!;
    expect(stored.room).toBe('kitchen');
    expect(stored.floor).toBe(1);
    expect(stored.kind).toBe('light');
    expect(stored.display_name).toBe('Kitchen Light');
    expect(stored.named_by).toBe('test-keeper');

    // The existing mapping is kept: one save must not drop the rest of the house.
    expect(JSON.parse(env.BURROW_OPENHAB_ITEMS!)).toEqual({
      'light.study': 'Study_Light',
      'light.kitchen': 'KitchenCeilingLight',
    });

    const after = await houseModel(db, { env, fetchImpl: openhab() });
    const light = after.items.find((item) => item.item === 'KitchenCeilingLight')!;
    expect(light.entity_id).toBe('light.kitchen');
    expect(light.room).toBe('kitchen');
    expect(light.mapped).toBe(true);
  });

  test('clearing the room leaves the mark unsorted but keeps its name and item', async () => {
    const db = house();
    const env: Record<string, string | undefined> = { ...ENV };
    await placeHouseModelItem(db, KEEPER, {
      item: 'KitchenCeilingLight',
      entity_id: 'light.kitchen',
      display_name: 'Kitchen Light',
      room: 'kitchen',
    }, { env, fetchImpl: openhab() });

    const saved = await placeHouseModelItem(db, KEEPER, {
      item: 'KitchenCeilingLight',
      entity_id: 'light.kitchen',
      display_name: 'Kitchen Light',
      room: null,
    }, { env, fetchImpl: openhab() });

    expect(saved.room).toBeNull();
    expect(saved.floor).toBeNull();
    const stored = row(db, 'light.kitchen')!;
    expect(stored.room).toBeNull();
    expect(stored.display_name).toBe('Kitchen Light');
    expect(JSON.parse(env.BURROW_OPENHAB_ITEMS!)).toEqual({ 'light.kitchen': 'KitchenCeilingLight' });
  });

  test('a room that is not on the map, or a mark of the wrong kind, is refused', async () => {
    const db = house();
    const base = {
      item: 'KitchenCeilingLight',
      entity_id: 'light.kitchen',
      display_name: 'Kitchen Light',
      room: 'kitchen',
    };

    await expect(placeHouseModelItem(db, KEEPER, { ...base, room: 'attic' }, { env: ENV, fetchImpl: openhab() }))
      .rejects.toThrow('room must be a map room or null');
    await expect(placeHouseModelItem(db, KEEPER, { ...base, entity_id: 'sensor.kitchen' }, { env: ENV, fetchImpl: openhab() }))
      .rejects.toThrow('a light mark must be named light.something');
    await expect(placeHouseModelItem(db, KEEPER, { ...base, item: 'NoSuchItem' }, { env: ENV, fetchImpl: openhab() }))
      .rejects.toThrow('openHAB does not have that item');
    await expect(placeHouseModelItem(db, KEEPER, { ...base, item: 'SystemMessage' }, { env: ENV, fetchImpl: openhab() }))
      .rejects.toThrow('the wall does not draw this kind of item');
    await expect(placeHouseModelItem(db, KEEPER, { ...base, item: 'MovieTime_Scene' }, { env: ENV, fetchImpl: openhab() }))
      .rejects.toThrow('the wall does not draw this kind of item');
    await expect(placeHouseModelItem(db, KEEPER, { ...base, display_name: '  ' }, { env: ENV, fetchImpl: openhab() }))
      .rejects.toThrow('the name is required');

    expect(db.query<{ one: number }, []>('SELECT 1 AS one FROM map_entities').get()).toBeNull();
  });

  test('a Burrow id another item already owns is refused, not stolen', async () => {
    const db = house();
    const env: Record<string, string | undefined> = { ...ENV };
    await placeHouseModelItem(db, KEEPER, {
      item: 'KitchenCeilingLight',
      entity_id: 'light.kitchen',
      display_name: 'Kitchen Light',
      room: 'kitchen',
    }, { env, fetchImpl: openhab() });

    await expect(placeHouseModelItem(db, KEEPER, {
      item: 'LivingLamp',
      entity_id: 'light.kitchen',
      display_name: 'Hall Lamp',
      room: 'living',
    }, { env, fetchImpl: openhab() })).rejects.toThrow(
      'light.kitchen already belongs to Kitchen Ceiling Light (KitchenCeilingLight)',
    );

    // The first item keeps its mark, its name and its mapping.
    expect(JSON.parse(env.BURROW_OPENHAB_ITEMS!)).toEqual({ 'light.kitchen': 'KitchenCeilingLight' });
    expect(row(db, 'light.kitchen')!.display_name).toBe('Kitchen Light');
    const count = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM map_entities').get()!;
    expect(count.n).toBe(1);

    // The item that owns the id can still save to it again.
    const again = await placeHouseModelItem(db, KEEPER, {
      item: 'KitchenCeilingLight',
      entity_id: 'light.kitchen',
      display_name: 'Ceiling Light',
      room: null,
    }, { env, fetchImpl: openhab() });
    expect(again.display_name).toBe('Ceiling Light');
  });

  test('a Burrow id another item derives from its own name is refused too', async () => {
    const db = house();
    await expect(placeHouseModelItem(db, KEEPER, {
      item: 'KitchenCeilingLight',
      entity_id: 'light.living_room_lamp',
      display_name: 'Living Lamp',
      room: 'living',
    }, { env: ENV, fetchImpl: openhab() })).rejects.toThrow(
      'light.living_room_lamp already belongs to Living Room Lamp (LivingLamp)',
    );

    expect(db.query<{ one: number }, []>('SELECT 1 AS one FROM map_entities').get()).toBeNull();
  });

  test('nothing is written when openHAB is down', async () => {
    const db = house();
    const env: Record<string, string | undefined> = { ...ENV };
    const down = (async () => new Response('no', { status: 503 })) as unknown as typeof fetch;

    await expect(placeHouseModelItem(db, KEEPER, {
      item: 'KitchenCeilingLight',
      entity_id: 'light.kitchen',
      display_name: 'Kitchen Light',
      room: 'kitchen',
    }, { env, fetchImpl: down })).rejects.toThrow('openHAB could not be reached');

    expect(db.query<{ one: number }, []>('SELECT 1 AS one FROM map_entities').get()).toBeNull();
    expect(env.BURROW_OPENHAB_ITEMS).toBeUndefined();
  });
});

describe('Automations bind to openHAB items and rules', () => {
  test('the picker list has ON-capable items and openHAB rules', async () => {
    const targets = await openHabActionTargets({ env: ENV, fetchImpl: openhab() });
    expect(targets.reachable).toBe(true);
    expect(targets.items.map((item) => item.name)).toEqual([
      'KitchenCeilingLight',
      'LivingLamp',
      'MovieTime_Scene',
    ]);
    expect(targets.rules).toEqual(RULES);
  });

  test('the house model lists openHAB rules with a stable automation id', async () => {
    const db = house();
    const model = await houseModel(db, { env: ENV, fetchImpl: openhab() });
    expect(model.rules).toEqual(RULES.map((rule) => ({ ...rule, in_automations: false })));
    expect(model.rules[0]).toMatchObject({
      uid: 'bedtime_rule',
      entity_id: 'automation.rule_bedtime_rule',
      in_automations: false,
    });
    db.query(
      `INSERT INTO map_spells (entity_id, display_name, glyph, sort, cast_by)
       VALUES (?, ?, ?, ?, ?)`,
    ).run('automation.rule_bedtime_rule', 'Bedtime Rule', '✦', 0, 'all');
    const after = await houseModel(db, { env: ENV, fetchImpl: openhab() });
    expect(after.rules[0].in_automations).toBe(true);
  });

  test('rules report openHAB health and an item that already owns their id', async () => {
    const db = house();
    const rules: RuleFixture[] = [
      {
        uid: 'bedtime_rule',
        name: 'Bedtime Rule',
        tags: ['Automation'],
        enabled: false,
        statusInfo: { status: 'UNINITIALIZED', statusDetail: 'DISABLED' },
      },
      {
        uid: 'broken_rule',
        name: 'Broken Rule',
        tags: ['Automation'],
        statusInfo: { status: 'UNINITIALIZED', statusDetail: 'CONFIGURATION_ERROR', description: 'Missing thing' },
      },
      {
        uid: 'movie_night',
        name: 'Movie Night',
        tags: ['Automation'],
        statusInfo: { status: 'IDLE', statusDetail: 'NONE' },
      },
    ];
    const items: Fixture[] = [
      ...ITEMS,
      { name: 'RuleMovieNight_Automation', type: 'Switch', label: 'Movie Night' },
    ];
    const model = await houseModel(db, { env: ENV, fetchImpl: openhab(items, rules) });
    const byUid = new Map(model.rules.map((rule) => [rule.uid, rule]));
    expect(byUid.get('bedtime_rule')).toMatchObject({
      enabled: false,
      status: 'UNINITIALIZED',
      status_detail: 'DISABLED',
      conflict: null,
    });
    expect(byUid.get('broken_rule')).toMatchObject({
      enabled: null,
      status: 'UNINITIALIZED',
      status_detail: 'CONFIGURATION_ERROR',
    });
    expect(byUid.get('movie_night')).toMatchObject({
      status: 'IDLE',
      status_detail: null,
      conflict: 'RuleMovieNight_Automation',
    });
    const targets = await openHabActionTargets({ env: ENV, fetchImpl: openhab(items, rules) });
    expect(targets.rules.find((rule) => rule.uid === 'movie_night')?.conflict)
      .toBe('RuleMovieNight_Automation');
  });

  test('different openHAB rule uids never share one Automation id', () => {
    const uids = [
      'bedtime_rule',
      'bedtime-rule',
      'bedtime.rule',
      'Bedtime_Rule',
      'bedtime__rule',
      'movie_night',
      'movie-night',
      'movie.night',
      'Movie_Night',
    ];
    const ids = uids.map(openHabRuleEntityId);
    expect(new Set(ids).size).toBe(uids.length);
    expect(openHabRuleEntityId('bedtime_rule')).toBe('automation.rule_bedtime_rule');
    expect(openHabRuleEntityId('movie-night')).toMatch(/^automation\.rule_movie_night_[0-9a-f]{8}$/);
    expect(openHabRuleEntityId('movie.night')).toMatch(/^automation\.rule_movie_night_[0-9a-f]{8}$/);
    for (const id of ids) expect(id).toMatch(/^automation\.rule_[a-z0-9_]+$/);
  });

  test('binding stores item and rule targets and can be cleared', async () => {
    const db = house();
    const env: Record<string, string | undefined> = { ...ENV, BURROW_OPENHAB_ITEMS: '{"light.study":"Study_Light"}' };
    expect(await bindHouseAction(db, {
      entity_id: 'scene.movie_time',
      target: 'MovieTime_Scene',
    }, { env, fetchImpl: openhab() })).toEqual({
      entity_id: 'scene.movie_time',
      target: 'MovieTime_Scene',
    });
    expect(await bindHouseAction(db, {
      entity_id: 'script.bedtime',
      target: 'rule:bedtime_rule',
    }, { env, fetchImpl: openhab() })).toEqual({
      entity_id: 'script.bedtime',
      target: 'rule:bedtime_rule',
    });
    expect(JSON.parse(env.BURROW_OPENHAB_ITEMS!)).toEqual({
      'light.study': 'Study_Light',
      'scene.movie_time': 'MovieTime_Scene',
      'script.bedtime': 'rule:bedtime_rule',
    });

    expect(await bindHouseAction(db, {
      entity_id: 'scene.movie_time',
      target: null,
    }, { env, fetchImpl: openhab() })).toEqual({
      entity_id: 'scene.movie_time',
      target: null,
    });
    expect(JSON.parse(env.BURROW_OPENHAB_ITEMS!)).toEqual({
      'light.study': 'Study_Light',
      'script.bedtime': 'rule:bedtime_rule',
    });
  });

  test('binding an action to a device item does not turn that item into an action', async () => {
    const db = house();
    const env: Record<string, string | undefined> = {
      ...ENV,
      BURROW_OPENHAB_ITEMS: '{"scene.movie_time":"LivingLamp","script.bedtime":"rule:bedtime_rule"}',
    };
    const model = await houseModel(db, { env, fetchImpl: openhab() });
    const lamp = model.items.find((item) => item.item === 'LivingLamp')!;
    expect(lamp.entity_id).toBe('light.living_room_lamp');
    expect(lamp.kind).toBe('light');
    expect(lamp.action).toBeNull();
    expect(lamp.mapped).toBe(false);
    expect(model.items.find((item) => item.item === 'MovieTime_Scene')!.mapped).toBe(false);
    expect(model.counts.actions).toBe(1);
  });

  test('binding refuses unknown targets and leaves the map unchanged', async () => {
    const db = house();
    const env: Record<string, string | undefined> = { ...ENV };
    await expect(bindHouseAction(db, {
      entity_id: 'scene.movie_time',
      target: 'Missing_Item',
    }, { env, fetchImpl: openhab() })).rejects.toThrow('choose an openHAB Switch, Dimmer, or Color item, or a rule');
    await expect(bindHouseAction(db, {
      entity_id: 'scene.movie_time',
      target: 'rule:missing_rule',
    }, { env, fetchImpl: openhab() })).rejects.toThrow('openHAB does not have that rule');
    await expect(bindHouseAction(db, {
      entity_id: 'light.kitchen',
      target: 'MovieTime_Scene',
    }, { env, fetchImpl: openhab() })).rejects.toThrow('entity_id must be a scene, script, or automation');
    const down = (async () => new Response('no', { status: 503 })) as unknown as typeof fetch;
    await expect(bindHouseAction(db, {
      entity_id: 'scene.movie_time',
      target: 'MovieTime_Scene',
    }, { env, fetchImpl: down })).rejects.toThrow('openHAB could not be read, so nothing was changed');
    expect(env.BURROW_OPENHAB_ITEMS).toBeUndefined();
  });
});
