/**
 * On this day, kept current.
 *
 * The start hook (and nothing else, C13) polls the house Immich every
 * BURROW_PENSIEVE_POLL_MS: the named people, and every year's assets on
 * today's America/Chicago date (D1: years from `/timeline/buckets`, each year
 * asked with that local day's UTC window through `/search/metadata`). A good
 * sync replaces the stored set; a failed one leaves the last good set serving
 * with its `asOf` (C14), and it reads as `stale` once that is 45 minutes old.
 *
 * Reads never reach Immich from here. The home row, the wall and `/today`
 * render the stored set, so a slow or absent Immich cannot slow them down.
 */

import type { DB } from '../../db.ts';
import { dayOf, shiftDay, startOfDay, tz } from '../calendar/time.ts';
import { albumTimelineBucket, albumTimelineBuckets, ImmichError, immichConfig, listPeople, searchMetadata, searchMetadataAll, timelineBuckets, type ImmichConfig, type TimelineBucket } from './immich.ts';
import { assetPeople, rankImages, rankYear, storedItems, timelineStoredItems, uuid, type PensieveStatus, type StoredItem, type StoredPerson } from './items.ts';
import { sweepOrphans } from './cache.ts';
import { isPensieveDemo } from '../../demo/index.ts';

const syncListeners: Array<(db: DB) => void> = [];

/** Register a background listener invoked whenever `startPensieve` records a good `today` sync. */
export function onPensieveSynced(fn: (db: DB) => void): void {
  syncListeners.push(fn);
}

export const STALE_AFTER_MS = 45 * 60 * 1000;
export const DEFAULT_POLL_MS = 900_000;
export const MIN_POLL_MS = 300_000;

export function pollMs(): number {
  const raw = Number(process.env.BURROW_PENSIEVE_POLL_MS);
  if (!process.env.BURROW_PENSIEVE_POLL_MS || !Number.isFinite(raw) || raw <= 0) return DEFAULT_POLL_MS;
  return Math.max(MIN_POLL_MS, Math.round(raw));
}

/** One day's year: every visible asset counted, `videos` of them videos, up to twelve kept to show, plus ranked Live Photos. */
export type StoredYear = { year: number; count: number; videos: number; items: StoredItem[]; live?: StoredItem[] };
/** One year of the whole library, from Immich's month buckets (C42). */
export type LibraryYear = { year: number; count: number };
/** The opt-in fallback shown when a day has no earlier-year photos: recent uploads or a chosen album. */
export type FallbackKind = 'recent' | 'album';
/**
 * A good sync: today's memories, and every year the library holds, newest
 * first. `library` rides with the day because the same bucket read finds
 * both; a set stored before it existed reads as an empty library. `fallback`
 * is set only when the years hold the fallback photos instead of memories.
 */
export type TodayPayload = { total: number; years: StoredYear[]; library?: LibraryYear[]; fallback?: FallbackKind };

/** Which fallback the house chose, and the album when it chose one. */
export type FallbackChoice = { kind: 'recent' } | { kind: 'album'; albumId: string };

/** Most assets asked for the fallback: enough for several years of slides without pulling the library. */
export const FALLBACK_SIZE = 100;

const FALLBACK_ALBUM_UUID = /\/albums\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i;

/** An Immich album id, from the id itself or an album link (`.../albums/<id>`); null for anything else. */
export function albumIdFrom(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const exact = uuid(text);
  if (exact) return exact;
  const match = FALLBACK_ALBUM_UUID.exec(text);
  return match ? match[1]!.toLowerCase() : null;
}

/**
 * The opt-in fallback from the environment, or null when it is off (the
 * default). Read on each sync, so a value saved on the settings page reaches
 * the next poll without a restart.
 */
export function fallbackChoice(env: Readonly<Record<string, string | undefined>> = process.env): FallbackChoice | null {
  const mode = (env.BURROW_PENSIEVE_FALLBACK ?? '').trim().toLowerCase();
  if (mode === 'recent') return { kind: 'recent' };
  if (mode === 'album') {
    const albumId = albumIdFrom(env.BURROW_PENSIEVE_FALLBACK_ALBUM);
    return albumId ? { kind: 'album', albumId } : null;
  }
  return null;
}

