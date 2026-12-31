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
  const version = source.version ?? source.versionData;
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
    const value = object[key];
    if (typeof value === 'string') reference = cleanReference(value);
    else if (value && typeof value === 'object') {
      const ref = value as Record<string, unknown>;
      reference = cleanReference(ref.human ?? ref.title ?? ref.label ?? ref.reference ?? ref.name);
    }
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

/** The JSON value that starts at or after `from` in a chunk of text, or null. */
function balancedJson(text: string, from: number): string | null {
  let start = from;
  while (start < text.length && /\s/.test(text[start]!)) start++;
  if (text[start] !== '{' && text[start] !== '[') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** The verse and version inside one Next.js flight chunk (bible.com's current page data). */
function parseVotdFlight(flight: string): VerseReading | null {
  let version: string | null = null;
  const versionAt = flight.indexOf('"versionData":');
  if (versionAt >= 0) {
    const raw = balancedJson(flight, versionAt + '"versionData":'.length);
    if (raw) {
      try {
        const data = JSON.parse(raw) as Record<string, unknown>;
        version = versionOf({ versionData: data });
      } catch { /* not the version this reader expected */ }
    }
  }
  for (let at = flight.indexOf('"verses":'); at >= 0; at = flight.indexOf('"verses":', at + 9)) {
    const raw = balancedJson(flight, at + '"verses":'.length);
    if (!raw) continue;
    try {
      const found = parseVotdPayload(JSON.parse(raw));
      if (found) return version && !found.version ? { ...found, version } : found;
    } catch { /* not a verse list this reader can use */ }
  }
  return null;
}

/** The verse from a script tag: a JSON block, a Next.js flight push, or a `reference`/`text` pair. */
function parseVotdScript(body: string): VerseReading | null {
  if (body.startsWith('{') || body.startsWith('[')) {
    try {
      const found = parseVotdPayload(JSON.parse(body));
      if (found) return found;
    } catch { /* not JSON, or a script this reader cannot use */ }
  }
  let at = body.indexOf('self.__next_f.push(');
  while (at >= 0) {
    const open = body.indexOf('(', at);
    const raw = open >= 0 ? balancedJson(body, open + 1) : null;
    if (raw) {
      try {
        const pushed = JSON.parse(raw);
        if (Array.isArray(pushed)) {
          for (const part of pushed) {
            if (typeof part !== 'string') continue;
            const found = parseVotdFlight(part);
            if (found) return found;
          }
        }
      } catch { /* a push this reader cannot use */ }
    }
    at = body.indexOf('self.__next_f.push(', at + 1);
  }
  return null;
}

function metaContent(html: string, key: string): string | null {
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const el = tag[0];
    if (!new RegExp(`(?:property|name)\\s*=\\s*["']${key}["']`, 'i').test(el)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(el);
    if (content) return content[1] ?? content[2] ?? null;
  }
  return null;
}

/** JSON objects written into the page's script tags, or a `reference`/`text` pair written inline. */
export function parseVotdHtml(html: string): VerseReading | null {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const found = parseVotdScript(match[1]!.trim());
    if (found) return found;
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
  // Last fallback: the share description carries the reference and the verse words.
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const titleRef = title
    ? cleanReference(/Verse of the Day\s*[-–—|]\s*(.+?)\s*[-–—|]\s*Bible App/i.exec(plainVerseText(title))?.[1])
    : null;
  const description = metaContent(html, 'og:description') ?? metaContent(html, 'twitter:description');
  const words = description ? plainVerseText(description) : '';
  if (titleRef && words.startsWith(titleRef)) {
    const text = cleanText(words.slice(titleRef.length).trim());
    if (text) return { reference: titleRef, text, version: null };
  }
  const pair = /^((?:[1-3]\s+)?[A-Za-z][A-Za-z. ]*\s\d+:\d+(?:[-–]\d+)?)\s+(.+)$/.exec(words);
  if (pair) {
    const reference = cleanReference(pair[1]);
    const text = cleanText(pair[2]);
    if (reference && text) return { reference, text, version: null };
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
