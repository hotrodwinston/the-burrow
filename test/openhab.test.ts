/**
 * The openHAB transport, against a fake openHAB.
 *
 * These tests exercise the seam the modules rely on: items in, Home
 * Assistant-shaped state out; a service call out as a plain-text item command;
 * and `/rest/events` pushing a state change into the cache.
 */
import { describe, expect, test } from 'bun:test';
import {
  OpenHabClient,
  defaultItemFor,
  deriveItemEntities,
  entityIdForItem,
  hsbToRgb,
  itemFor,
  openHabItemMap,
  stateFromItem,
  type OpenHabItem,
} from '../server/openhab.ts';
import { deriveMapKind } from '../server/modules/map/seed.ts';

const item = (over: Partial<OpenHabItem> & { name: string; type: string; state: string }): OpenHabItem => over;

describe('openHAB item naming', () => {
  test('an action binding does not take over the item identity or block a script id', () => {
    const derived = deriveItemEntities([
      item({ name: 'LivingLamp', type: 'Dimmer', state: '50', label: 'Living Room Lamp' }),
      item({ name: 'MovieTime_Scene', type: 'Switch', state: 'OFF', label: 'Movie Time' }),
      item({ name: 'Bedtime_Script', type: 'Switch', state: 'OFF', label: 'Bedtime' }),
    ], {
      'scene.movie_time': 'LivingLamp',
      'script.bedtime': 'rule:bedtime_rule',
    });
    expect(derived.get('LivingLamp')).toBe('light.living_room_lamp');
    expect(derived.get('MovieTime_Scene')).toBe('scene.movie_time');
    expect(derived.get('Bedtime_Script')).toBe('script.bedtime');
  });

  test('the default convention is the object id then the domain', () => {
    expect(defaultItemFor('light.living_room')).toBe('LivingRoom_Light');
    expect(defaultItemFor('media_player.kitchen')).toBe('Kitchen_MediaPlayer');
    expect(defaultItemFor('weather.forecast_home')).toBe('ForecastHome_Weather');
  });

  test('an explicit map wins over the convention', () => {
    const map = { BURROW_OPENHAB_ITEMS: '{"light.kitchen":"Kitchen_Ceiling_Light"}' };
    expect(itemFor('light.kitchen', map)).toBe('Kitchen_Ceiling_Light');
    expect(itemFor('light.study', map)).toBe('Study_Light');
    expect(openHabItemMap(map)).toEqual({ 'light.kitchen': 'Kitchen_Ceiling_Light' });
  });

  test('a malformed map is refused rather than silently half-applied', () => {
    expect(() => openHabItemMap({ BURROW_OPENHAB_ITEMS: 'nope' })).toThrow();
    expect(() => openHabItemMap({ BURROW_OPENHAB_ITEMS: '{"light.kitchen":42}' })).toThrow();
    expect(() => openHabItemMap({ BURROW_OPENHAB_ITEMS: '{"script.bedtime":"rule:bad/name"}' })).toThrow();
  });

  test('a rule target is accepted beside item targets', () => {
    const map = { BURROW_OPENHAB_ITEMS: '{"script.bedtime":"rule:bedtime_rule","scene.movie_time":"MovieTime"}' };
    expect(openHabItemMap(map)).toEqual({
      'script.bedtime': 'rule:bedtime_rule',
      'scene.movie_time': 'MovieTime',
    });
  });

  test('an item named the way openHAB names items is read from its type and label', () => {
    const thing = (over: Partial<OpenHabItem> & { name: string; type: string; state: string }) => over;
    // openHAB names carry no dot and often no domain word; the type and label
    // carry the meaning instead.
    expect(entityIdForItem(thing({ name: 'KitchenCeiling', type: 'Dimmer', state: 'ON', label: 'Kitchen Ceiling' }))).toBe('light.kitchen_ceiling');
    expect(entityIdForItem(thing({ name: 'DownstairsContact', type: 'Contact', state: 'CLOSED', label: 'Front Door' }))).toBe('binary_sensor.front_door');
    expect(entityIdForItem(thing({ name: 'OutsideSensor', type: 'Number:Temperature', state: '4 °C', label: 'Outside' }))).toBe('sensor.outside');
    expect(entityIdForItem(thing({ name: 'LivingRoomSonos', type: 'Player', state: 'PLAY', label: 'Living Room' }))).toBe('media_player.living_room');
    expect(entityIdForItem(thing({ name: 'PorchLamp', type: 'Switch', state: 'OFF', label: 'Porch Lamp' }))).toBe('switch.porch_lamp');
    // A name that already reads as an id keeps the id it has.
    expect(entityIdForItem(thing({ name: 'Kitchen_Light', type: 'Dimmer', state: '40', label: 'Kitchen Light' }))).toBe('light.kitchen');
    expect(entityIdForItem(thing({ name: 'LocalWeather_Temperature', type: 'Number:Temperature', state: '19 °C' }))).toBe('sensor.local_weather');
    // Names that say nothing the wall can use get nothing, and a plain Number is
    // not a reading the wall draws; a temperature is.
    expect(entityIdForItem(thing({ name: 'AstroSunrise', type: 'DateTime', state: '2026-12-07T07:30:00.000+0000' }))).toBeUndefined();
    expect(entityIdForItem(thing({ name: 'SolarOutput', type: 'Number:Power', state: '412 W', label: 'Solar Output' }))).toBeUndefined();
    expect(entityIdForItem(thing({ name: 'RainTotal', type: 'Number', state: '3', label: 'Rain Total' }))).toBeUndefined();
  });
});