/** A failed sync, in the short codes the Memories surfaces turn into words. */
export type SyncProblem = 'unreachable' | 'timeout' | 'key' | 'album' | 'url' | 'server' | 'bad_reply';

const SYNC_PROBLEMS: readonly string[] = ['unreachable', 'timeout', 'key', 'album', 'url', 'server', 'bad_reply'];

function isSyncProblem(value: unknown): value is SyncProblem {
  return typeof value === 'string' && SYNC_PROBLEMS.includes(value);
}

type SyncRow = {
  kind: 'today' | 'people';
  day: string | null;
  as_of: string | null;
  attempted_at: string | null;
  error: string | null;
  problem: string | null;
  payload: string | null;
};

function syncRow(db: DB, kind: SyncRow['kind']): SyncRow | null {
  return db.query<SyncRow, [string]>('SELECT * FROM pensieve_sync WHERE kind = ?').get(kind) ?? null;
}

/** The last good on-this-day set, or null when there has never been one. */
export function storedToday(db: DB): { day: string; asOf: string; payload: TodayPayload } | null {
  const row = syncRow(db, 'today');
  if (!row?.payload || !row.as_of || !row.day) return null;
  try {
    return { day: row.day, asOf: row.as_of, payload: JSON.parse(row.payload) as TodayPayload };
  } catch {
    return null;
  }
}

/** The last good list of named, unhidden people, or null. */
export function storedPeople(db: DB): { asOf: string; people: StoredPerson[] } | null {
  const row = syncRow(db, 'people');
  if (!row?.payload || !row.as_of) return null;
  try {
    return { asOf: row.as_of, people: JSON.parse(row.payload) as StoredPerson[] };
  } catch {
    return null;
  }
}

/** Why the last photo sync failed, if it did. Null after a good sync, or with no Immich configured. */
export function storedTodayProblem(db: DB): SyncProblem | null {
  if (!immichConfig()) return null;
  const row = syncRow(db, 'today');
  if (!row?.error) return null;
  return isSyncProblem(row.problem) ? row.problem : null;
}

/** The contract's status in one place, so every surface answers the same. */
export function statusOf(asOf: string | null, at: number): PensieveStatus {
  if (!immichConfig() && !isPensieveDemo()) return 'not_connected';
  if (!asOf) return 'offline';
  const stamp = Date.parse(asOf);
  return Number.isNaN(stamp) || at - stamp > STALE_AFTER_MS ? 'stale' : 'ok';
}

function recordGood(db: DB, kind: SyncRow['kind'], day: string | null, payload: unknown, at: number): void {
  const stamp = new Date(at).toISOString();
  db.query(
    `INSERT INTO pensieve_sync (kind, day, as_of, attempted_at, error, problem, payload) VALUES (?, ?, ?, ?, NULL, NULL, ?)
     ON CONFLICT(kind) DO UPDATE SET day = excluded.day, as_of = excluded.as_of,
       attempted_at = excluded.attempted_at, error = NULL, problem = NULL, payload = excluded.payload`,
  ).run(kind, day, stamp, stamp, JSON.stringify(payload));
}

/** A failure keeps the last good payload and its asOf; it records only when and why. */
function recordFailure(db: DB, kind: SyncRow['kind'], message: string, at: number, problem: SyncProblem | null = null): void {
  const stamp = new Date(at).toISOString();
  db.query(
    `INSERT INTO pensieve_sync (kind, attempted_at, error, problem) VALUES (?, ?, ?, ?)
     ON CONFLICT(kind) DO UPDATE SET attempted_at = excluded.attempted_at, error = excluded.error, problem = excluded.problem`,
  ).run(kind, stamp, message, problem);
}

/** The album search asked Immich for a shared album and Immich said no. */
class AlbumRejected extends Error {
  constructor(readonly original: ImmichError) {
    super(original.message);
  }
}

function failureText(error: unknown): string {
  if (error instanceof AlbumRejected) return error.original.message;
  return error instanceof ImmichError ? error.message : 'Pensieve could not read Immich';
}

