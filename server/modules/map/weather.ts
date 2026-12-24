/**
 * THE WEATHER: lane D3's file (F3, ISC-30
 * to ISC-33, ISC-105).
 *
 * The wall's weather comes from the house's Home Assistant through this
 * server, never from the wall page (ISC-33): the Map's wall block carries it
 * as `weather` (`index.ts` asks `panelWeather` on every panel read).
 *
 * - The reading now is the weather entity's state, which the house client
 *   already keeps current over its socket: the sky in a word, the
 *   temperature, its unit and when Home Assistant last changed it.
 * - The days ahead come from the one forecast read the house admits
 *   (`HomeAssistantClient.weatherForecasts`, `weather.get_forecasts`), kept in
 *   memory and asked again every FORECAST_EVERY_MS while the wall is read. A
 *   panel read never waits for it.
 * - Weather unavailable or more than two hours old is never handed on as
 *   current (ISC-32): an unknown or unavailable sky is no reading at all, an
 *   old or unsynced one is marked `stale` with the time it was taken, and a
 *   forecast older than two hours is no forecast.
 * - With no weather entity named (`BURROW_WEATHER_ENTITY`, e.g.
 *   `weather.forecast_home`) the house path is dormant: no key on the panel, no
 *   read of the house.
 * - OpenWeatherMap (`BURROW_OWM_API_KEY` and `BURROW_OWM_CITY`, see `owm.ts`)
 *   is a direct source: when both are set it wins over the house path, with no
 *   openHAB, Home Assistant or weather entity needed. The current reading and
 *   the 5 day forecast are kept in memory, read again every OWM_EVERY_MS, and
 *   age out by the same two-hour rule.
 *
 * No table, no route, nothing exported: the forecast is the house's copy (or
 * OpenWeatherMap's), read again within minutes of a restart.
 */

import type { DB } from '../../db.ts';
import {
  HA_WEATHER_ENTITY,
  isWeatherCondition,
  type HAForecastDay,
  type HAState,
  type HomeAssistantClient,
} from '../../ha.ts';
import { demoWeatherForecastDays, isMapDemo } from '../../demo/index.ts';
import { houseTimeZone } from '../calendar/time.ts';
import { fetchOwm, owmConfig, type OwmConfig, type OwmNow } from './owm.ts';

export const READY: boolean = true;

/** One day ahead, as the wall draws it: shaped like `MapWeatherDay` in `client/src/api.ts`. */
export type WeatherDayView = { day: string; condition: string; high: number | null; low: number | null };

/** The wall's weather: shaped like `MapWeather` in `client/src/api.ts`. */
export type WeatherView = {
  now: { condition: string; temperature: number | null; unit: string | null; observed_at: string | null; stale: boolean } | null;
  forecast: WeatherDayView[];
  /**
   * When the house gave the days in `forecast`, or null when it holds none:
   * the wall withholds a forecast it has held over two hours on its own clock
   * (ISC-32), as it rechecks the reading now.
   */
  forecast_at: string | null;
};

/** Weather older than this is not current (ISC-32). */
export const WEATHER_MAX_AGE_MS = 2 * 60 * 60 * 1_000;
/** How often the forecast is read again while the wall is being read. */
export const FORECAST_EVERY_MS = 30 * 60 * 1_000;
/** After a failed forecast read, the next try waits this long. */
export const FORECAST_RETRY_MS = 5 * 60 * 1_000;
/** How often OpenWeatherMap is read again while the wall is being read (its model updates every 10 minutes). */
export const OWM_EVERY_MS = 10 * 60 * 1_000;
/** The most days ahead the wall is handed, today included (the Month page's ten). */
export const FORECAST_DAYS = 10;

const houseDayFormatters = new Map<string, Intl.DateTimeFormat>();
/** The house day an instant falls on, as YYYY-MM-DD (the calendar block's `date` form). */
export function houseDayOf(at: Date): string {
  const zone = houseTimeZone();
  let fmt = houseDayFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    houseDayFormatters.set(zone, fmt);
  }
  const parts = fmt.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The weather entity named for the wall, or null: dormant. A malformed name is dormant too. */
