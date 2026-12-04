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
  hsbToRgb,
  itemFor,
  openHabItemMap,
  stateFromItem,
  type OpenHabItem,
} from '../server/openhab.ts';

const item = (over: Partial<OpenHabItem> & { name: string; type: string; state: string }): OpenHabItem => over;

describe('openHAB item naming', () => {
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
    expect(await client.musicPlayers()).toEqual(new Map());
    expect(await client.observeMusicRooms(new AbortController().signal)).toBe(false);
    client.stop();
  });
});