/** The plain reason behind a failed sync, or null when it is not one of the known kinds. */
export function failureProblem(error: unknown): SyncProblem | null {
  if (error instanceof AlbumRejected) return 'album';
  if (!(error instanceof ImmichError)) return null;
  const { status, message } = error;
  if (status === null) return error.timedOut ? 'timeout' : 'unreachable';
  if (status === 401 || status === 403) return 'key';
  if (status === 404) return 'url';
  if (status >= 500 || status === 429) return 'server';
  if (status >= 400) return null;
  return message.startsWith('Immich sent ') ? 'bad_reply' : null;
}

/** `2016-02-29` exists; `2017-02-29` does not, and that year simply has no such day. */
export function realDay(key: string): boolean {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Run `work` over `items`, `width` at a time. */
async function pooled<T, R>(items: readonly T[], width: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]!);
    }
  }));
  return out;
}

/** A local calendar day as the UTC window Immich searches: its first instant to the last before the next day. */
export function dayWindow(key: string, zone = tz()): { takenAfter: string; takenBefore: string } {
  return {
    takenAfter: new Date(startOfDay(key, zone)).toISOString(),
    takenBefore: new Date(startOfDay(shiftDay(key, 1), zone) - 1).toISOString(),
  };
}

/** A local calendar year as the same kind of window: 1 January to the last instant of 31 December. */
export function yearWindow(year: number, zone = tz()): { takenAfter: string; takenBefore: string } {
  return {
    takenAfter: new Date(startOfDay(`${year}-01-01`, zone)).toISOString(),
    takenBefore: new Date(startOfDay(`${year + 1}-01-01`, zone) - 1).toISOString(),
  };
}

/** The most one day of one year can hold in a single ask; the sync and "+N more" share it. */
export const DAY_SIZE = 1000;

/**
 * Every asset of one year on `day`'s date, visible ones only, in the order
 * Immich keeps them: every page Immich has, so a day of more than one page
 * is counted and ranked whole (review fix: pagination).
 */
export async function pullDay(cfg: ImmichConfig, year: number, day: string, zone = tz(), signal?: AbortSignal): Promise<StoredItem[]> {
  const key = `${year}${day.slice(4)}`;
  if (!realDay(key)) return [];
  return storedItems(await searchMetadataAll(cfg, {
    ...dayWindow(key, zone), size: DAY_SIZE, withExif: true, withPeople: true, order: 'asc',
  }, signal));
}

/** The year a bucket is in, when it is a believable one: after 1900 and not after `thisYear`. */
function bucketYear(bucket: TimelineBucket, thisYear: number): number | null {
  const year = Number(bucket.timeBucket.slice(0, 4));
  return bucket.count > 0 && Number.isInteger(year) && year > 1900 && year <= thisYear ? year : null;
}

/** Every year the library holds, newest first, with how many assets Immich counts in it. */
export function libraryYears(buckets: readonly TimelineBucket[], thisYear: number): LibraryYear[] {
  const counts = new Map<number, number>();
  for (const bucket of buckets) {
    const year = bucketYear(bucket, thisYear);
    if (year !== null) counts.set(year, (counts.get(year) ?? 0) + bucket.count);
  }
  return [...counts].map(([year, count]) => ({ year, count })).sort((a, b) => b.year - a.year);
}

/**
 * Fallback assets as years, newest year first. Each year keeps only what it
 * shows, so the count is the kept count and no "+N more" asks for another day.
 */
function fallbackYears(items: readonly StoredItem[]): StoredYear[] {
  const byYear = new Map<number, StoredItem[]>();
  for (const item of items) {
    const list = byYear.get(item.year);
    if (list) list.push(item);
    else byYear.set(item.year, [item]);
  }
  return [...byYear]
    .sort(([a], [b]) => b - a)
    .map(([year, all]) => {
      const kept = rankYear(all);
      const live = rankImages(all.filter((item) => item.kind === 'image' && Boolean(item.livePhotoVideoId))).slice(0, 24);
      return {
        year,
        count: kept.length,
        videos: kept.filter((item) => item.kind === 'video').length,
        items: kept,
        ...(live.length ? { live } : {}),
      };
    });
}

/** Most month buckets read for one album fallback: enough for variety without walking a huge album. */
export const ALBUM_BUCKET_READS = 24;

/** Fisher-Yates: the same items in a fresh random order. */
function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Random photos from one album, up to FALLBACK_SIZE. Reads the album's own
 * timeline: it returns every contributor's photos to an album member, while
 * Immich's searches leave out photos owned by other accounts.
 */