export function weatherEntity(env: Record<string, string | undefined> = process.env): string | null {
  const id = env.BURROW_WEATHER_ENTITY?.trim();
  if (id) return HA_WEATHER_ENTITY.test(id) ? id : null;
  if (env === process.env && isMapDemo()) return 'weather.forecast_home';
  return null;
}

// ---------------------------------------------------------------- held answers, kept in memory

type Held<T> = { key: string; value: T | null; fetchedAt: number | null; triedAt: number | null; ok: boolean; reading?: Promise<void> };

const newHeld = <T>(key: string): Held<T> => ({ key, value: null, fetchedAt: null, triedAt: null, ok: false });

/** Never read, older than `every`, or FORECAST_RETRY_MS after a failure. */
function due<T>(entry: Held<T>, at: number, every: number): boolean {
  if (entry.reading) return false;
  if (entry.triedAt === null) return true;
  return at - entry.triedAt >= (entry.ok ? every : FORECAST_RETRY_MS);
}

/**
 * Read once now. One read at a time per entry; a failure keeps what was held
 * (it ages out after two hours) and is tried again after FORECAST_RETRY_MS.
 * Never throws.
 */
function load<T>(entry: Held<T>, read: () => Promise<T>, at: () => number): Promise<void> {
  if (entry.reading) return entry.reading;
  entry.triedAt = at();
  entry.reading = read()
    .then((value) => { entry.value = value; entry.fetchedAt = at(); entry.ok = true; })
    .catch(() => { entry.ok = false; })
    .finally(() => { entry.reading = undefined; });
  return entry.reading;
}

const houseForecast = new WeakMap<HomeAssistantClient, Held<HAForecastDay[]>>();

function heldFor(client: HomeAssistantClient, entity: string): Held<HAForecastDay[]> {
  let entry = houseForecast.get(client);
  if (!entry || entry.key !== entity) {
    entry = newHeld(entity);
    houseForecast.set(client, entry);
  }
  return entry;
}

/** The forecast read in flight for this client, or a settled promise; for tests. */
export function forecastSettled(client: HomeAssistantClient): Promise<void> {
  return houseForecast.get(client)?.reading ?? Promise.resolve();
}

// ---------------------------------------------------------------- the view, pure

const finite = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 200 ? v : null;
const unitText = (v: unknown): string | null => typeof v === 'string' && v.length > 0 && v.length <= 8 ? v : null;
const iso = (v: unknown): string | null => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;

/** A reading's age against the wall's clock; no time, from the future, or over two hours old is stale. */
function readingStale(observed: string | null, at: Date, fresh = true): boolean {
  const age = observed === null ? Infinity : at.getTime() - Date.parse(observed);
  return !fresh || observed === null || age > WEATHER_MAX_AGE_MS || age < -60_000;
}

function makeReading(
  condition: string,
  temperature: number | null,
  unit: string | null,
  observed: string | null,
  at: Date,
  fresh = true,
): NonNullable<WeatherView['now']> {
  return { condition, temperature, unit, observed_at: observed, stale: readingStale(observed, at, fresh) };
}

/**
 * The reading now, from the entity's state. No state, or a sky Home Assistant
 * does not name (`unknown`, `unavailable`), is no reading: null. A reading
 * taken over two hours ago, from the future, with no time, or while the house
 * client is not in step with the house, is `stale`.
 */
export function readingNow(state: HAState | undefined, houseFresh: boolean, at: Date): WeatherView['now'] {
  if (!state || !isWeatherCondition(state.state)) return null;
  return makeReading(state.state, finite(state.attributes.temperature), unitText(state.attributes.temperature_unit), iso(state.last_updated), at, houseFresh);
}

/**
 * The days ahead, from the held forecast: none if it was read over two hours
 * ago (or never); otherwise one entry per house day from today on, the first
 * Home Assistant gives for that day, at most FORECAST_DAYS. A day with no sky,
 * no high and no low says nothing and is left out; an unknown sky is ''.
 */
