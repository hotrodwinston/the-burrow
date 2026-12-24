/**
 * OPENWEATHERMAP: a direct weather source for the wall, with no openHAB and no
 * Home Assistant (`weather.ts` is the lane and holds the cache).
 *
 * The free plan covers both calls used here:
 * - Current Weather:  `GET /data/2.5/weather?q=<city>&appid=<key>&units=<units>`
 * - 5 day / 3 hour:   `GET /data/2.5/forecast?q=<city>&appid=<key>&units=<units>`
 *
 * The key is sent as OpenWeatherMap's own `appid` query parameter and never
 * appears in an error message or on the wall panel. A free key can take up to
 * two hours to start working. Free data needs the credit "Weather data provided
 * by OpenWeatherMap", which the Integrations page shows beside these settings.
 *
 * OpenWeatherMap's condition codes are narrowed to Home Assistant's fifteen sky
 * words, the only skies the wall knows (`client/src/wall/weather/sky.ts`).
 */

import type { HAForecastDay, HAWeatherCondition } from '../../ha.ts';

const OWM_BASE = 'https://api.openweathermap.org/data/2.5';
const OWM_TIMEOUT_MS = 15_000;

type OwmUnits = 'imperial' | 'metric';
export type OwmConfig = { key: string; city: string; units: OwmUnits };

/** The reading now, before its age is judged against the wall's clock. */
export type OwmNow = {
  condition: HAWeatherCondition;
  temperature: number | null;
  unit: string;
  observed_at: string | null;
};

/**
 * The OpenWeatherMap settings, or null while either the key or the city is
 * unset: dormant. Units accept `metric` for °C; anything else is imperial (°F).
 */
export function owmConfig(env: Record<string, string | undefined> = process.env): OwmConfig | null {
  const key = env.BURROW_OWM_API_KEY?.trim();
  const city = env.BURROW_OWM_CITY?.trim();
  if (!key || !city) return null;
  const units: OwmUnits = env.BURROW_OWM_UNITS?.trim().toLowerCase() === 'metric' ? 'metric' : 'imperial';
  return { key, city, units };
}

/**
 * OpenWeatherMap weather condition code -> the wall's sky word, or null for a
 * code it does not map. `icon` (e.g. `01n`) and an optional `pod` (`n`) tell
 * clear night from clear day.
 */