async function pullAlbum(cfg: ImmichConfig, albumId: string, signal?: AbortSignal): Promise<StoredItem[]> {
  const buckets = await albumTimelineBuckets(cfg, albumId, signal);
  const pool: StoredItem[] = [];
  const seen = new Set<string>();
  for (const bucket of shuffled(buckets).slice(0, ALBUM_BUCKET_READS)) {
    const items = timelineStoredItems(await albumTimelineBucket(cfg, albumId, bucket.timeBucket, signal));
    for (const item of items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        pool.push(item);
      }
    }
    if (pool.length >= FALLBACK_SIZE * 3) break;
  }
  return shuffled(pool).slice(0, FALLBACK_SIZE);
}

/** The fallback photos: the newest uploads in the library, or random photos from the chosen album. */
async function pullFallback(cfg: ImmichConfig, choice: FallbackChoice, signal?: AbortSignal): Promise<StoredYear[]> {
  try {
    const items = choice.kind === 'album'
      ? await pullAlbum(cfg, choice.albumId, signal)
      : storedItems(await searchMetadata(cfg, { size: FALLBACK_SIZE, withExif: true, withPeople: true, order: 'desc' }, signal));
    return fallbackYears(items);
  } catch (error) {
    // Immich answers 400 when the album is missing or not shared with the key's user.
    if (choice.kind === 'album' && error instanceof ImmichError && error.status === 400) throw new AlbumRejected(error);
    throw error;
  }
}

/**
 * Every earlier year's assets on `day` (a local date), as D1 decided, and the
 * library's whole year list from the same bucket read (C42).
 *
 * The current year is not a memory, so it is left out of the day. A month
 * bucket in Immich is keyed by the asset's local date, which is the date this
 * asks for. When a day has no such photos and the house opted in to a
 * fallback, the newest uploads or random photos from the chosen album stand in instead.
 */
export async function pullToday(cfg: ImmichConfig, day: string, zone = tz(), signal?: AbortSignal): Promise<TodayPayload> {
  const thisYear = Number(day.slice(0, 4));
  const month = day.slice(5, 7);
  const buckets = await timelineBuckets(cfg, signal);
  const years = [...new Set(buckets
    .filter((bucket) => bucket.timeBucket.slice(5, 7) === month)
    .map((bucket) => bucketYear(bucket, thisYear))
    .filter((year): year is number => year !== null && year < thisYear))]
    .sort((a, b) => b - a);
  const found = await pooled(years, 4, async (year): Promise<StoredYear | null> => {
    const items = await pullDay(cfg, year, day, zone, signal);
    if (!items.length) return null;
    const videos = items.filter((item) => item.kind === 'video').length;
    const live = rankImages(items.filter((item) => item.kind === 'image' && Boolean(item.livePhotoVideoId))).slice(0, 24);
    return { year, count: items.length, videos, items: rankYear(items), ...(live.length ? { live } : {}) };
  });
  const kept = found.filter((year): year is StoredYear => year !== null);
  const library = libraryYears(buckets, thisYear);
  if (kept.length > 0) return { total: kept.reduce((sum, year) => sum + year.count, 0), years: kept, library };
  const choice = fallbackChoice();
  if (!choice) return { total: 0, years: [], library };
  const fallback = await pullFallback(cfg, choice, signal);
  const total = fallback.reduce((sum, year) => sum + year.count, 0);
  return { total, years: fallback, library, ...(fallback.length ? { fallback: choice.kind } : {}) };
}

/** Named, unhidden people, in Immich's own order. */
export async function pullPeople(cfg: ImmichConfig, signal?: AbortSignal): Promise<StoredPerson[]> {
  return assetPeople(await listPeople(cfg, signal));
}

export type SyncOutcome = { result: 'dormant' | 'synced' | 'failed'; day?: string; years?: number; total?: number; people?: number; error?: string };

type Runtime = { timer?: ReturnType<typeof setInterval>; flight?: Promise<SyncOutcome> };
const runtimes = new WeakMap<DB, Runtime>();
function runtime(db: DB): Runtime {
  let rt = runtimes.get(db);
  if (!rt) { rt = {}; runtimes.set(db, rt); }
  return rt;
}

