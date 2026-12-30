/**
 * Today's Verse: the kitchen wall's verse card, read from bible.com's Verse of
 * the Day (`https://www.bible.com/verse-of-the-day`).
 *
 * One verse per "verse day": the house's local date counted from 5:00 AM, so
 * the card changes each morning at 5am local time (`BURROW_TZ`). The day's
 * verse is cached in `daily_verses`, so every panel read and every wall gets it
 * without another request. A timer checks every minute; when the verse day has
 * turned (at 5am, or after a restart later in the day) it reads once for the
 * new day. If bible.com does not answer, the last cached verse stays on the
 * card and the next check tries again.
 *
 * bible.com has no documented public contract for this address, so the reader
 * is forgiving: it reads the JSON endpoint first and the page's embedded data
 * second, and looks for the reference and the text in either shape. Set
 * `BURROW_VERSE_URL` (with `{day}` where the date goes) to point at another
 * source with the same kind of JSON.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from '../../db.ts';
import type { BurrowModule } from '../../module.ts';
import { dayOf, houseTimeZone } from '../calendar/time.ts';
import { now as nowIso } from '../../lib/ids.ts';

export type TodayVerse = { day: string; reference: string; text: string; version: string | null };
export type VerseReading = { reference: string; text: string; version: string | null };
export type VerseFetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** The hour, in the house's own time, when the card turns to the new day's verse. */
export const VERSE_CHANGE_HOUR = 5;
/** How often the background lane checks whether the verse day has turned. */
export const VERSE_REFRESH_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_BODY_CHARS = 1_500_000;

const DEFAULT_URL = 'https://www.bible.com/verse_of_the_day.json?date={day}';
const VOTD_PAGE = 'https://www.bible.com/verse-of-the-day';
const HEADERS: Record<string, string> = {
  'accept-language': 'en-US,en;q=0.9',
  'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
};

let votdFetch: VerseFetcher = (input, init) => globalThis.fetch(input, init);
/** Tests only: stand in for the network. Call with nothing to put the real fetch back. */
export function setVerseFetch(next?: VerseFetcher): void {
  votdFetch = next ?? ((input, init) => globalThis.fetch(input, init));
}

/** The address the day's verse is read from. `BURROW_VERSE_URL` may name another source. */
export function verseUrl(day: string): string {
  const template = process.env.BURROW_VERSE_URL?.trim() || DEFAULT_URL;
  return template.replaceAll('{day}', encodeURIComponent(day)).replaceAll('{date}', encodeURIComponent(day));
}

/** The verse day an instant belongs to: the house's local date, turned at 5am local. */
export function verseDay(at: Date | number | string = new Date(), zone = houseTimeZone()): string {
  const ms = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Date.parse(at);
  return dayOf(ms - VERSE_CHANGE_HOUR * 3_600_000, zone);
}

// ── reading bible.com's answer ───────────────────────────────────────────────

const REF_KEYS = ['reference', 'human_reference', 'display_ref', 'citation', 'ref'] as const;
const TEXT_KEYS = ['text', 'passage_text', 'verse_text', 'content'] as const;

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘',
  ldquo: '“', rdquo: '”', mdash: '—', ndash: '–', hellip: '…',
};