export function daysAhead(days: readonly HAForecastDay[], fetchedAt: number | null, at: Date): WeatherDayView[] {
  if (fetchedAt === null || at.getTime() - fetchedAt > WEATHER_MAX_AGE_MS || fetchedAt - at.getTime() > 60_000) return [];
  const today = houseDayOf(at);
  const out: WeatherDayView[] = [];
  const seen = new Set<string>();
  for (const item of days) {
    const day = houseDayOf(new Date(item.datetime));
    if (day < today || seen.has(day)) continue;
    if (item.condition === null && item.temperature === null && item.templow === null) continue;
    seen.add(day);
    out.push({ day, condition: item.condition ?? '', high: item.temperature, low: item.templow });
    if (out.length === FORECAST_DAYS) break;
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/** The wall's weather from a reading and held days; forecast_at only while the days are fresh. */
function view(now: WeatherView['now'], days: readonly HAForecastDay[], fetchedAt: number | null, at: Date): WeatherView {
  const forecast = daysAhead(days, fetchedAt, at);
  return {
    now,
    forecast,
    forecast_at: forecast.length && fetchedAt !== null ? new Date(fetchedAt).toISOString() : null,
  };
}

/** The wall's weather from what the house client holds, or undefined while dormant. */
function weatherFrom(client: HomeAssistantClient | undefined, entity: string | null, at: Date): WeatherView | undefined {
  if (!client || !entity) return undefined;
  const entry = heldFor(client, entity);
  return view(readingNow(client.getState(entity), client.getSync().fresh, at), entry.value ?? [], entry.fetchedAt, at);
}

// ---------------------------------------------------------------- OpenWeatherMap, kept in memory

type OwmAnswer = { now: OwmNow; days: HAForecastDay[] };
let owmHeld: Held<OwmAnswer> | null = null;

function owmHeldFor(config: OwmConfig): Held<OwmAnswer> {
  const key = `${config.units}\u0000${config.city}\u0000${config.key}`;
  if (!owmHeld || owmHeld.key !== key) owmHeld = newHeld(key);
  return owmHeld;
}

/** The OpenWeatherMap read in flight, or a settled promise; for tests. */
export function owmSettled(): Promise<void> {
  return owmHeld?.reading ?? Promise.resolve();
}

/** Forget what OpenWeatherMap gave and which settings it was for; for tests. */
export function resetOwmWeather(): void {
  owmHeld = null;
}

/** The wall's weather straight from OpenWeatherMap, or undefined while unconfigured. */
function owmWeather(at: Date): WeatherView | undefined {
  const config = owmConfig();
  if (!config) return undefined;
  const entry = owmHeldFor(config);
  if (due(entry, at.getTime(), OWM_EVERY_MS)) void load(entry, () => fetchOwm(config, houseDayOf), () => at.getTime());
  const held = entry.value;
  const now = held ? makeReading(held.now.condition, held.now.temperature, held.now.unit, held.now.observed_at, at) : null;
  return view(now, held?.days ?? [], entry.fetchedAt, at);
}

/**
 * The wall panel's `weather`; undefined adds no key. When OpenWeatherMap is
 * configured it wins and the house is not asked; otherwise each read asks the
 * house's forecast again when it is due, without waiting for it: this read
 * answers with what is held, and the next one carries the new days.
 */
export function panelWeather(_db: DB, client: HomeAssistantClient | undefined, at: Date): WeatherView | undefined {
  const direct = owmWeather(at);
  if (direct) return direct;
  const entity = weatherEntity();
  if (!client || !entity) return undefined;
  const entry = heldFor(client, entity);
  if (isMapDemo() && !process.env.BURROW_WEATHER_ENTITY?.trim()) {
    entry.value = demoWeatherForecastDays(at.getTime());
    entry.fetchedAt = at.getTime();
    entry.triedAt = at.getTime();
    entry.ok = true;
  }
  // One clock for the whole read: the panel's own instant.
  if (due(entry, at.getTime(), FORECAST_EVERY_MS)) {
    void load(entry, () => client.weatherForecasts(entity), () => at.getTime());
  }
  return weatherFrom(client, entity, at);
}