describe('openHAB item state, shaped as the app reads it', () => {
  test('a Switch becomes on/off', () => {
    const state = stateFromItem(item({ name: 'Study_Light', type: 'Switch', state: 'ON' }), 'light.study', '2026-12-03T00:00:00.000Z');
    expect(state.state).toBe('on');
    expect(state.entity_id).toBe('light.study');
  });

  test('a Dimmer carries a 1–255 brightness and claims brightness support', () => {
    const state = stateFromItem(item({ name: 'Kitchen_Light', type: 'Dimmer', state: '40' }), 'light.kitchen', '2026-12-03T00:00:00.000Z');
    expect(state.state).toBe('on');
    expect(state.attributes.brightness).toBe(102);
    expect(state.attributes.supported_color_modes).toEqual(['brightness']);
  });

  test('a Color item carries rgb_color', () => {
    const state = stateFromItem(item({ name: 'Lamp_Color', type: 'Color', state: '0,100,100' }), 'light.lamp', '2026-12-03T00:00:00.000Z');
    expect(state.attributes.brightness).toBe(255);
    expect(state.attributes.rgb_color).toEqual([255, 0, 0]);
    expect(hsbToRgb(240, 100, 100)).toEqual([0, 0, 255]);
  });

  test('a Player answers playing/paused/off and advertises volume', () => {
    const state = stateFromItem(item({ name: 'Kitchen_MediaPlayer', type: 'Player', state: 'PLAY' }), 'media_player.kitchen', '2026-12-03T00:00:00.000Z');
    expect(state.state).toBe('playing');
    expect(state.attributes.supported_features).toBe(396);
  });

  test('a Number:Temperature keeps its unit', () => {
    const state = stateFromItem(item({ name: 'LocalWeather_Temperature', type: 'Number:Temperature', state: '21.5 °C' }), 'sensor.temp', '2026-12-03T00:00:00.000Z');
    expect(state.state).toBe('21.5');
    expect(state.attributes.unit_of_measurement).toBe('°C');
  });
});

