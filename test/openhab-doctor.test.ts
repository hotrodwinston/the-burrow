/**
 * The Keeper's Desk's openHAB doctor.
 *
 * The interesting failures are not exceptions: a name that maps to an item the
 * house does not have, an openHAB that is down, a half-filled configuration. Each
 * has to come back as an answer a keeper can act on, and none may carry the token.
 */
import { describe, expect, test } from 'bun:test';
import type { DB } from '../server/db.ts';
import { openHabDoctor } from '../server/openhab-doctor.ts';
import { OpenHabClient } from '../server/openhab.ts';

type EntityRow = { entity_id: string; display_name: string | null; hidden: number | null };

/** Only the item/rule/spell reads the doctor makes; anything else is a bug. */
function stubDb(devices: EntityRow[] = [], spells: EntityRow[] = []): DB {
  return {
    query(sql: string) {
      if (sql.includes('FROM map_entities')) return { all: () => devices };
      if (sql.includes('FROM map_spells')) return { all: () => spells };
      throw new Error(`the doctor asked for something unexpected: ${sql}`);
    },
  } as unknown as DB;
}

const ENV = {
  BURROW_OPENHAB_URL: 'http://openhab.local:8080',
  BURROW_OPENHAB_TOKEN: 'oh.secret-token',
};