/**
 * One poll: the people, then today's set. Each half keeps its own last good
 * copy, so a failed people read never throws away a good on-this-day set.
 * Concurrent calls share one flight.
 */
export function syncPensieve(db: DB, at = Date.now()): Promise<SyncOutcome> {
  const rt = runtime(db);
  if (rt.flight) return rt.flight;
  const flight = (async (): Promise<SyncOutcome> => {
    const cfg = immichConfig();
    if (!cfg) return { result: 'dormant' };
    const day = dayOf(at, tz());
    let people: StoredPerson[] | null = null;
    let error: string | undefined;
    try {
      people = await pullPeople(cfg);
      recordGood(db, 'people', null, people, at);
    } catch (e) {
      error = failureText(e);
      recordFailure(db, 'people', error, at, failureProblem(e));
    }
    try {
      const payload = await pullToday(cfg, day);
      recordGood(db, 'today', day, payload, at);
      return error
        ? { result: 'failed', day, years: payload.years.length, total: payload.total, error }
        : { result: 'synced', day, years: payload.years.length, total: payload.total, people: people?.length ?? 0 };
    } catch (e) {
      const message = failureText(e);
      recordFailure(db, 'today', message, at, failureProblem(e));
      return { result: 'failed', day, error: message };
    }
  })();
  rt.flight = flight;
  void flight.finally(() => { if (rt.flight === flight) rt.flight = undefined; });
  return flight;
}

function logOutcome(outcome: SyncOutcome): void {
  if (outcome.result === 'synced') {
    console.log(`Pensieve · ${outcome.day}: ${outcome.total} memories across ${outcome.years} years, ${outcome.people} named people`);
  } else if (outcome.result === 'failed' && outcome.years !== undefined) {
    console.log(`Pensieve · ${outcome.day}: ${outcome.total} memories across ${outcome.years} years; people sync failed, keeping the last good list: ${outcome.error}`);
  } else if (outcome.result === 'failed') {
    console.log(`Pensieve · sync failed, keeping the last good set: ${outcome.error}`);
  }
}

/**
 * The background lane, started by the SERVER ENTRY POINT alone.
 *
 * Unconfigured is a normal, supported state (C11): one line, no timer, no
 * request, and every surface answers `not_connected`. Configured, the first
 * poll runs at once and then every pollMs(); a poll after local midnight
 * finds the new date, so the set rolls within one poll (C13).
 */
export function startPensieve(db: DB): void {
  if (!immichConfig()) {
    console.log('Pensieve is dormant: BURROW_IMMICH_URL and BURROW_IMMICH_KEY are not both set');
    return;
  }
  const rt = runtime(db);
  if (rt.timer) return;
  sweepOrphans(db);
  const run = () => {
    void syncPensieve(db, Date.now())
      .then((outcome) => {
        logOutcome(outcome);
        if (outcome.result === 'synced' || outcome.years !== undefined) {
          for (const fn of syncListeners) {
            try {
              fn(db);
            } catch {
              console.warn('Pensieve sync listener failed');
            }
          }
        }
      })
      .catch(() => console.error('Pensieve poll failed'));
  };
  run();
  rt.timer = setInterval(run, pollMs());
  (rt.timer as unknown as { unref?: () => void }).unref?.();
  console.log(`Pensieve is reading the house Immich every ${Math.round(pollMs() / 1000)}s`);
}

/** Tests only: stop the lane a test started. */
export function stopPensieve(db: DB): void {
  const rt = runtime(db);
  if (rt.timer) clearInterval(rt.timer);
  rt.timer = undefined;
}

/** Whether the photo lane has a timer running right now. */
export function pensieveLaneRunning(db: DB): boolean {
  return Boolean(runtime(db).timer);
}

/**
 * Re-decide the photo lane after the keeper saves integration settings.
 *
 * Immich credentials can arrive after boot, when the lane is dormant and no
 * timer exists to notice them. A settings change while it runs starts a fresh
 * poll at once, so a new URL, key or fallback applies without waiting for the
 * next tick. A change that leaves Immich unconfigured stops the lane.
 */
export function restartPensieve(db: DB): boolean {
  const rt = runtime(db);
  if (rt.timer) clearInterval(rt.timer);
  rt.timer = undefined;
  if (!immichConfig()) return false;
  startPensieve(db);
  return true;
}