describe('the client against a fake openHAB', () => {
  const inventory: OpenHabItem[] = [
    item({ name: 'Kitchen_Light', type: 'Dimmer', state: '40', label: 'Kitchen Light' }),
    item({ name: 'LivingRoom_MediaPlayer', type: 'Player', state: 'PAUSE' }),
    item({ name: 'LivingRoom_MediaPlayer_Volume', type: 'Dimmer', state: '20' }),
    item({ name: 'LocalWeather_Temperature', type: 'Number:Temperature', state: '19 °C' }),
    item({ name: 'LocalWeather_Condition', type: 'String', state: 'clouds' }),
  ];

  function fakeOpenHab() {
    const calls: { url: string; method: string; body?: string }[] = [];
    let eventStream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      calls.push({ url: url.pathname, method, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.pathname === '/rest/items') return Response.json(inventory);
      if (url.pathname === '/rest/events') {
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) { eventStream = controller; },
          cancel() { eventStream = undefined; },
        }), { headers: { 'content-type': 'text/event-stream' } });
      }
      if (/^\/rest\/rules\/[^/]+\/runnow$/.test(url.pathname) && method === 'POST') {
        return new Response(null, { status: 200 });
      }
      const match = /^\/rest\/items\/([^/]+)(\/state)?$/.exec(url.pathname);
      if (match) {
        const found = inventory.find((entry) => entry.name === decodeURIComponent(match[1]!));
        if (!found) return new Response(null, { status: 404 });
        if (method === 'PUT') return new Response(null, { status: 200 });
        return Response.json(found);
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    return { fetchFn, calls, push: (frame: string) => eventStream?.enqueue(new TextEncoder().encode(frame)) };
  }

  test('start reads the inventory and answers getState by entity id', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    expect(fake.calls[0]).toEqual({ url: '/rest/items', method: 'GET', body: undefined });
    expect(client.getState('light.kitchen')?.state).toBe('on');
    expect(client.getState('light.kitchen')?.attributes.brightness).toBe(102);
    expect(client.getSync().fresh).toBe(true);
    client.stop();
  });

  test('a light command is a plain-text PUT to the item state', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    const result = await client.callService('alex', 'light.kitchen', 'light', 'turn_off', { momentary: true, desiredState: 'off' });
    expect(result.ok).toBe(true);
    const put = fake.calls.find((call) => call.method === 'PUT');
    expect(put).toEqual({ url: '/rest/items/Kitchen_Light/state', method: 'PUT', body: 'OFF' });
    client.stop();
  });

  test('a media volume command targets the paired volume item as a percent', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    await client.callService('alex', 'media_player.living_room', 'media_player', 'volume_set', { data: { volume_level: 0.35 } });
    const put = fake.calls.find((call) => call.method === 'PUT');
    expect(put?.url).toBe('/rest/items/LivingRoom_MediaPlayer_Volume/state');
    expect(put?.body).toBe('35');
    client.stop();
  });

  test('a rule-bound action runs its openHAB rule instead of sending ON to an item', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', {
      fetch: fake.fetchFn,
      items: { 'script.bedtime': 'rule:bedtime_rule' },
    });
    await client.start();
    expect(client.actionTarget('script.bedtime')).toBe('rule:bedtime_rule');
    const result = await client.callService('alex', 'script.bedtime', 'script', 'turn_on');
    expect(result).toEqual({ ok: true });
    expect(fake.calls.find((call) => call.url === '/rest/rules/bedtime_rule/runnow')).toEqual({
      url: '/rest/rules/bedtime_rule/runnow',
      method: 'POST',
      body: '{}',
    });
    expect(fake.calls.some((call) => call.method === 'PUT')).toBe(false);
    client.stop();
  });

  test('an explicit action alias appears in states without hiding its device', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', {
      fetch: fake.fetchFn,
      items: { 'scene.movie_time': 'Kitchen_Light' },
    });
    await client.start();
    const states = client.getStates();
    expect(states.find((state) => state.entity_id === 'scene.movie_time')?.attributes.friendly_name).toBe('Kitchen Light');
    expect(states.find((state) => state.entity_id === 'light.kitchen')?.state).toBe('on');
    client.stop();
  });

  test('runScript sends ON to an item target instead of calling its item name as a rule', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', {
      fetch: fake.fetchFn,
      items: { 'script.zone_mode': 'Kitchen_Light' },
    });
    await client.start();
    const result = await client.runScript('script.zone_mode', { cue: 'start' });
    expect(result).toEqual({ ok: true });
    expect(fake.calls.some((call) => call.url.includes('/rest/rules/'))).toBe(false);
    expect(fake.calls.find((call) => call.method === 'PUT')).toEqual({
      url: '/rest/items/Kitchen_Light/state',
      method: 'PUT',
      body: 'ON',
    });
    client.stop();
  });

  test('an unknown service is refused without touching the house', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    const before = fake.calls.length;
    const result = await client.callService('alex', 'light.kitchen', 'light', 'media_seek');
    expect(result).toEqual({ ok: false, reason: 'not_allowed', message: 'That command is not available.' });
    expect(fake.calls.length).toBe(before);
    client.stop();
  });

  test('the SSE stream pushes a state change into the cache', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    fake.push('data: {"topic":"openhab/items/Kitchen_Light/statechanged","payload":"{\\"value\\":\\"80\\"}","type":"ItemStateChangedEvent"}\n\n');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.getState('light.kitchen')?.state).toBe('on');
    expect(client.getState('light.kitchen')?.attributes.brightness).toBe(204);
    expect(client.getSync().mode).toBe('push');
    client.stop();
  });

  test('a weather entity is synthesized from the configured items', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', {
      fetch: fake.fetchFn,
      temperatureItem: 'LocalWeather_Temperature',
      conditionItem: 'LocalWeather_Condition',
    });
    await client.start();
    const weather = client.getState('weather.forecast_home');
    expect(weather?.state).toBe('cloudy');
    expect(weather?.attributes.temperature).toBe(19);
    expect(weather?.attributes.temperature_unit).toBe('°C');
    client.stop();
  });

  test('features openHAB cannot represent say so instead of inventing data', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    await expect(client.weatherForecasts('weather.forecast_home')).rejects.toThrow(/forecast/);
    await expect(client.snapshot('camera.front')).rejects.toThrow(/camera/);
    client.stop();
  });
});