/** Plain words from a snippet of HTML or JSON text. */
export function plainVerseText(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, name: string) => {
      if (name.startsWith('#x') || name.startsWith('#X')) {
        const code = Number.parseInt(name.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      if (name.startsWith('#')) {
        const code = Number.parseInt(name.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanReference(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = plainVerseText(value).replace(/\s+/g, ' ');
  if (text.length < 2 || text.length > 80) return null;
  // A citation names a book and a number (a chapter, and usually a verse).
  return /[A-Za-z]/.test(text) && /\d/.test(text) ? text : null;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = plainVerseText(value);
  return text.length >= 8 ? text : null;
}

function versionOf(source: Record<string, unknown>): string | null {
  const direct = source.version_name ?? source.translation_name ?? source.translation;
  if (typeof direct === 'string' && direct.trim() && direct.trim().length <= 24) return direct.trim();
  const version = source.version;
  if (typeof version === 'string' && version.trim() && version.trim().length <= 24) return version.trim();
  if (version && typeof version === 'object') {
    const v = version as Record<string, unknown>;
    const name = v.local_abbreviation ?? v.abbreviation ?? v.short_name ?? v.name ?? v.title;
    if (typeof name === 'string' && name.trim() && name.trim().length <= 24) return name.trim();
  }
  return null;
}

/** The first object in a bible.com payload that carries both a reference and verse text. */
export function parseVotdPayload(raw: unknown, depth = 0): VerseReading | null {
  if (!raw || typeof raw !== 'object' || depth > 8) return null;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const found = parseVotdPayload(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const object = raw as Record<string, unknown>;
  let reference: string | null = null;
  for (const key of REF_KEYS) {
    reference = cleanReference(object[key]);
    if (reference) break;
  }
  if (!reference) {
    // A USFM id such as `JHN.3.16` still names the verse when nothing friendlier is sent.
    const usfm = object.usfm ?? object.passage_id;
    if (typeof usfm === 'string' && /^[0-9A-Z]{3}\.\d+\.\d+$/.test(usfm)) reference = usfm.replace(/^[0-9A-Z]{3}\./, '').replace('.', ':');
  }
  if (reference) {
    for (const key of TEXT_KEYS) {
      const text = cleanText(object[key]);
      if (text && text !== reference) return { reference, text, version: versionOf(object) };
    }
  }
  for (const value of Object.values(object)) {
    const found = parseVotdPayload(value, depth + 1);
    if (found) return found;
  }
  return null;
}

/** JSON objects written into the page's script tags, or a `reference`/`text` pair written inline. */
export function parseVotdHtml(html: string): VerseReading | null {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = match[1]!.trim();
    if (!body.startsWith('{') && !body.startsWith('[')) continue;
    try {
      const found = parseVotdPayload(JSON.parse(body));
      if (found) return found;
    } catch { /* not JSON, or a script this reader cannot use */ }
  }
  const refs = [...html.matchAll(/"human_reference"\s*:\s*"((?:[^"\\]|\\.)*)"/g), ...html.matchAll(/"reference"\s*:\s*"((?:[^"\\]|\\.)*)"/g)];
  for (const refMatch of refs) {
    let reference: string;
    try { reference = JSON.parse(`"${refMatch[1]}"`) as string; } catch { continue; }
    const after = html.slice(refMatch.index ?? 0, (refMatch.index ?? 0) + 4000);
    const textMatch = /"(?:text|content)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(after);
    if (!textMatch) continue;
    let text: string;
    try { text = JSON.parse(`"${textMatch[1]}"`) as string; } catch { continue; }
    const parsed = cleanReference(reference);
    const words = cleanText(text);
    if (parsed && words) return { reference: parsed, text: words, version: null };
  }
  return null;
}

async function readCapped(response: Response): Promise<string> {
  const text = await response.text();
  return text.length > MAX_BODY_CHARS ? text.slice(0, MAX_BODY_CHARS) : text;
}

/** Read one day's verse from bible.com: its JSON answer first, its page second. */
export async function fetchVerseOfTheDay(day: string, fetcher: VerseFetcher = votdFetch): Promise<VerseReading> {
  const signal = () => AbortSignal.timeout(FETCH_TIMEOUT_MS);
  try {
    const response = await fetcher(verseUrl(day), { headers: { ...HEADERS, accept: 'application/json' }, signal: signal() });
    if (response.ok) {
      const body = await readCapped(response);
      try {
        const found = parseVotdPayload(JSON.parse(body));
        if (found) return found;
      } catch { /* not JSON: fall through to the page */ }
    }
  } catch { /* network or timeout: try the page */ }
  const response = await fetcher(VOTD_PAGE, { headers: { ...HEADERS, accept: 'text/html,application/xhtml+xml' }, signal: signal() });
  if (!response.ok) throw new Error(`bible.com answered ${response.status}`);
  const found = parseVotdHtml(await readCapped(response));
  if (!found) throw new Error('bible.com did not name the verse of the day');
  return found;
}

// ── the day's cache ──────────────────────────────────────────────────────────

export function cachedVerse(db: DB, day: string): TodayVerse | null {
  return db
    .query<TodayVerse, [string]>('SELECT day, reference, text, version FROM daily_verses WHERE day = ?')
    .get(day) ?? null;
}

/** The most recent day kept; the card keeps showing it when today's read fails. */
export function latestCachedVerse(db: DB): TodayVerse | null {
  return db
    .query<TodayVerse, []>('SELECT day, reference, text, version FROM daily_verses ORDER BY day DESC LIMIT 1')
    .get() ?? null;
}

function storeVerse(db: DB, verse: TodayVerse): void {
  db.query(
    `INSERT INTO daily_verses (day, reference, text, version, fetched_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET
       reference = excluded.reference, text = excluded.text,
       version = excluded.version, fetched_at = excluded.fetched_at`,
  ).run(verse.day, verse.reference, verse.text, verse.version, nowIso());
}

const inFlight = new WeakMap<DB, { day: string; promise: Promise<TodayVerse | null> }>();

/**
 * The verse for the current verse day (5am local to 4:59am next day). Reads the
 * cache first; on a new day reads bible.com once, stores it, and returns it. A
 * failed read leaves the day uncached (the next call tries again) and returns
 * the latest cached verse, or null when none has ever arrived.
 */
export async function getTodayVerse(
  db: DB,
  at: Date = new Date(),
  fetcher: VerseFetcher = votdFetch,
): Promise<TodayVerse | null> {
  const day = verseDay(at);
  const hit = cachedVerse(db, day);
  if (hit) return hit;
  let pending = inFlight.get(db);
  if (!pending || pending.day !== day) {
    const promise = (async (): Promise<TodayVerse | null> => {
      try {
        const reading = await fetchVerseOfTheDay(day, fetcher);
        const verse: TodayVerse = { day, ...reading };
        storeVerse(db, verse);
        return verse;
      } catch {
        return null;
      }
    })().finally(() => {
      if (inFlight.get(db)?.promise === promise) inFlight.delete(db);
    });
    pending = { day, promise };
    inFlight.set(db, pending);
  }
  const fresh = await pending.promise;
  return fresh ?? cachedVerse(db, day) ?? latestCachedVerse(db);
}

/** The background lane: read on start and check every minute for the 5am turn. Returns its stop. */
export function startTodayVerse(db: DB, fetcher: VerseFetcher = votdFetch): () => void {
  let stopped = false;
  const check = () => {
    if (stopped) return;
    void getTodayVerse(db, new Date(), fetcher);
  };
  check();
  const timer = setInterval(check, VERSE_REFRESH_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** The module: one panel block on the home board, no nav door, no routes, no export. */
export const verse: BurrowModule = {
  id: 'verse',
  title: "Today's Verse",
  migrations: [{ name: 'verse/001_daily.sql', sql: readFileSync(join(import.meta.dir, '001_daily.sql'), 'utf8') }],
  // The wall read never waits on the network: return today's cached verse or
  // the latest one, and start a refresh in the background when today's is missing.
  panel: ({ db, today }) => {
    const day = verseDay(today);
    const hit = cachedVerse(db, day);
    if (hit) return hit;
    void getTodayVerse(db, today).catch(() => undefined);
    return latestCachedVerse(db);
  },
  start: (db) => { startTodayVerse(db); },
  exportContent: () => [],
};