export function owmCondition(code: number, icon = '', pod?: string): HAWeatherCondition | null {
  if (!Number.isFinite(code)) return null;
  // Thunderstorm: 210-211 is lightning alone, the rest carries rain.
  if (code >= 200 && code <= 232) return code >= 210 && code <= 211 ? 'lightning' : 'lightning-rainy';
  // Drizzle.
  if (code >= 300 && code <= 321) return 'rainy';
  // Rain: 502-504 heavy or extreme, 522 heavy shower; 511 freezing rain is sleet.
  if (code >= 500 && code <= 504) return code >= 502 ? 'pouring' : 'rainy';
  if (code === 511) return 'snowy-rainy';
  if (code >= 520 && code <= 531) return code === 522 ? 'pouring' : 'rainy';
  // Snow: 611-616 sleet, rain and snow, or shower sleet.
  if (code >= 600 && code <= 602) return 'snowy';
  if (code >= 611 && code <= 616) return 'snowy-rainy';
  if (code >= 620 && code <= 622) return 'snowy';
  // Atmosphere: mist, smoke, haze, dust and fog; squalls are wind, a tornado is exceptional.
  if (code === 771) return 'windy';
  if (code === 781) return 'exceptional';
  if (code === 906) return 'hail';
  if (code >= 700 && code <= 781) return 'fog';
  // Clear: day or night from the icon or the part of day.
  if (code === 800) return pod === 'n' || icon.endsWith('n') ? 'clear-night' : 'sunny';
  // Clouds: few and scattered are partly cloudy, broken and overcast are cloudy.
  if (code === 801 || code === 802) return 'partlycloudy';
  if (code === 803 || code === 804) return 'cloudy';
  return null;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 200 ? value : null;

/** OpenWeatherMap's `dt` is seconds since the epoch. */
const secondsIso = (value: unknown): string | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e11) return null;
  const date = new Date(value * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

function firstSky(item: Record<string, unknown>): { id: number; icon: string } | null {
  if (!Array.isArray(item.weather)) return null;
  const first = record(item.weather[0]);
  if (!first || typeof first.id !== 'number' || !Number.isFinite(first.id)) return null;
  return { id: first.id, icon: typeof first.icon === 'string' ? first.icon : '' };
}

/** The current-weather answer, narrowed; null for a refusal or an unmapped sky. */
export function parseOwmNow(answer: unknown, units: OwmUnits): OwmNow | null {
  const body = record(answer);
  if (!body) return null;
  const sky = firstSky(body);
  const condition = sky ? owmCondition(sky.id, sky.icon) : null;
  if (!condition) return null;
  const main = record(body.main);
  return {
    condition,
    temperature: main ? finite(main.temp) : null,
    unit: units === 'metric' ? '°C' : '°F',
    observed_at: secondsIso(body.dt),
  };
}

/**
 * The 3-hour forecast list, narrowed to one entry per house day: the high and
 * low over the day's entries, and the sky of the entry nearest noon in the
 * city's own offset. Days with no readable time are left out; the result is
 * sorted oldest first.
 */
export function parseOwmDays(answer: unknown, dayOf: (at: Date) => string): HAForecastDay[] {
  const body = record(answer);
  if (!body || !Array.isArray(body.list)) return [];
  const city = record(body.city);
  const offset = typeof city?.timezone === 'number' && Number.isFinite(city.timezone) ? city.timezone : 0;
  type Acc = { day: string; high: number | null; low: number | null; at: number; condition: HAWeatherCondition | null; distance: number };
  const byDay = new Map<string, Acc>();
  for (const raw of body.list) {
    const item = record(raw);
    if (!item) continue;
    const at = secondsIso(item.dt);
    if (at === null) continue;
    const ms = Date.parse(at);
    const day = dayOf(new Date(ms));
    const main = record(item.main);
    const temp = main ? finite(main.temp) : null;
    const high = main ? finite(main.temp_max) ?? temp : null;
    const low = main ? finite(main.temp_min) ?? temp : null;
    const sky = firstSky(item);
    const sys = record(item.sys);
    const condition = sky ? owmCondition(sky.id, sky.icon, typeof sys?.pod === 'string' ? sys.pod : undefined) : null;
    const local = new Date(ms + offset * 1000);
    const hour = local.getUTCHours() + local.getUTCMinutes() / 60;
    const distance = Math.abs(hour - 12);
    const held = byDay.get(day);
    if (!held) {
      byDay.set(day, { day, high, low, at: ms, condition, distance });
      continue;
    }
    if (high !== null && (held.high === null || high > held.high)) held.high = high;
    if (low !== null && (held.low === null || low < held.low)) held.low = low;
    if (distance < held.distance) {
      held.at = ms;
      held.condition = condition;
      held.distance = distance;
    }
  }
  return [...byDay.values()]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map((acc) => ({
      datetime: new Date(acc.at).toISOString(),
      condition: acc.condition,
      temperature: acc.high,
      templow: acc.low,
    }));
}

// ---------------------------------------------------------------- the transport

type OwmFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Tests hand in fixtures here; nothing in the suite ever reaches the network. */
let owmFetch: OwmFetch = (input, init) => globalThis.fetch(input, init);

export function setOwmFetch(next: OwmFetch | null): void {
  owmFetch = next ?? ((input, init) => globalThis.fetch(input, init));
}

async function readJson(endpoint: 'weather' | 'forecast', config: OwmConfig): Promise<unknown> {
  const url = new URL(`${OWM_BASE}/${endpoint}`);
  url.searchParams.set('q', config.city);
  url.searchParams.set('appid', config.key);
  url.searchParams.set('units', config.units);
  const response = await owmFetch(url, {
    headers: { accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(OWM_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`OpenWeatherMap answered ${response.status}`);
  return await response.json();
}

/**
 * Read the current weather and the 5 day forecast together. One failure fails
 * the read, so the caller keeps what it held. Never puts the key in an error.
 */
export async function fetchOwm(
  config: OwmConfig,
  dayOf: (at: Date) => string,
): Promise<{ now: OwmNow; days: HAForecastDay[] }> {
  const [current, forecast] = await Promise.all([
    readJson('weather', config),
    readJson('forecast', config),
  ]);
  const now = parseOwmNow(current, config.units);
  if (!now) throw new Error('OpenWeatherMap gave no current weather');
  return { now, days: parseOwmDays(forecast, dayOf) };
}