/**
 * A real openHAB house does not name its items after the Burrow's convention:
 * openHAB names have no dot and no domain word (`KitchenCeiling`). Everything
 * below is read from the item's own type and label instead.
 */
describe('a house whose items are named the openHAB way', () => {
  const inventory: OpenHabItem[] = [
    item({ name: 'KitchenCeiling', type: 'Dimmer', state: 'ON', label: 'Kitchen Ceiling' }),
    item({ name: 'LivingRoomSonos', type: 'Player', state: 'PAUSE', label: 'Living Room' }),
    item({ name: 'LivingRoomSonos_Volume', type: 'Dimmer', state: '40' }),
    item({ name: 'HallwayContact', type: 'Contact', state: 'OPEN', label: 'Hallway Door' }),
    item({ name: 'GarageContact', type: 'Contact', state: 'CLOSED', label: 'Garage Motion' }),
    item({ name: 'GreenhouseSensor', type: 'Number:Temperature', state: '18.5 °C', label: 'Greenhouse Temperature' }),
    item({ name: 'AstroSunrise', type: 'DateTime', state: '2026-12-07T07:30:00.000+0000' }),
    item({ name: 'SolarOutput', type: 'Number:Power', state: '412 W', label: 'Solar Output' }),
  ];

  function fakeOpenHab(items: OpenHabItem[] = inventory) {
    const calls: { url: string; method: string; body?: string }[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      calls.push({ url: url.pathname, method, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.pathname === '/rest/items') return Response.json(items);
      if (url.pathname === '/rest/events') return new Response(null, { status: 204 });
      const match = /^\/rest\/items\/([^/]+)(\/state)?$/.exec(url.pathname);
      if (!match) return new Response(null, { status: 404 });
      const found = items.find((entry) => entry.name === decodeURIComponent(match[1]!));
      if (!found) return new Response(null, { status: 404 });
      if (method === 'PUT') return new Response(null, { status: 200 });
      return Response.json(found);
    }) as typeof fetch;
    return { fetchFn, calls };
  }

  test('every item gets the id its type and label give it', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    expect(client.getStates().map((state) => state.entity_id).sort()).toEqual([
      'binary_sensor.garage_motion',
      'binary_sensor.hallway_door',
      'light.kitchen_ceiling',
      'light.living_room_sonos_volume',
      'media_player.living_room',
      'sensor.greenhouse_temperature',
    ]);
    // A DateTime item and a plain Number say nothing the wall draws, so they are
    // not given names; a temperature is.
    expect(client.getStates().some((state) => state.attributes.friendly_name === 'AstroSunrise')).toBe(false);
    expect(client.getStates().some((state) => state.attributes.friendly_name === 'Solar Output')).toBe(false);
    expect(client.getStates().some((state) => state.entity_id === 'sensor.greenhouse_temperature')).toBe(true);
    client.stop();
  });

  test('a dimmer that reports ON is on, not off', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    const state = client.getState('light.kitchen_ceiling');
    expect(state?.state).toBe('on');
    expect(state?.attributes.brightness).toBe(255);
    expect(client.getState('light.living_room_sonos_volume')?.attributes.brightness).toBe(102);
    client.stop();
  });

  test('a contact is a door, or a motion sensor when it says so', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    expect(client.getState('binary_sensor.hallway_door')?.attributes.device_class).toBe('door');
    expect(client.getState('binary_sensor.hallway_door')?.state).toBe('open');
    expect(client.getState('binary_sensor.garage_motion')?.attributes.device_class).toBe('motion');
    const temperature = client.getState('sensor.greenhouse_temperature');
    expect(temperature?.attributes.device_class).toBe('temperature');
    expect(temperature?.state).toBe('18.5');
    client.stop();
  });

  test('the house map reads them as lights, doors, motion, temperature and media', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    const kinds = new Map(client.getStates().map((state) => [state.entity_id, deriveMapKind(state)]));
    expect(kinds.get('light.kitchen_ceiling')).toBe('light');
    expect(kinds.get('binary_sensor.hallway_door')).toBe('door');
    expect(kinds.get('binary_sensor.garage_motion')).toBe('motion');
    expect(kinds.get('sensor.greenhouse_temperature')).toBe('temp');
    expect(kinds.get('media_player.living_room')).toBe('media');
    client.stop();
  });

  test('commands reach the item the id came from', async () => {
    const fake = fakeOpenHab();
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    await client.callService('alex', 'light.kitchen_ceiling', 'light', 'turn_off', { momentary: true });
    expect(fake.calls.find((call) => call.method === 'PUT')).toEqual({
      url: '/rest/items/KitchenCeiling/state',
      method: 'PUT',
      body: 'OFF',
    });
    await client.callService('alex', 'media_player.living_room', 'media_player', 'volume_set', { data: { volume_level: 0.35 } });
    expect(fake.calls.filter((call) => call.method === 'PUT').at(-1)).toEqual({
      url: '/rest/items/LivingRoomSonos_Volume/state',
      method: 'PUT',
      body: '35',
    });
    client.stop();
  });

  test('two items that read as the same id are told apart', async () => {
    const fake = fakeOpenHab([
      item({ name: 'LampA', type: 'Dimmer', state: '40', label: 'Reading Lamp' }),
      item({ name: 'LampB', type: 'Dimmer', state: '0', label: 'Reading Lamp' }),
    ]);
    const client = new OpenHabClient('http://openhab.test:8080', 'token', { fetch: fake.fetchFn });
    await client.start();
    expect(client.getStates().map((state) => state.entity_id).sort()).toEqual(['light.reading_lamp', 'light.reading_lamp_2']);
    await client.callService('alex', 'light.reading_lamp_2', 'light', 'turn_on', { momentary: true });
    expect(fake.calls.find((call) => call.method === 'PUT')?.url).toBe('/rest/items/LampB/state');
    client.stop();
  });
});