function openhabItems(
  items: { name: string; state?: string; type?: string; label?: string }[],
  rules: {
    uid: string;
    name?: string;
    tags?: string[];
    enabled?: boolean;
    statusInfo?: Record<string, unknown>;
  }[] = [],
): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/rules')) return Response.json(rules);
    if (!url.includes('/rest/items')) throw new Error(`unexpected call ${url}`);
    return new Response(JSON.stringify(items.map((item) => ({ state: '', type: 'Switch', ...item }))), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

const device = (entity_id: string, display_name: string): EntityRow => ({ entity_id, display_name, hidden: 0 });

describe('the openHAB doctor names what the wall will ask for', () => {
  test('a device is mapped by convention, and a missing item is called missing', async () => {
    const db = stubDb([device('light.living_room', 'Living Room Light'), device('light.kitchen', 'Kitchen Light')]);
    const doctor = await openHabDoctor(db, {
      env: ENV,
      fetchImpl: openhabItems([{ name: 'LivingRoom_Light', state: 'ON' }]),
    });

    expect(doctor.transport).toBe('openhab');
    expect(doctor.reachable).toBe(true);
    expect(doctor.base_url).toBe('http://openhab.local:8080');
    expect(doctor.problem).toBeNull();
    expect(doctor.counts).toEqual({ requested: 2, found: 1, missing: 1 });
    expect(doctor.entities.map((entity) => [entity.entity_id, entity.item, entity.exists, entity.state])).toEqual([
      ['light.living_room', 'LivingRoom_Light', true, 'ON'],
      ['light.kitchen', 'Kitchen_Light', false, null],
    ]);
    expect(doctor.entities.map((entity) => entity.mapping)).toEqual(['derived', 'convention']);
  });

  test('an item named the openHAB way is found from its type and label', async () => {
    const db = stubDb([
      device('light.kitchen_ceiling', 'Kitchen Ceiling'),
      device('sensor.greenhouse_temperature', 'Greenhouse Temperature'),
    ]);
    const doctor = await openHabDoctor(db, {
      env: ENV,
      fetchImpl: openhabItems([
        { name: 'KitchenCeiling', type: 'Dimmer', state: 'ON', label: 'Kitchen Ceiling' },
        { name: 'GreenhouseSensor', type: 'Number:Temperature', state: '18.5 °C', label: 'Greenhouse Temperature' },
      ]),
    });

    expect(doctor.counts).toEqual({ requested: 2, found: 2, missing: 0 });
    expect(doctor.entities.map((entity) => [entity.entity_id, entity.item, entity.mapping, entity.exists])).toEqual([
      ['light.kitchen_ceiling', 'KitchenCeiling', 'derived', true],
      ['sensor.greenhouse_temperature', 'GreenhouseSensor', 'derived', true],
    ]);
  });

  test('an explicit mapping wins, and the count says how many were written by hand', async () => {
    const db = stubDb([device('light.kitchen', 'Kitchen Light')]);
    const doctor = await openHabDoctor(db, {
      env: { ...ENV, BURROW_OPENHAB_ITEMS: '{"light.kitchen":"Kitchen_Ceiling"}' },
      fetchImpl: openhabItems([{ name: 'Kitchen_Ceiling', type: 'Dimmer' }]),
    });

    expect(doctor.item_overrides).toBe(1);
    expect(doctor.entities[0]).toMatchObject({
      item: 'Kitchen_Ceiling',
      mapping: 'explicit',
      exists: true,
      type: 'Dimmer',
    });
    expect(doctor.counts.missing).toBe(0);
  });

  test('no device the wall can drive is reported missing', async () => {
    // The page and the wall must agree item for item, duplicates included: this
    // asks the page about exactly the entities the wall's own client names.
    const inventory = [
      { name: 'KitchenCeiling', type: 'Dimmer', state: 'ON', label: 'Kitchen Ceiling' },
      { name: 'LampA', type: 'Dimmer', state: '40', label: 'Reading Lamp' },
      { name: 'LampB', type: 'Dimmer', state: '0', label: 'Reading Lamp' },
      { name: 'HallwayContact', type: 'Contact', state: 'OPEN', label: 'Hallway Door' },
      { name: 'LivingRoomSonos', type: 'Player', state: 'PAUSE', label: 'Living Room' },
      { name: 'GreenhouseSensor', type: 'Number:Temperature', state: '18.5 °C', label: 'Greenhouse Temperature' },
      { name: 'SolarOutput', type: 'Number:Power', state: '412 W', label: 'Solar Output' },
    ];
    const client = new OpenHabClient('http://openhab.local:8080', 'token', {
      fetch: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/rest/events')) return new Response(null, { status: 204 });
        return Response.json(inventory);
      }) as unknown as typeof fetch,
    });
    await client.start();
    const ids = client.getStates().map((state) => state.entity_id).sort();
    const doctor = await openHabDoctor(stubDb(ids.map((id) => device(id, id))), {
      env: ENV,
      fetchImpl: openhabItems(inventory),
    });
    client.stop();

    expect(ids).toEqual([
      'binary_sensor.hallway_door',
      'light.kitchen_ceiling',
      'light.reading_lamp',
      'light.reading_lamp_2',
      'media_player.living_room',
      'sensor.greenhouse_temperature',
    ]);
    expect(doctor.entities.every((entity) => entity.exists === true)).toBe(true);
    expect(doctor.counts).toEqual({ requested: ids.length, found: ids.length, missing: 0 });
  });

  test('two items sharing a label resolve exactly as the wall resolves them', async () => {
    const db = stubDb([
      device('light.reading_lamp', 'Reading Lamp'),
      device('light.reading_lamp_2', 'Reading Lamp'),
    ]);
    const doctor = await openHabDoctor(db, {
      env: ENV,
      fetchImpl: openhabItems([
        { name: 'LampA', type: 'Dimmer', label: 'Reading Lamp' },
        { name: 'LampB', type: 'Dimmer', label: 'Reading Lamp' },
      ]),
    });

    expect(doctor.entities.map((entity) => [entity.entity_id, entity.item, entity.mapping, entity.exists])).toEqual([
      ['light.reading_lamp', 'LampA', 'derived', true],
      ['light.reading_lamp_2', 'LampB', 'derived', true],
    ]);
    expect(doctor.counts).toEqual({ requested: 2, found: 2, missing: 0 });
  });

  test('a plain Number is not a reading the wall draws', async () => {
    const db = stubDb([device('sensor.solar_output', 'Solar Output')]);
    const doctor = await openHabDoctor(db, {
      env: ENV,
      fetchImpl: openhabItems([{ name: 'SolarOutput', type: 'Number:Power', label: 'Solar Output' }]),
    });

    expect(doctor.entities[0]).toMatchObject({ exists: false, mapping: 'convention', item: 'SolarOutput_Sensor' });
    expect(doctor.counts.missing).toBe(1);
  });

  test('scenes and a named weather entity are asked for beside the devices', async () => {
    const db = stubDb([device('light.hall', 'Hall Light')], [
      { entity_id: 'scene.goodnight', display_name: 'Goodnight', hidden: null },
    ]);
    const doctor = await openHabDoctor(db, {
      env: { ...ENV, BURROW_WEATHER_ENTITY: 'weather.home' },
      fetchImpl: openhabItems([]),
    });

    expect(doctor.entities.map((entity) => [entity.source, entity.entity_id])).toEqual([
      ['device', 'light.hall'],
      ['spell', 'scene.goodnight'],
      ['weather', 'weather.home'],
    ]);
    expect(doctor.counts).toEqual({ requested: 3, found: 0, missing: 3 });
  });

  test('scene, script, and automation items are listed as actions, not device requests', async () => {
    const doctor = await openHabDoctor(stubDb(), {
      env: ENV,
      fetchImpl: openhabItems([
        { name: 'Movie_Time_Scene', label: 'Movie Time' },
        { name: 'Porch_Automation', label: 'Porch Sunset' },
        { name: 'KitchenCeiling', type: 'Dimmer', label: 'Kitchen Ceiling' },
      ]),
    });

    expect(doctor.actions).toEqual([
      { item: 'Porch_Automation', label: 'Porch Sunset', entity_id: 'automation.porch', domain: 'automation', in_automations: false },
      { item: 'Movie_Time_Scene', label: 'Movie Time', entity_id: 'scene.movie_time', domain: 'scene', in_automations: false },
    ]);
    expect(doctor.entities).toEqual([]);
    expect(doctor.counts).toEqual({ requested: 0, found: 0, missing: 0 });
  });

  test('an explicitly mapped plain item is listed as an action', async () => {
    const doctor = await openHabDoctor(stubDb(), {
      env: { ...ENV, BURROW_OPENHAB_ITEMS: '{"scene.movie_time":"MovieTime"}' },
      fetchImpl: openhabItems([{ name: 'MovieTime', label: 'Movie Time' }]),
    });

    expect(doctor.actions).toEqual([
      { item: 'MovieTime', label: 'Movie Time', entity_id: 'scene.movie_time', domain: 'scene', in_automations: false },
    ]);
  });

  test('openHAB rules are listed as actions the Keeper can add', async () => {
    const doctor = await openHabDoctor(stubDb(), {
      env: ENV,
      fetchImpl: openhabItems([], [
        { uid: 'bedtime_rule', name: 'Bedtime Rule', tags: ['Automation'] },
      ]),
    });

    expect(doctor.actions).toEqual([{
      item: 'rule:bedtime_rule',
      label: 'Bedtime Rule',
      entity_id: 'automation.rule_bedtime_rule',
      domain: 'automation',
      in_automations: false,
      enabled: null,
      status: null,
      status_detail: null,
      conflict: null,
    }]);
    expect(doctor.problem).toBeNull();
  });

  test('rule actions show health, a used id conflict, and whether they are in Automations', async () => {
    const doctor = await openHabDoctor(stubDb([], [
      { entity_id: 'automation.rule_bedtime_rule', display_name: 'Bedtime Rule', hidden: null },
    ]), {
      env: ENV,
      fetchImpl: openhabItems(
        [{ name: 'RuleMovieNight_Automation', label: 'Movie Night' }],
        [
          {
            uid: 'bedtime_rule',
            name: 'Bedtime Rule',
            tags: ['Automation'],
            enabled: false,
            statusInfo: { status: 'UNINITIALIZED', statusDetail: 'DISABLED' },
          },
          {
            uid: 'movie_night',
            name: 'Movie Night',
            tags: ['Automation'],
            statusInfo: { status: 'IDLE', statusDetail: 'NONE' },
          },
        ],
      ),
    });

    const bedtime = doctor.actions.find((action) => action.item === 'rule:bedtime_rule');
    expect(bedtime).toMatchObject({
      entity_id: 'automation.rule_bedtime_rule',
      in_automations: true,
      enabled: false,
      status: 'UNINITIALIZED',
      status_detail: 'DISABLED',
      conflict: null,
    });
    const movie = doctor.actions.find((action) => action.item === 'rule:movie_night');
    expect(movie).toMatchObject({
      in_automations: false,
      status: 'IDLE',
      conflict: 'RuleMovieNight_Automation',
    });
  });

  test('a spell bound to a rule checks the rule list instead of calling the rule missing', async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/rules')) return Response.json([{ uid: 'bedtime_rule', name: 'Bedtime Rule' }]);
      if (url.includes('/rest/items')) return Response.json([]);
      throw new Error(`unexpected call ${url}`);
    }) as unknown as typeof fetch;
    const doctor = await openHabDoctor(stubDb([], [
      { entity_id: 'script.bedtime', display_name: 'Bedtime', hidden: null },
    ]), {
      env: { ...ENV, BURROW_OPENHAB_ITEMS: '{"script.bedtime":"rule:bedtime_rule"}' },
      fetchImpl,
    });

    expect(doctor.entities[0]).toMatchObject({
      item: 'rule:bedtime_rule',
      mapping: 'explicit',
      exists: true,
      type: 'openHAB rule',
      state: null,
    });
    expect(doctor.counts).toEqual({ requested: 1, found: 1, missing: 0 });
    expect(doctor.problem).toBeNull();
  });

  test('a missing bound rule is reported missing, not found as an item', async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/rules')) return Response.json([]);
      if (url.includes('/rest/items')) return Response.json([]);
      throw new Error(`unexpected call ${url}`);
    }) as unknown as typeof fetch;
    const doctor = await openHabDoctor(stubDb([], [
      { entity_id: 'script.bedtime', display_name: 'Bedtime', hidden: null },
    ]), {
      env: { ...ENV, BURROW_OPENHAB_ITEMS: '{"script.bedtime":"rule:bedtime_rule"}' },
      fetchImpl,
    });

    expect(doctor.entities[0]).toMatchObject({
      item: 'rule:bedtime_rule',
      mapping: 'explicit',
      exists: false,
      type: null,
    });
    expect(doctor.counts).toEqual({ requested: 1, found: 0, missing: 1 });
  });

  test('the retired music speaker list adds no doctor requests', async () => {
    const plain = await openHabDoctor(stubDb(), { env: ENV, fetchImpl: openhabItems([]) });
    expect(plain.entities).toHaveLength(0);

    const named = await openHabDoctor(stubDb(), {
      env: { ...ENV, BURROW_MUSIC_SPEAKERS: 'media_player.kitchen,media_player.study' },
      fetchImpl: openhabItems([]),
    });
    expect(named.entities).toHaveLength(0);
  });
});

