/**
 * OpenWeatherMap as a direct weather source for the wall: no openHAB and no
 * Home Assistant. The free Current Weather and 5 day / 3 hour forecast answers
 * are made up here; the transport is a fixture fetch, never the network.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { configureHomeAssistant, HA_WEATHER_CONDITIONS, type HAWeatherCondition, type HomeAssistantClient } from '../server/ha.ts';
import { rid } from '../server/lib/ids.ts';
import { seedUsers } from '../server/seed.ts';
import * as owm from '../server/modules/map/owm.ts';
import * as weather from '../server/modules/map/weather.ts';

const KEY = 'owm-test-key-must-not-leak';
const CITY = 'Chicago,US';
const HOUR = 60 * 60 * 1_000;
// 2:00 PM in the house (Chicago) on 22 November 2026.
const AT = new Date('2026-11-22T20:00:00Z');
const sec = (iso: string): number => Date.parse(iso) / 1000;

const NOW = {
  weather: [{ id: 802, main: 'Clouds', description: 'scattered clouds', icon: '03d' }],
  main: { temp: 61.4, temp_min: 54, temp_max: 64, humidity: 62 },
  dt: sec('2026-11-22T19:45:00Z'),
  name: 'Chicago',
  cod: 200,
};

// 3-hour entries across three house days (Chicago, UTC-6 in November). Each
// day's sky is the entry nearest local noon; the high and low span the day.
const FORECAST = {
  cod: '200',
  city: { name: 'Chicago', timezone: -21600 },
  list: [
    // 22 November: 3:00 PM local, the only entry.
    { dt: sec('2026-11-22T21:00:00Z'), main: { temp: 60, temp_min: 58, temp_max: 63 }, weather: [{ id: 800, icon: '01d' }], sys: { pod: 'd' } },
    // 23 November: midnight, 9 AM, noon and 9 PM local.
    { dt: sec('2026-11-23T06:00:00Z'), main: { temp: 45, temp_min: 42, temp_max: 46 }, weather: [{ id: 601, icon: '13n' }], sys: { pod: 'n' } },
    { dt: sec('2026-11-23T15:00:00Z'), main: { temp: 50, temp_min: 48, temp_max: 51 }, weather: [{ id: 803, icon: '04d' }], sys: { pod: 'd' } },
    { dt: sec('2026-11-23T18:00:00Z'), main: { temp: 52, temp_min: 44, temp_max: 54 }, weather: [{ id: 500, icon: '10d' }], sys: { pod: 'd' } },
    { dt: sec('2026-11-24T03:00:00Z'), main: { temp: 53, temp_min: 50, temp_max: 56 }, weather: [{ id: 804, icon: '04d' }], sys: { pod: 'd' } },
    // 24 November: 3 AM, noon and 6 PM local.
    { dt: sec('2026-11-24T09:00:00Z'), main: { temp: 46, temp_min: 45, temp_max: 48 }, weather: [{ id: 800, icon: '01n' }], sys: { pod: 'n' } },
    { dt: sec('2026-11-24T18:00:00Z'), main: { temp: 57, temp_min: 47, temp_max: 58 }, weather: [{ id: 202, icon: '11d' }], sys: { pod: 'd' } },
    { dt: sec('2026-11-25T00:00:00Z'), main: { temp: 50, temp_min: 48, temp_max: 51 }, weather: [{ id: 500, icon: '10d' }], sys: { pod: 'd' } },
    // A bad time is dropped whole.
    { dt: 'bad', main: { temp: 999, temp_min: 0, temp_max: 999 }, weather: [{ id: 800, icon: '01d' }] },
  ],
};

const ENV_KEYS = ['BURROW_OWM_API_KEY', 'BURROW_OWM_CITY', 'BURROW_OWM_UNITS'] as const;
const originalEnv = new Map<string, string | undefined>();

const clearOwmEnv = (): void => {
  for (const key of ENV_KEYS) delete process.env[key];
};

const setOwmEnv = (units?: string): void => {
  clearOwmEnv();
  process.env.BURROW_OWM_API_KEY = KEY;
  process.env.BURROW_OWM_CITY = CITY;
  if (units) process.env.BURROW_OWM_UNITS = units;
};

let calls: string[] = [];
let reply: (url: URL) => Response = (url) => Response.json(url.pathname.endsWith('/forecast') ? FORECAST : NOW);

function mockOwm(): void {
  calls = [];
  owm.setOwmFetch(async (input) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    return reply(url);
  });
}

beforeAll(() => {
  for (const key of ENV_KEYS) originalEnv.set(key, process.env[key]);
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

afterEach(() => {
  clearOwmEnv();
  weather.resetOwmWeather();
  owm.setOwmFetch(null);
});

describe('OpenWeatherMap settings', () => {
  test('a key and a city are both needed; units default to imperial, metric is taken', () => {
    expect(owm.owmConfig({})).toBeNull();
    expect(owm.owmConfig({ BURROW_OWM_API_KEY: 'key-only' })).toBeNull();
    expect(owm.owmConfig({ BURROW_OWM_CITY: 'Chicago,US' })).toBeNull();
    expect(owm.owmConfig({ BURROW_OWM_API_KEY: '  ', BURROW_OWM_CITY: 'Chicago,US' })).toBeNull();
    expect(owm.owmConfig({ BURROW_OWM_API_KEY: ' k ', BURROW_OWM_CITY: ' Chicago,US ' }))
      .toEqual({ key: 'k', city: 'Chicago,US', units: 'imperial' });
    expect(owm.owmConfig({ BURROW_OWM_API_KEY: 'k', BURROW_OWM_CITY: 'Oslo,NO', BURROW_OWM_UNITS: ' Metric ' })!.units).toBe('metric');
    expect(owm.owmConfig({ BURROW_OWM_API_KEY: 'k', BURROW_OWM_CITY: 'Oslo,NO', BURROW_OWM_UNITS: 'standard' })!.units).toBe('imperial');
  });
});

describe('OpenWeatherMap conditions become the wall\'s skies', () => {
  test('each code maps to one of Home Assistant\'s fifteen conditions, or nothing', () => {
    const cases: [number, string, string | undefined, HAWeatherCondition | null][] = [
      [200, '11d', undefined, 'lightning-rainy'],
      [211, '11d', undefined, 'lightning'],
      [300, '09d', undefined, 'rainy'],
      [500, '10d', undefined, 'rainy'],
      [502, '10d', undefined, 'pouring'],
      [511, '13d', undefined, 'snowy-rainy'],
      [522, '09d', undefined, 'pouring'],
      [600, '13d', undefined, 'snowy'],
      [613, '13d', undefined, 'snowy-rainy'],
      [620, '13d', undefined, 'snowy'],
      [701, '50d', undefined, 'fog'],
      [741, '50d', undefined, 'fog'],
      [771, '50d', undefined, 'windy'],
      [781, '50d', undefined, 'exceptional'],
      [800, '01d', undefined, 'sunny'],
      [800, '01n', undefined, 'clear-night'],
      [800, '01d', 'n', 'clear-night'],
      [801, '02d', undefined, 'partlycloudy'],
      [803, '04d', undefined, 'cloudy'],
      [906, '50d', undefined, 'hail'],
      [999, '01d', undefined, null],
    ];
    for (const [code, icon, pod, expected] of cases) {
      expect(owm.owmCondition(code, icon, pod), `${code} ${icon}`).toBe(expected);
      if (expected !== null) expect(HA_WEATHER_CONDITIONS).toContain(expected);
    }
    expect(owm.owmCondition(Number.NaN)).toBeNull();
  });
});

describe('OpenWeatherMap answers are narrowed', () => {
  test('current weather: sky, temperature, unit and when it was taken; a refusal is no reading', () => {
    expect(owm.parseOwmNow(NOW, 'imperial')).toEqual({
      condition: 'partlycloudy', temperature: 61.4, unit: '°F', observed_at: '2026-11-22T19:45:00.000Z',
    });
    expect(owm.parseOwmNow(NOW, 'metric')!.unit).toBe('°C');
    expect(owm.parseOwmNow({ cod: '404', message: 'city not found' }, 'imperial')).toBeNull();
    expect(owm.parseOwmNow({ weather: [{ id: 999 }], main: { temp: 50 }, dt: 1 }, 'imperial')).toBeNull();
    expect(owm.parseOwmNow('not json', 'imperial')).toBeNull();
    const noTemp = owm.parseOwmNow({ weather: [{ id: 800, icon: '01d' }], dt: sec('2026-11-22T19:45:00Z') }, 'imperial');
    expect(noTemp).toEqual({ condition: 'sunny', temperature: null, unit: '°F', observed_at: '2026-11-22T19:45:00.000Z' });
  });

  test('the 3-hour list becomes one entry a house day: high and low over the day, sky nearest local noon', () => {
    const days = owm.parseOwmDays(FORECAST, weather.houseDayOf);
    expect(days).toEqual([
      { datetime: '2026-11-22T21:00:00.000Z', condition: 'sunny', temperature: 63, templow: 58 },
      { datetime: '2026-11-23T18:00:00.000Z', condition: 'rainy', temperature: 56, templow: 42 },
      { datetime: '2026-11-24T18:00:00.000Z', condition: 'lightning-rainy', temperature: 58, templow: 45 },
    ]);
    expect(weather.daysAhead(days, AT.getTime() - 60_000, AT)).toEqual([
      { day: '2026-11-22', condition: 'sunny', high: 63, low: 58 },
      { day: '2026-11-23', condition: 'rainy', high: 56, low: 42 },
      { day: '2026-11-24', condition: 'lightning-rainy', high: 58, low: 45 },
    ]);
    expect(owm.parseOwmDays({}, weather.houseDayOf)).toEqual([]);
    expect(owm.parseOwmDays({ list: [null, { dt: 'bad' }] }, weather.houseDayOf)).toEqual([]);
  });
});

describe('direct from OpenWeatherMap through panelWeather', () => {
  beforeEach(() => {
    reply = (url) => Response.json(url.pathname.endsWith('/forecast') ? FORECAST : NOW);
    mockOwm();
    weather.resetOwmWeather();
    setOwmEnv();
  });

  test('no key or no city leaves the feature dormant and asks nothing', () => {
    clearOwmEnv();
    expect(weather.panelWeather(null as never, undefined, AT)).toBeUndefined();
    process.env.BURROW_OWM_API_KEY = 'key-only';
    expect(weather.panelWeather(null as never, undefined, AT)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('works with no house client: both calls carry city, key and units; first read asks, next carries the weather', async () => {
    const at = (ms: number) => new Date(AT.getTime() + ms);
    const first = weather.panelWeather(null as never, undefined, at(0))!;
    expect(first).toEqual({ now: null, forecast: [], forecast_at: null });
    expect(calls.length).toBe(2);
    await weather.owmSettled();
    const held = weather.panelWeather(null as never, undefined, at(60_000))!;
    expect(held.now).toEqual({
      condition: 'partlycloudy', temperature: 61.4, unit: '°F',
      observed_at: '2026-11-22T19:45:00.000Z', stale: false,
    });
    expect(held.forecast).toEqual([
      { day: '2026-11-22', condition: 'sunny', high: 63, low: 58 },
      { day: '2026-11-23', condition: 'rainy', high: 56, low: 42 },
      { day: '2026-11-24', condition: 'lightning-rainy', high: 58, low: 45 },
    ]);
    expect(held.forecast_at).toBe(at(0).toISOString());
    expect(JSON.stringify(held)).not.toContain(KEY);
    expect(calls.every((url) => url.startsWith('https://api.openweathermap.org/data/2.5/'))).toBe(true);
    expect(calls.some((url) => url.includes('/data/2.5/weather?'))).toBe(true);
    expect(calls.some((url) => url.includes('/data/2.5/forecast?'))).toBe(true);
    for (const url of calls) {
      const parsed = new URL(url);
      expect(parsed.searchParams.get('q')).toBe(CITY);
      expect(parsed.searchParams.get('appid')).toBe(KEY);
      expect(parsed.searchParams.get('units')).toBe('imperial');
    }
  });

  test('when set, OpenWeatherMap wins and a house client is not asked', async () => {
    let asked = 0;
    const client = {
      weatherForecasts: async () => { asked++; return []; },
      getState: () => { asked++; return undefined; },
      getSync: () => ({ fresh: true }),
    } as unknown as HomeAssistantClient;
    const before = process.env.BURROW_WEATHER_ENTITY;
    process.env.BURROW_WEATHER_ENTITY = 'weather.forecast_home';
    try {
      weather.panelWeather(null as never, client, AT);
      await weather.owmSettled();
      const view = weather.panelWeather(null as never, client, AT)!;
      expect(view.now).toMatchObject({ condition: 'partlycloudy', temperature: 61.4 });
      expect(view.forecast.length).toBe(3);
      expect(asked).toBe(0);
    } finally {
      if (before === undefined) delete process.env.BURROW_WEATHER_ENTITY; else process.env.BURROW_WEATHER_ENTITY = before;
    }
  });

  test('one read at a time, again after ten minutes, five minutes after a failure, and gone after two hours', async () => {
    const at = (ms: number) => new Date(AT.getTime() + ms);
    weather.panelWeather(null as never, undefined, at(0));
    weather.panelWeather(null as never, undefined, at(1_000));
    await weather.owmSettled();
    expect(calls.length).toBe(2);
    expect(weather.panelWeather(null as never, undefined, at(60_000))!.forecast.length).toBe(3);
    weather.panelWeather(null as never, undefined, at(weather.OWM_EVERY_MS - 1));
    expect(calls.length).toBe(2);
    weather.panelWeather(null as never, undefined, at(weather.OWM_EVERY_MS));
    await weather.owmSettled();
    expect(calls.length).toBe(4);

    const failedAt = weather.OWM_EVERY_MS * 2;
    reply = () => new Response('Server error', { status: 500 });
    weather.panelWeather(null as never, undefined, at(failedAt));
    await weather.owmSettled();
    expect(calls.length).toBe(6);
    // The failure keeps what was held, still inside its two hours.
    const kept = weather.panelWeather(null as never, undefined, at(failedAt + 1_000))!;
    expect(kept.now!.condition).toBe('partlycloudy');
    expect(kept.forecast.length).toBe(3);
    weather.panelWeather(null as never, undefined, at(failedAt + weather.FORECAST_RETRY_MS - 1));
    expect(calls.length).toBe(6);
    reply = (url) => Response.json(url.pathname.endsWith('/forecast') ? FORECAST : NOW);
    const goodAt = failedAt + weather.FORECAST_RETRY_MS;
    weather.panelWeather(null as never, undefined, at(goodAt));
    await weather.owmSettled();
    expect(calls.length).toBe(8);
    expect(weather.panelWeather(null as never, undefined, at(goodAt + 1_000))!.forecast.length).toBe(3);

    // Failures go on; two hours after the last good read the forecast is gone and the reading is stale.
    reply = () => new Response('Server error', { status: 500 });
    const late = at(goodAt + 2 * HOUR + 1_000);
    const expired = weather.panelWeather(null as never, undefined, late)!;
    await weather.owmSettled();
    expect(expired.forecast).toEqual([]);
    expect(expired.forecast_at).toBeNull();
    expect(expired.now!.stale).toBe(true);
  });

  test('a different city or unit starts a fresh read and carries the right unit', async () => {
    const at = (ms: number) => new Date(AT.getTime() + ms);
    weather.panelWeather(null as never, undefined, at(0));
    await weather.owmSettled();
    expect(calls.length).toBe(2);

    process.env.BURROW_OWM_CITY = 'Paris,FR';
    weather.panelWeather(null as never, undefined, at(1_000));
    await weather.owmSettled();
    expect(calls.length).toBe(4);
    expect(calls.slice(2).every((url) => new URL(url).searchParams.get('q') === 'Paris,FR')).toBe(true);

    delete process.env.BURROW_OWM_CITY;
    process.env.BURROW_OWM_CITY = CITY;
    process.env.BURROW_OWM_UNITS = 'metric';
    weather.panelWeather(null as never, undefined, at(2_000));
    await weather.owmSettled();
    expect(calls.length).toBe(6);
    expect(new URL(calls[4]!).searchParams.get('units')).toBe('metric');
    expect(weather.panelWeather(null as never, undefined, at(3_000))!.now!.unit).toBe('°C');
  });
});

describe('on the wall panel without a house', () => {
  let tmp: string;
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'burrow-weather-owm-'));
  });
  afterEach(() => {
    configureHomeAssistant(null);
    clearOwmEnv();
    weather.resetOwmWeather();
    owm.setOwmFetch(null);
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  const panel = async (app: ReturnType<typeof createApp>) =>
    (await (await app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json()).blocks.map;

  test('set key and city, and the Map block carries OpenWeatherMap weather with no house client', async () => {
    setOwmEnv();
    const [y, m, d] = weather.houseDayOf(new Date()).split('-').map(Number);
    const list = Array.from({ length: 3 }, (_, i) => ({
      dt: new Date(Date.UTC(y!, m! - 1, d! + i, 18)).getTime() / 1000,
      main: { temp: 60 + i, temp_min: 45 + i, temp_max: 65 + i },
      weather: [{ id: 800, icon: '01d' }],
      sys: { pod: 'd' },
    }));
    reply = (url) => Response.json(url.pathname.endsWith('/forecast')
      ? { cod: '200', city: { name: 'Chicago', timezone: -21600 }, list }
      : { ...NOW, dt: Math.floor(Date.now() / 1000) });
    mockOwm();
    weather.resetOwmWeather();
    const app = createApp(join(tmp, `${rid('owm')}.sqlite`));
    seedUsers(app.db);
    try {
      const first = await panel(app);
      expect(first.weather).toEqual({ now: null, forecast: [], forecast_at: null });
      expect(calls.length).toBe(2);
      await weather.owmSettled();
      const second = await panel(app);
      expect(second.weather.now).toMatchObject({ condition: 'partlycloudy', temperature: 61.4, unit: '°F', stale: false });
      expect(second.weather.forecast.length).toBe(3);
      expect(second.weather.forecast[0]).toMatchObject({ condition: 'sunny', high: 65, low: 45 });
      // The weather's own fields only; the key is never handed to the wall.
      expect(Object.keys(second.weather).sort()).toEqual(['forecast', 'forecast_at', 'now']);
      expect(second.weather.forecast_at).not.toBeNull();
      expect(JSON.stringify(second.weather)).not.toContain(KEY);
      expect(calls.length).toBe(2);
    } finally {
      app.db.close();
    }
  });
});
