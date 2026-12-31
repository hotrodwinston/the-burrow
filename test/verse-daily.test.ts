import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openDb, type DB } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  cachedVerse,
  fetchVerseOfTheDay,
  getTodayVerse,
  parseVotdHtml,
  parseVotdPayload,
  setVerseFetch,
  startTodayVerse,
  verse,
  verseDay,
  verseUrl,
} from '../server/modules/verse/index.ts';
import { VerseCard } from '../client/src/wall/home/VerseCard.tsx';

const savedTz = process.env.BURROW_TZ;
const savedVerseUrl = process.env.BURROW_VERSE_URL;
const dbs: DB[] = [];

afterEach(() => {
  setVerseFetch();
  if (savedTz === undefined) delete process.env.BURROW_TZ;
  else process.env.BURROW_TZ = savedTz;
  if (savedVerseUrl === undefined) delete process.env.BURROW_VERSE_URL;
  else process.env.BURROW_VERSE_URL = savedVerseUrl;
});

afterAll(() => {
  for (const db of dbs.splice(0)) db.close();
});

function freshDb(): DB {
  const db = openDb(':memory:', allMigrations());
  dbs.push(db);
  return db;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe("Today's Verse day follows 5am local time", () => {
  test('4:59 local is still the old verse day; 5:00 local turns to the new day', () => {
    // America/Chicago is UTC-6 in December.
    expect(verseDay('2026-12-30T10:59:00Z', 'America/Chicago')).toBe('2026-12-29');
    expect(verseDay('2026-12-30T11:00:00Z', 'America/Chicago')).toBe('2026-12-30');
    expect(verseDay('2026-12-31T04:59:00Z', 'America/Chicago')).toBe('2026-12-30');
    expect(verseDay('2026-12-31T05:00:00Z', 'America/Chicago')).toBe('2026-12-30');
  });

  test('the verse day uses the house time zone', () => {
    process.env.BURROW_TZ = 'America/Chicago';
    expect(verseDay('2026-12-30T10:59:00Z')).toBe('2026-12-29');
    expect(verseDay('2026-12-30T11:00:00Z')).toBe('2026-12-30');
  });
});

describe("Today's Verse reads bible.com", () => {
  test('the day address can be pointed at another JSON source', () => {
    process.env.BURROW_VERSE_URL = 'https://example.test/votd/{day}';
    expect(verseUrl('2026-12-30')).toBe('https://example.test/votd/2026-12-30');
  });

  test('reads a JSON payload, including HTML entities', () => {
    const found = parseVotdPayload({
      data: {
        verse: {
          human_reference: 'John 3:16',
          text: 'For God so loved the world &mdash; <b>and</b> gave his only Son.',
          version: { local_abbreviation: 'WEB' },
        },
      },
    });
    expect(found).toEqual({
      reference: 'John 3:16',
      text: 'For God so loved the world — and gave his only Son.',
      version: 'WEB',
    });
  });

  test('falls back to a USFM passage id for the reference', () => {
    const found = parseVotdPayload({ usfm: 'JHN.3.16', text: 'For God so loved the world.' });
    expect(found).toEqual({ reference: '3:16', text: 'For God so loved the world.', version: null });
  });

  test('reads a reference object and version data', () => {
    const found = parseVotdPayload({
      reference: { human: '2 Corinthians 5:17', usfm: ['2CO.5.17'] },
      content: 'Therefore, if anyone is in Christ, the new creation has come.',
      versionData: { abbreviation: 'NIV11', local_abbreviation: 'NIV' },
    });
    expect(found).toEqual({
      reference: '2 Corinthians 5:17',
      text: 'Therefore, if anyone is in Christ, the new creation has come.',
      version: 'NIV',
    });
  });

  test('reads Next.js page data pushed as escaped JSON', () => {
    const flight = `4:["$","$L1",null,{"verses":[{"reference":{"human":"2 Corinthians 5:17","usfm":["2CO.5.17"]},"content":"Therefore, if anyone is in Christ, the new creation has come."}],"versionData":{"id":111,"local_abbreviation":"NIV"}}]`;
    const html = `<script>self.__next_f.push(${JSON.stringify([1, flight])})</script>`;
    expect(parseVotdHtml(html)).toEqual({
      reference: '2 Corinthians 5:17',
      text: 'Therefore, if anyone is in Christ, the new creation has come.',
      version: 'NIV',
    });
  });

  test('falls back to the page title and share description', () => {
    const html = '<html><head><title>Bible Verse of the Day - John 3:16 - Bible App</title>'
      + '<meta property="og:description" content="John 3:16 For God so loved the world &amp; gave his only Son."></head></html>';
    expect(parseVotdHtml(html)).toEqual({
      reference: 'John 3:16',
      text: 'For God so loved the world & gave his only Son.',
      version: null,
    });
  });

  test('reads verse data embedded in the page', () => {
    const html = `<!doctype html><html><head><script type="application/json" id="__NEXT_DATA__">${JSON.stringify({
      props: { pageProps: { passage: { reference: 'Psalm 23:1', text: 'The Lord is my shepherd; I shall not want.', version: 'KJV' } } },
    })}</script></head><body></body></html>`;
    expect(parseVotdHtml(html)).toEqual({
      reference: 'Psalm 23:1',
      text: 'The Lord is my shepherd; I shall not want.',
      version: 'KJV',
    });
  });

  test('reads a reference and text written inline in the page as a second fallback', () => {
    const html = '<script>var x = {"human_reference":"John 3:16","text":"For God so loved the world"}</script>';
    expect(parseVotdHtml(html)).toEqual({
      reference: 'John 3:16',
      text: 'For God so loved the world',
      version: null,
    });
  });

  test('fetch tries the JSON endpoint first, then the HTML page', async () => {
    const urls: string[] = [];
    const fetcher = async (url: string) => {
      urls.push(url);
      if (url.includes('verse_of_the_day')) {
        return jsonResponse({ human_reference: 'John 3:16', text: 'For God so loved the world.', version: 'WEB' });
      }
      return new Response('<html></html>', { status: 500 });
    };
    const found = await fetchVerseOfTheDay('2026-12-30', fetcher);
    expect(found.reference).toBe('John 3:16');
    expect(urls[0]).toContain('verse_of_the_day');

    const htmlUrls: string[] = [];
    const htmlFetcher = async (url: string) => {
      htmlUrls.push(url);
      if (url.includes('verse_of_the_day')) return new Response('blocked', { status: 403 });
      return new Response(
        '<script>{"human_reference":"Psalm 23:1","text":"The Lord is my shepherd; I shall not want."}</script>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    };
    const fromPage = await fetchVerseOfTheDay('2026-12-30', htmlFetcher);
    expect(fromPage.reference).toBe('Psalm 23:1');
    expect(htmlUrls[0]).toContain('verse_of_the_day');
    expect(htmlUrls[1]).toBe('https://www.bible.com/verse-of-the-day');
  });

  test('reads the current bible.com page when its JSON endpoint is gone', async () => {
    const flight = `1a:{"verses":[{"reference":{"human":"2 Corinthians 5:17","usfm":["2CO.5.17"]},"content":"Therefore, if anyone is in Christ, the new creation has come."}],"versionData":{"local_abbreviation":"NIV"}}`;
    const page = `<html><script>self.__next_f.push(${JSON.stringify([1, flight])})</script></html>`;
    const fetcher = async (url: string) => {
      if (url.includes('verse_of_the_day')) return new Response('not found', { status: 404 });
      return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
    };
    expect(await fetchVerseOfTheDay('2026-12-30', fetcher)).toEqual({
      reference: '2 Corinthians 5:17',
      text: 'Therefore, if anyone is in Christ, the new creation has come.',
      version: 'NIV',
    });
  });

  test('a failed read rejects so the caller can keep the old verse', async () => {
    const fetcher = async () => new Response('blocked', { status: 403 });
    await expect(fetchVerseOfTheDay('2026-12-30', fetcher)).rejects.toThrow('403');
  });
});

describe("Today's Verse cache", () => {
  test('reads once per verse day and caches the answer', async () => {
    process.env.BURROW_TZ = 'America/Chicago';
    let calls = 0;
    setVerseFetch(async () => {
      calls += 1;
      return jsonResponse({ human_reference: 'John 3:16', text: 'For God so loved the world.', version: 'WEB' });
    });
    const db = freshDb();
    const morning = new Date('2026-12-30T12:00:00Z');
    const first = await getTodayVerse(db, morning);
    expect(first).toEqual({ day: '2026-12-30', reference: 'John 3:16', text: 'For God so loved the world.', version: 'WEB' });
    const second = await getTodayVerse(db, new Date('2026-12-30T23:00:00Z'));
    expect(second).toEqual(first);
    expect(calls).toBe(1);
    expect(cachedVerse(db, '2026-12-30')).toEqual(first);
  });

  test('a new verse day reads again', async () => {
    process.env.BURROW_TZ = 'America/Chicago';
    let calls = 0;
    setVerseFetch(async () => {
      calls += 1;
      return jsonResponse({
        human_reference: calls === 1 ? 'John 3:16' : 'Psalm 23:1',
        text: calls === 1 ? 'For God so loved the world.' : 'The Lord is my shepherd; I shall not want.',
        version: 'WEB',
      });
    });
    const db = freshDb();
    await getTodayVerse(db, new Date('2026-12-30T12:00:00Z'));
    // 4:59am local on Thursday is still Wednesday's verse.
    const beforeDawn = await getTodayVerse(db, new Date('2026-12-31T10:59:00Z'));
    expect(beforeDawn?.reference).toBe('John 3:16');
    expect(calls).toBe(1);
    // 5:00am local turns to Thursday's verse.
    const afterDawn = await getTodayVerse(db, new Date('2026-12-31T11:00:00Z'));
    expect(afterDawn).toMatchObject({ day: '2026-12-31', reference: 'Psalm 23:1' });
    expect(calls).toBe(2);
  });

  test('a failed read keeps the latest cached verse and tries again next time', async () => {
    process.env.BURROW_TZ = 'America/Chicago';
    let calls = 0;
    setVerseFetch(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ human_reference: 'John 3:16', text: 'For God so loved the world.', version: 'WEB' });
      }
      return new Response('blocked', { status: 403 });
    });
    const db = freshDb();
    const dayOne = await getTodayVerse(db, new Date('2026-12-30T12:00:00Z'));
    expect(dayOne?.reference).toBe('John 3:16');
    const dayTwo = await getTodayVerse(db, new Date('2026-12-31T12:00:00Z'));
    expect(dayTwo).toEqual(dayOne);
    expect(cachedVerse(db, '2026-12-31')).toBeNull();
    // The next call tries the new day again.
    const dayTwoAgain = await getTodayVerse(db, new Date('2026-12-31T12:01:00Z'));
    expect(dayTwoAgain).toEqual(dayOne);
    // One fetch for day one, then two tries of (JSON endpoint, HTML page) for the failed day two.
    expect(calls).toBe(5);
  });

  test('no cached verse and no answer gives null', async () => {
    process.env.BURROW_TZ = 'America/Chicago';
    setVerseFetch(async () => new Response('blocked', { status: 403 }));
    const db = freshDb();
    expect(await getTodayVerse(db, new Date('2026-12-30T12:00:00Z'))).toBeNull();
  });

  test('concurrent reads for one day make one request', async () => {
    process.env.BURROW_TZ = 'America/Chicago';
    let calls = 0;
    setVerseFetch(async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return jsonResponse({ human_reference: 'John 3:16', text: 'For God so loved the world.', version: 'WEB' });
    });
    const db = freshDb();
    const at = new Date('2026-12-30T12:00:00Z');
    const [a, b] = await Promise.all([getTodayVerse(db, at), getTodayVerse(db, at)]);
    expect(a).toEqual(b);
    expect(calls).toBe(1);
  });

  test("the verse module's panel returns the day's cached verse", async () => {
    process.env.BURROW_TZ = 'America/Chicago';
    const db = freshDb();
    db.query('INSERT INTO daily_verses (day, reference, text, version, fetched_at) VALUES (?,?,?,?,?)')
      .run('2026-12-30', 'John 3:16', 'For God so loved the world.', 'WEB', new Date().toISOString());
    const block = await verse.panel!({
      db,
      today: new Date('2026-12-30T12:00:00Z'),
    } as unknown as Parameters<NonNullable<typeof verse.panel>>[0]);
    expect(block).toMatchObject({ day: '2026-12-30', reference: 'John 3:16' });
    expect(verse.routes).toBeUndefined();
    expect(verse.nav).toBeUndefined();
    expect(verse.widget).toBeUndefined();
    expect(verse.exportContent!(db)).toEqual([]);
  });

  test("the verse module's panel does not wait for an uncached network read", async () => {
    process.env.BURROW_TZ = 'America/Chicago';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setVerseFetch(async () => { await gate; return new Response('blocked', { status: 403 }); });
    const db = freshDb();
    const block = await verse.panel!({
      db,
      today: new Date('2026-12-30T12:00:00Z'),
    } as unknown as Parameters<NonNullable<typeof verse.panel>>[0]);
    expect(block).toBeNull();
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  test('the background lane reads on start and stops cleanly', () => {
    process.env.BURROW_TZ = 'America/Chicago';
    let calls = 0;
    setVerseFetch(async () => {
      calls += 1;
      return jsonResponse({ human_reference: 'John 3:16', text: 'For God so loved the world.', version: 'WEB' });
    });
    const db = freshDb();
    const stop = startTodayVerse(db);
    stop();
    return new Promise<void>((resolve) => setTimeout(() => {
      expect(calls).toBe(1);
      resolve();
    }, 10));
  });
});

describe("Today's verse wall card", () => {
  test('shows Today\'s verse with the reference and text', () => {
    const html = renderToStaticMarkup(createElement(VerseCard, {
      verse: { reference: 'John 3:16', text: 'For God so loved the world.', version: 'WEB' },
      bread: null,
    }));
    expect(html).toContain('Today&#x27;s verse');
    expect(html).toContain('John 3:16');
    expect(html).toContain('For God so loved the world.');
  });

  test('shows the waiting text when no verse is cached yet', () => {
    const empty = renderToStaticMarkup(createElement(VerseCard, { verse: null, bread: null }));
    expect(empty).toContain('Today&#x27;s verse is not on the wall yet');
    const missing = renderToStaticMarkup(createElement(VerseCard, { verse: undefined, bread: null }));
    expect(missing).toContain('Today&#x27;s verse is not on the wall');
  });
});