describe('the openHAB doctor is honest when it cannot check', () => {
  test('an openHAB that answers 401 is unreachable, with a plain reason', async () => {
    const db = stubDb([device('light.kitchen', 'Kitchen Light')]);
    const doctor = await openHabDoctor(db, {
      env: ENV,
      fetchImpl: (async () => new Response('unauthorized', { status: 401 })) as unknown as typeof fetch,
    });

    expect(doctor.reachable).toBe(false);
    expect(doctor.problem).toBe('openHAB answered 401 for /rest/items');
    expect(doctor.entities[0]?.exists).toBeNull();
    expect(doctor.counts).toEqual({ requested: 1, found: 0, missing: 0 });
  });

  test('a connection that throws says only that it could not be reached', async () => {
    const doctor = await openHabDoctor(stubDb(), {
      env: ENV,
      fetchImpl: (async () => {
        throw new Error(`connect ECONNREFUSED http://openhab.local:8080 with oh.secret-token`);
      }) as unknown as typeof fetch,
    });

    expect(doctor.reachable).toBe(false);
    expect(doctor.problem).toBe('openHAB could not be reached from this server');
    expect(JSON.stringify(doctor)).not.toContain('oh.secret-token');
  });

  test('half a configuration is named as such rather than thrown', async () => {
    const doctor = await openHabDoctor(stubDb([device('light.hall', 'Hall')]), {
      env: { BURROW_OPENHAB_URL: 'http://openhab.local:8080' },
      fetchImpl: openhabItems([]),
    });

    expect(doctor.base_url).toBeNull();
    expect(doctor.problem).toBe('BURROW_OPENHAB_URL and BURROW_OPENHAB_TOKEN must be set together');
    expect(doctor.entities[0]?.item).toBe('Hall_Light');
  });

  test('no openHAB at all is the demo house, and nothing is claimed to be missing', async () => {
    const doctor = await openHabDoctor(stubDb([device('light.hall', 'Hall')]), { env: {}, fetchImpl: openhabItems([]) });
    expect(doctor.transport).toBe('demo');
    expect(doctor.reachable).toBeNull();
    expect(doctor.base_url).toBeNull();
    expect(doctor.entities[0]?.exists).toBeNull();
    expect(doctor.counts.missing).toBe(0);
  });

  test('Home Assistant is distinguished from an unconfigured house', async () => {
    const doctor = await openHabDoctor(stubDb(), {
      env: { BURROW_HASS_URL: 'http://hass.local:8123' },
      fetchImpl: openhabItems([]),
    });
    expect(doctor.transport).toBe('home-assistant');
  });

  test('a malformed item map is reported, not swallowed', async () => {
    const doctor = await openHabDoctor(stubDb([device('light.hall', 'Hall')]), {
      env: { ...ENV, BURROW_OPENHAB_ITEMS: '{not json' },
      fetchImpl: openhabItems([]),
    });
    expect(doctor.problem).toBe('BURROW_OPENHAB_ITEMS is not valid JSON of entity ids to item names');
  });
});

describe('the openHAB doctor never hands out the token', () => {
  test('credentials in the URL are stripped from the endpoint it shows', async () => {
    const doctor = await openHabDoctor(stubDb(), {
      env: {
        BURROW_OPENHAB_URL: 'http://keeper:url-secret@openhab.local:8080',
        BURROW_OPENHAB_TOKEN: 'oh.secret-token',
      },
      fetchImpl: openhabItems([]),
    });
    const shown = JSON.stringify(doctor);
    expect(doctor.base_url).toBe('http://openhab.local:8080');
    expect(shown).not.toContain('url-secret');
    expect(shown).not.toContain('oh.secret-token');
  });
});
