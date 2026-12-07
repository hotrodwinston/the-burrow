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

type EntityRow = { entity_id: string; display_name: string | null; hidden: number | null };

/** Only the two reads the doctor makes; anything else is a bug in the doctor. */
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

function openhabItems(items: { name: string; state?: string; type?: string; label?: string }[]): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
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

  test('the demo speaker list is not asked for unless the household named speakers', async () => {
    const plain = await openHabDoctor(stubDb(), { env: ENV, fetchImpl: openhabItems([]) });
    expect(plain.entities).toHaveLength(0);

    const named = await openHabDoctor(stubDb(), {
      env: { ...ENV, BURROW_MUSIC_SPEAKERS: 'media_player.kitchen,media_player.study' },
      fetchImpl: openhabItems([]),
    });
    expect(named.entities.map((entity) => entity.entity_id)).toEqual([
      'media_player.kitchen',
      'media_player.study',
    ]);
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
