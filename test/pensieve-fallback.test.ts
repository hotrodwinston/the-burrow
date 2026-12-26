/**
 * The opt-in fallback for a day with no On-This-Day photos: recent uploads or
 * a chosen Immich album. Off by default, and On-This-Day photos always win
 * when they exist.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { albumIdFrom, failureProblem, fallbackChoice, FALLBACK_SIZE, syncPensieve } from '../server/modules/pensieve/sync.ts';
import { readIntegrationChange, saveIntegrationSettings } from '../server/integrations.ts';
import { ImmichError, searchMetadataAll } from '../server/modules/pensieve/immich.ts';
import { PensieveWallSection } from '../client/src/screens/PensieveWall.tsx';
import { PensieveChapters } from '../client/src/screens/Pensieve.tsx';
import { pensieveHomeRow } from '../client/src/pensieve.ts';
import { photoCard } from '../client/src/wall/home/photo.ts';
import { PhotoCard } from '../client/src/wall/home/PhotoCard.tsx';
import { WallMemoriesView } from '../client/src/wall/memories/Memories.tsx';
import { daySet, slidesSet } from '../client/src/wall/memories/model.ts';
import { leadCaption } from '../client/src/wall/front/front.ts';
import type { PensieveItem, PensievePanelBlock, PensieveSlide, PensieveToday, PensieveWidget, PensieveWallDay } from '../client/src/api.ts';
import { at as atLocal, fakeImmich, library, localToday, PEOPLE, uid, ZONE, type FakeAsset } from './fixtures/pensieve-immich.ts';

const KEY = 'FALLBACK-SENTINEL';
const P = '/api/m/pensieve';
const WALL = '/api/panel/m/pensieve';
const HOUSE = '192.0.2.150';
const NETS = '192.0.2.0/24';
const ALBUM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ALBUM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function isolateEnv(vars: Record<string, string>): void {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, { BURROW_TZ: ZONE, ...vars });
  cleanups.push(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  });
}

/**
 * A library with no photos on today's date: a current-year photo, a photo and
 * a video from earlier years, an album-B photo, and an archived album-A photo.
 * Every date is in a month five months from today's month, so never today.
 */
function fallbackLibrary(today: string) {
  const thisYear = Number(today.slice(0, 4));
  const month = String(((Number(today.slice(5, 7)) + 5) % 12) + 1).padStart(2, '0');
  const day = (year: number) => `${year}-${month}-15`;
  const asset = (year: number, hh: number, extra: Partial<FakeAsset> = {}): FakeAsset =>
    ({ id: uid(), type: 'IMAGE', ...atLocal(day(year), hh), ...extra });
  const newest = asset(thisYear, 12, {
    people: [PEOPLE.nora],
    exifInfo: { city: 'Oak Valley', exifImageWidth: 4000, exifImageHeight: 3000 },
    albumIds: [ALBUM_A],
  });
  const unnamed = asset(thisYear, 9, { albumIds: [ALBUM_A] });
  const older = asset(thisYear - 2, 10, { exifInfo: { exifImageWidth: 3000, exifImageHeight: 4000 }, albumIds: [ALBUM_A] });
  const video = asset(thisYear - 3, 11, { type: 'VIDEO', duration: '0:00:06.00000', people: [PEOPLE.maya], albumIds: [ALBUM_A] });
  const otherAlbum = asset(thisYear - 4, 10, { albumIds: [ALBUM_B] });
  const archived = asset(thisYear - 5, 10, { isArchived: true, albumIds: [ALBUM_A] });
  return {
    assets: [newest, unnamed, older, video, otherAlbum, archived],
    newest, unnamed, older, video, otherAlbum, archived, thisYear,
  };
}

function house(opts: { assets: FakeAsset[]; owned?: string[]; env?: Record<string, string>; fail?: (path: string, url: URL) => Response | null }) {
  const today = localToday();
  const fake = fakeImmich({ key: KEY, assets: opts.assets, owned: opts.owned, fail: opts.fail });
  cleanups.push(fake.stop);
  const cache = mkdtempSync(join(tmpdir(), 'pensieve-fallback-'));
  cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
  isolateEnv({
    BURROW_PENSIEVE_CACHE: cache,
    BURROW_IMMICH_URL: fake.url,
    BURROW_IMMICH_KEY: KEY,
    BURROW_WALL_NETS: NETS,
    ...opts.env,
  });
  const app = createApp(':memory:');
  cleanups.push(() => app.db.close());
  seedUsers(app.db);
  const raw = rid('session');
  app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at,acting_as) VALUES(?,?,?,?,?)')
    .run(sha256(raw), userId('Nora'), new Date().toISOString(), '2100-01-01T00:00:00Z', null);
  const cookie = `${COOKIE}=${raw}`;
  async function call(path: string, who: 'Nora' | null = 'Nora', init: { method?: string; body?: unknown } = {}) {
    return app.fetch(new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json', ...(who ? { cookie } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }));
  }
  async function json(path: string, who: 'Nora' | null = 'Nora', init: { method?: string; body?: unknown } = {}) {
    const response = await call(path, who, init);
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }
  function wall(path: string, ip = HOUSE) {
    return app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }), ip);
  }
  async function wallJson(path: string, ip = HOUSE) {
    const response = await wall(path, ip);
    const text = await response.text();
    return { status: response.status, body: response.status === 200 ? JSON.parse(text) : null };
  }
  return { today, fake, app, db: app.db, call, json, wall, wallJson };
}

const metadataAsks = (h: ReturnType<typeof house>) => h.fake.seen.filter((s) => s.path === '/api/search/metadata');
const albumBucketAsks = (h: ReturnType<typeof house>) => h.fake.seen.filter((s) => s.path === '/api/timeline/buckets' && s.search.includes('albumId='));
const albumMonthAsks = (h: ReturnType<typeof house>) => h.fake.seen.filter((s) => s.path === '/api/timeline/bucket');

describe('fallback choice', () => {
  test('off by default; recent and album are read from the settings; an album accepts an id or a link', () => {
    expect(fallbackChoice({})).toBeNull();
    expect(fallbackChoice({ BURROW_PENSIEVE_FALLBACK: 'off' })).toBeNull();
    expect(fallbackChoice({ BURROW_PENSIEVE_FALLBACK: 'nonsense' })).toBeNull();
    expect(fallbackChoice({ BURROW_PENSIEVE_FALLBACK: 'recent' })).toEqual({ kind: 'recent' });
    expect(fallbackChoice({ BURROW_PENSIEVE_FALLBACK: ' RECENT ' })).toEqual({ kind: 'recent' });
    expect(fallbackChoice({ BURROW_PENSIEVE_FALLBACK: 'album' })).toBeNull();
    expect(fallbackChoice({ BURROW_PENSIEVE_FALLBACK: 'album', BURROW_PENSIEVE_FALLBACK_ALBUM: 'not-an-album' })).toBeNull();
    expect(fallbackChoice({ BURROW_PENSIEVE_FALLBACK: 'album', BURROW_PENSIEVE_FALLBACK_ALBUM: ALBUM_A })).toEqual({ kind: 'album', albumId: ALBUM_A });
    expect(fallbackChoice({ BURROW_PENSIEVE_FALLBACK: 'album', BURROW_PENSIEVE_FALLBACK_ALBUM: `https://immich.local/albums/${ALBUM_A.toUpperCase()}?x=1` }))
      .toEqual({ kind: 'album', albumId: ALBUM_A });
    expect(albumIdFrom(`/albums/${ALBUM_A}`)).toBe(ALBUM_A);
    expect(albumIdFrom(`https://immich.local/people/${ALBUM_A}`)).toBeNull();
  });
});

describe('server: the reason a photo sync failed', () => {
  test('the status codes become plain problem codes', () => {
    expect(failureProblem(new ImmichError(null, 'Immich could not be reached for /timeline/buckets'))).toBe('unreachable');
    expect(failureProblem(new ImmichError(null, 'Immich stopped answering for /timeline/buckets'))).toBe('unreachable');
    expect(failureProblem(new ImmichError(null, 'Immich gave up waiting for /timeline/buckets', true))).toBe('timeout');
    expect(failureProblem(new ImmichError(401, 'Immich answered 401 for /timeline/buckets'))).toBe('key');
    expect(failureProblem(new ImmichError(403, 'Immich answered 403 for /timeline/buckets'))).toBe('key');
    expect(failureProblem(new ImmichError(404, 'Immich answered 404 for /timeline/buckets'))).toBe('url');
    expect(failureProblem(new ImmichError(500, 'Immich answered 500 for /timeline/buckets'))).toBe('server');
    expect(failureProblem(new ImmichError(429, 'Immich answered 429 for /timeline/buckets'))).toBe('server');
    expect(failureProblem(new ImmichError(200, 'Immich sent unreadable JSON for /timeline/buckets'))).toBe('bad_reply');
    expect(failureProblem(new Error('something else'))).toBeNull();
  });

  test('a request that runs past its deadline is a timeout, not an unreachable server', async () => {
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch() {
        await Bun.sleep(500);
        return Response.json({ assets: { items: [], nextPage: null } });
      },
    });
    cleanups.push(() => server.stop(true));
    const cfg = { base: `http://127.0.0.1:${server.port}/api`, key: KEY };
    let failure: unknown;
    try {
      await searchMetadataAll(cfg, { size: 1 }, undefined, 100);
    } catch (error) {
      failure = error;
    }
    expect(failureProblem(failure)).toBe('timeout');
  });

  test('a refused key, a rejected album and an unreachable server each reach today, the home widget and the wall', async () => {
    const lib = fallbackLibrary(localToday());
    const refused = house({ assets: lib.assets, fail: (path) => (path === '/api/people' || path === '/api/timeline/buckets') ? new Response('no', { status: 401 }) : null });
    expect((await syncPensieve(refused.db)).result).toBe('failed');
    expect((await refused.json(`${P}/today`)).body).toMatchObject({ status: 'offline', years: [], problem: 'key' });
    expect((await refused.json('/api/home')).body.widgets.pensieve).toMatchObject({ status: 'offline', problem: 'key' });
    expect((await refused.json('/api/panel', null)).body.blocks.pensieve).toMatchObject({ status: 'offline', slides: [], problem: 'key' });

    const rejected = house({
      assets: lib.assets,
      env: { BURROW_PENSIEVE_FALLBACK: 'album', BURROW_PENSIEVE_FALLBACK_ALBUM: ALBUM_A },
      fail: (path, url) => path === '/api/timeline/buckets' && url.searchParams.get('albumId') === ALBUM_A ? new Response('no', { status: 400 }) : null,
    });
    expect((await syncPensieve(rejected.db)).result).toBe('failed');
    expect((await rejected.json(`${P}/today`)).body).toMatchObject({ status: 'offline', years: [], problem: 'album' });

    const down = house({ assets: lib.assets, env: { BURROW_IMMICH_URL: 'http://127.0.0.1:9' } });
    expect((await syncPensieve(down.db)).result).toBe('failed');
    expect((await down.json(`${P}/today`)).body).toMatchObject({ status: 'offline', years: [], problem: 'unreachable' });
  });

  test('a later good sync clears the problem', async () => {
    const lib = fallbackLibrary(localToday());
    let failing = true;
    const h = house({
      assets: lib.assets,
      fail: (path) => failing && (path === '/api/people' || path === '/api/timeline/buckets') ? new Response('no', { status: 401 }) : null,
    });
    expect((await syncPensieve(h.db)).result).toBe('failed');
    expect((await h.json(`${P}/today`)).body.problem).toBe('key');
    failing = false;
    expect((await syncPensieve(h.db)).result).toBe('synced');
    const today = (await h.json(`${P}/today`)).body;
    expect(today.status).toBe('ok');
    expect('problem' in today).toBe(false);
    expect('problem' in (await h.json('/api/panel', null)).body.blocks.pensieve).toBe(false);
  });
});

describe('server: the opt-in fallback', () => {
  test('off by default: a day with no On-This-Day photos stays empty and Immich is not asked for anything else', async () => {
    const lib = fallbackLibrary(localToday());
    const h = house({ assets: lib.assets });
    const outcome = await syncPensieve(h.db);
    expect(outcome).toMatchObject({ result: 'synced', years: 0, total: 0 });
    expect(metadataAsks(h)).toHaveLength(0);
    const today = (await h.json(`${P}/today`)).body;
    expect(today).toMatchObject({ status: 'ok', total: 0, years: [] });
    expect('fallback' in today).toBe(false);
    expect((await h.json('/api/panel', null)).body.blocks.pensieve.slides).toEqual([]);
    expect((await h.json('/api/home')).body.widgets.pensieve).toMatchObject({ total: 0, years: [] });
    expect((await h.wallJson(`${WALL}/memories`)).body).toMatchObject({ years: [] });
  });

  test('recent: the newest uploads fill the empty day; slides, home, memories and "more" all serve them', async () => {
    const lib = fallbackLibrary(localToday());
    const h = house({ assets: lib.assets, env: { BURROW_PENSIEVE_FALLBACK: 'recent' } });
    const outcome = await syncPensieve(h.db);
    expect(outcome).toMatchObject({ result: 'synced', years: 4, total: 5 });
    expect(metadataAsks(h)).toHaveLength(1);
    expect(metadataAsks(h)[0]!.body).toEqual({ size: FALLBACK_SIZE, withExif: true, withPeople: true, order: 'desc' });

    const today = (await h.json(`${P}/today`)).body as PensieveToday;
    expect(today.fallback).toBe('recent');
    expect(today.total).toBe(5);
    expect(today.years.map((year) => year.year)).toEqual([lib.thisYear, lib.thisYear - 2, lib.thisYear - 3, lib.thisYear - 4]);
    expect(today.years.map((year) => [year.count, year.videos])).toEqual([[2, 0], [1, 0], [1, 1], [1, 0]]);
    expect(today.years[0]!.items.map((item) => item.id)).toEqual([lib.newest.id, lib.unnamed.id]);
    expect(today.years.flatMap((year) => year.items.map((item) => item.id))).not.toContain(lib.archived.id);

    const panel = (await h.json('/api/panel', null)).body.blocks.pensieve as PensievePanelBlock;
    expect(panel.status).toBe('ok');
    expect(panel.slides.length).toBeGreaterThan(0);
    for (const slide of panel.slides) expect(slide.fallback).toBe('recent');
    expect(panel.slides.map((slide) => slide.src)).toContain(`${WALL}/asset/${lib.newest.id}/preview`);
    const preview = await h.wall(`${WALL}/asset/${lib.newest.id}/preview`, '198.51.100.204');
    expect(preview.status).toBe(200);

    const widget = (await h.json('/api/home')).body.widgets.pensieve as PensieveWidget;
    expect(widget.fallback).toBe('recent');
    const recentRow = pensieveHomeRow(widget, new Date());
    expect(recentRow.kind).toBe('photos');
    if (recentRow.kind !== 'photos') throw new Error('expected photos');
    expect(recentRow.title).toStartWith('Recent photos ·');

    const memories = (await h.wallJson(`${WALL}/memories`)).body as PensieveWallDay;
    expect(memories.fallback).toBe('recent');
    expect(memories.years.flatMap((year) => year.items.map((item) => item.id))).toContain(lib.newest.id);
    expect(memories.years.some((year) => year.year === lib.thisYear - 3)).toBe(false); // the video-only year is not a photo year

    // "+N more" is not offered for fallback years, and the day/memories routes answer from the stored set without Immich.
    const asksBefore = metadataAsks(h).length;
    const day = (await h.json(`${P}/today/${lib.thisYear}`)).body;
    expect(day.status).toBe('ok');
    expect(day.items.map((item: { id: string }) => item.id)).toEqual([lib.newest.id, lib.unnamed.id]);
    const wallYear = await h.wallJson(`${WALL}/memories/${lib.thisYear}`);
    expect(wallYear.status).toBe(200);
    expect((wallYear.body as { items: { id: string }[] }).items.map((item) => item.id)).toEqual([lib.newest.id, lib.unnamed.id]);
    expect(metadataAsks(h).length).toBe(asksBefore);
  });

  test('album: random photos from the chosen album fill the empty day, an id or an album link both work, and other albums are left out', async () => {
    const lib = fallbackLibrary(localToday());
    const h = house({
      assets: lib.assets,
      env: { BURROW_PENSIEVE_FALLBACK: 'album', BURROW_PENSIEVE_FALLBACK_ALBUM: `https://immich.local/albums/${ALBUM_A}` },
    });
    const outcome = await syncPensieve(h.db);
    expect(outcome).toMatchObject({ result: 'synced', years: 3, total: 4 });
    expect(metadataAsks(h)).toHaveLength(0);
    expect(albumBucketAsks(h)).toHaveLength(1);
    expect(albumBucketAsks(h)[0]!.search).toContain(`albumId=${ALBUM_A}`);
    expect(albumMonthAsks(h).length).toBeGreaterThan(0);
    for (const ask of albumMonthAsks(h)) expect(ask.search).toContain(`albumId=${ALBUM_A}`);
    const today = (await h.json(`${P}/today`)).body as PensieveToday;
    expect(today.fallback).toBe('album');
    const items = today.years.flatMap((year) => year.items);
    const ids = items.map((item) => item.id);
    expect([...ids].sort()).toEqual([lib.newest.id, lib.unnamed.id, lib.older.id, lib.video.id].sort());
    expect(ids).not.toContain(lib.otherAlbum.id);
    expect(ids).not.toContain(lib.archived.id);
    // The album timeline sends lists instead of asset objects: date, place, shape and length still come through.
    expect(items.find((item) => item.id === lib.video.id)).toMatchObject({ kind: 'video', durationSec: 6, takenAt: lib.video.localDateTime });
    expect(items.find((item) => item.id === lib.newest.id)).toMatchObject({ place: 'Oak Valley' });
    const newest = items.find((item) => item.id === lib.newest.id)!;
    const older = items.find((item) => item.id === lib.older.id)!;
    expect(newest.w).toBeGreaterThan(newest.h);
    expect(older.w).toBeLessThan(older.h);
    const widget = (await h.json('/api/home')).body.widgets.pensieve as PensieveWidget;
    expect(widget.fallback).toBe('album');
    const albumRow = pensieveHomeRow(widget, new Date());
    expect(albumRow.kind).toBe('photos');
    if (albumRow.kind !== 'photos') throw new Error('expected photos');
    expect(albumRow.title).toStartWith('From the album ·');
    const panel = (await h.json('/api/panel', null)).body.blocks.pensieve as PensievePanelBlock;
    for (const slide of panel.slides) expect(slide.fallback).toBe('album');
  });

  test('shared album: a family account with no photos of its own still gets the album photos, which searches would leave out', async () => {
    const lib = fallbackLibrary(localToday());
    const inAlbum = lib.assets.filter((a) => (a.albumIds ?? []).includes(ALBUM_A) && !a.isArchived);
    // Every asset belongs to another account: the key user owns nothing.
    const h = house({
      assets: lib.assets,
      owned: [],
      env: { BURROW_PENSIEVE_FALLBACK: 'album', BURROW_PENSIEVE_FALLBACK_ALBUM: ALBUM_A },
    });
    const outcome = await syncPensieve(h.db);
    expect(outcome).toMatchObject({ result: 'synced', years: 3, total: 4 });
    expect(metadataAsks(h)).toHaveLength(0);
    expect(albumBucketAsks(h)).toHaveLength(1);
    const today = (await h.json(`${P}/today`)).body as PensieveToday;
    expect(today.fallback).toBe('album');
    const ids = today.years.flatMap((year) => year.items.map((item) => item.id));
    expect([...ids].sort()).toEqual(inAlbum.map((a) => a.id).sort());
    expect(today.years.map((year) => year.year)).toEqual([lib.thisYear, lib.thisYear - 2, lib.thisYear - 3]);
    const preview = await h.wall(`${WALL}/asset/${lib.newest.id}/preview`, '198.51.100.204');
    expect(preview.status).toBe(200);
  });

  test('the settings toggle: on uses the saved album, and off overrides an album fallback from the environment', async () => {
    const lib = fallbackLibrary(localToday());
    // Save through a copy of this process's own environment, then apply it, as a boot-time settings row is applied.
    const save = (db: ReturnType<typeof house>['db'], set: Record<string, string>) => {
      const env = { ...process.env };
      saveIntegrationSettings(db, readIntegrationChange({ set }), env);
      Object.assign(process.env, env);
    };
    const h = house({ assets: lib.assets });
    save(h.db, {
      BURROW_PENSIEVE_FALLBACK: 'on',
      BURROW_PENSIEVE_FALLBACK_ALBUM: `https://immich.local/albums/${ALBUM_A}`,
    });
    const outcome = await syncPensieve(h.db);
    expect(outcome).toMatchObject({ result: 'synced', years: 3, total: 4 });
    expect(albumBucketAsks(h)).toHaveLength(1);
    expect(albumBucketAsks(h)[0]!.search).toContain(`albumId=${ALBUM_A}`);
    const today = (await h.json(`${P}/today`)).body as PensieveToday;
    expect(today.fallback).toBe('album');
    const ids = today.years.flatMap((year) => year.items.map((item) => item.id));
    expect([...ids].sort()).toEqual([lib.newest.id, lib.unnamed.id, lib.older.id, lib.video.id].sort());
    expect(ids).not.toContain(lib.otherAlbum.id);

    const off = house({
      assets: lib.assets,
      env: { BURROW_PENSIEVE_FALLBACK: 'album', BURROW_PENSIEVE_FALLBACK_ALBUM: ALBUM_A },
    });
    save(off.db, { BURROW_PENSIEVE_FALLBACK: 'off' });
    const stopped = await syncPensieve(off.db);
    expect(stopped).toMatchObject({ result: 'synced', years: 0, total: 0 });
    expect(metadataAsks(off)).toHaveLength(0);
    expect(albumBucketAsks(off)).toHaveLength(0);
    expect(albumMonthAsks(off)).toHaveLength(0);
    expect('fallback' in (await off.json(`${P}/today`)).body).toBe(false);
  });

  test('On-This-Day photos stay the normal behavior: when they exist, the fallback is not asked for and not shown', async () => {
    const lib = library(localToday());
    const h = house({
      assets: lib.assets,
      env: { BURROW_PENSIEVE_FALLBACK: 'album', BURROW_PENSIEVE_FALLBACK_ALBUM: ALBUM_A },
    });
    const outcome = await syncPensieve(h.db);
    expect(outcome.result).toBe('synced');
    // Only the four earlier-year day reads; no album ask, and no recent ask without a date window.
    const asks = metadataAsks(h);
    expect(asks).toHaveLength(4);
    for (const ask of asks) {
      expect((ask.body as { takenAfter?: string }).takenAfter).toBeString();
      expect('albumIds' in (ask.body as object)).toBe(false);
    }
    const today = (await h.json(`${P}/today`)).body as PensieveToday;
    expect(today.fallback).toBeUndefined();
    expect(today.years.map((year) => year.year)).toEqual([2024, 2020, 2016, 2012]);
    const panel = (await h.json('/api/panel', null)).body.blocks.pensieve as PensievePanelBlock;
    for (const slide of panel.slides) expect(slide.fallback).toBeUndefined();
  });
});

describe('client: fallback labels', () => {
  const id = (n: number) => `0a0b0c0d-1e1f-4a2b-8c3d-${n.toString(16).padStart(12, '0')}`;
  const preview = (n: number) => `/api/panel/m/pensieve/asset/${id(n)}/preview`;
  const thumb = (n: number) => `/api/panel/m/pensieve/asset/${id(n)}/thumb`;
  const slide = (n: number, fallback: 'recent' | 'album'): PensieveSlide => ({
    year: 2024, ago: 'two years ago', people: ['Nora'], place: 'Oak Valley', src: preview(n), fallback,
  });
  const item = (n: number, year: number): PensieveItem => ({
    id: id(n), kind: 'image', year, takenAt: `${year}-06-15T10:00:00.000Z`, people: ['Nora'], place: null,
    durationSec: null, w: 4000, h: 3000, thumb: thumb(n), preview: preview(n), video: null,
  });

  test('photo card: a fallback slide is captioned for what it is, not "On this day"', () => {
    expect(photoCard({ status: 'ok', asOf: null, slides: [slide(1, 'recent')] }, 0)).toMatchObject({
      kind: 'photo', caption: 'Recent photos', fallback: 'recent',
    });
    expect(photoCard({ status: 'ok', asOf: null, slides: [slide(1, 'album')] }, 0)).toMatchObject({
      kind: 'photo', caption: 'From the album', fallback: 'album',
    });
    expect(photoCard({ status: 'ok', asOf: null, slides: [{ ...slide(1, 'recent'), fallback: undefined }] }, 0)).toMatchObject({
      caption: 'On this day, 2024',
    });
    const html = renderToStaticMarkup(createElement(PhotoCard, { block: { status: 'ok', asOf: null, slides: [slide(1, 'recent')] }, index: 0 }));
    expect(html).toContain('Recent photos');
    expect(html).not.toContain('On this day, 2024');
  });

  test('wall pane: the fallback eyebrow says recent photos or from the album', () => {
    const recent = renderToStaticMarkup(createElement(PensieveWallSection, { block: { status: 'ok', asOf: null, slides: [slide(1, 'recent')] }, index: 0 }));
    expect(recent).toContain('Memories · recent photos');
    expect(recent).not.toContain('Memories · on this day');
    const album = renderToStaticMarkup(createElement(PensieveWallSection, { block: { status: 'ok', asOf: null, slides: [slide(1, 'album')] }, index: 0 }));
    expect(album).toContain('Memories · from the album');
    expect(recent).not.toContain('Years with photos from this day');
    expect(album).not.toContain('Years with photos from this day');
    const normal = renderToStaticMarkup(createElement(PensieveWallSection, { block: { status: 'ok', asOf: null, slides: [{ ...slide(1, 'recent'), fallback: undefined }] }, index: 0 }));
    expect(normal).toContain('Memories · on this day');
    expect(normal).toContain('Years with photos from this day');
  });

  test('memories page and home row: the heading names the fallback', () => {
    const today: PensieveToday = {
      status: 'ok', asOf: new Date().toISOString(), date: '2026-12-25', total: 1, fallback: 'recent',
      years: [{ year: 2024, ago: 'two years ago', count: 1, videos: 0, items: [item(1, 2024)] }],
    };
    const chapters = renderToStaticMarkup(createElement(PensieveChapters, { today, failed: false, years: today.years, now: new Date(), onOpen: () => {} }));
    expect(chapters).toContain('Recent photos');
    expect(chapters).not.toContain('On this day');
    const unnamed: PensieveToday = {
      ...today, years: [{ ...today.years[0]!, items: [{ ...item(2, 2024), people: [] }] }],
    };
    const unnamedHtml = renderToStaticMarkup(createElement(PensieveChapters, { today: unnamed, failed: false, years: unnamed.years, now: new Date(), onOpen: () => {} }));
    expect(unnamedHtml).toContain('Photos from 2024');
    expect(unnamedHtml).not.toContain('This day in 2024');
    const widget: PensieveWidget = {
      status: 'ok', asOf: new Date().toISOString(), total: 1, dayYears: [2024], fallback: 'album',
      years: [{ year: 2024, ago: 'two years ago', item: item(1, 2024) }],
    };
    expect(pensieveHomeRow(widget, new Date())).toMatchObject({
      kind: 'photos', title: 'From the album · 2024 · Nora', meta: 'photos from the chosen album',
    });
  });

  test('wall memories viewer: the header names the fallback on both the slides and the day read', () => {
    const render = (set: ReturnType<typeof slidesSet>) => renderToStaticMarkup(createElement(WallMemoriesView, {
      set, currentId: id(1), sizes: new Map(), failed: new Set<string>(), onClose: () => {}, onShow: () => {}, onSize: () => {}, onFailed: () => {},
    }));
    const recent = slidesSet([slide(1, 'recent')]);
    expect(recent.fallback).toBe('recent');
    const recentHtml = render(recent);
    expect(recentHtml).toContain('RECENT PHOTOS');
    expect(recentHtml).not.toContain('ON THIS DAY');
    expect(recentHtml).toContain('<p>from Memories</p>');
    expect(recentHtml).not.toContain('December 25');
    expect(recentHtml).toContain('<b>Photos from 2024</b>');
    expect(recentHtml).not.toContain('This day in 2024');
    expect(recentHtml).toContain('aria-label="Years with photos"');
    expect(recentHtml).not.toContain('Years with photos from this day');
    const wallDay: PensieveWallDay = {
      status: 'ok', asOf: new Date().toISOString(), date: '2026-12-25', fallback: 'album',
      years: [{ year: 2024, ago: 'two years ago', photos: 1, items: [{ id: id(1), people: ['Nora'], place: null, src: preview(1), thumb: thumb(1) }] }],
    };
    const album = daySet(wallDay);
    expect(album.fallback).toBe('album');
    const albumHtml = render(album);
    expect(albumHtml).toContain('FROM THE ALBUM');
    expect(albumHtml).toContain('<b>Photos from 2024</b>');
    expect(albumHtml).not.toContain('December 25');
    // A normal On-This-Day set keeps the date, "this day" words and heading.
    const normal = render(daySet({ ...wallDay, fallback: undefined }));
    expect(normal).toContain('ON THIS DAY');
    expect(normal).toContain('December 25 · from Memories');
    expect(normal).toContain('<b>This day in 2024</b>');
    expect(normal).toContain('Years with photos from this day');
  });

  test('Daily Burrow caption: a fallback slide does not claim today\'s date', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    expect(leadCaption(slide(1, 'recent'), now)).toEqual({ who: 'Nora', when: '2024 · Oak Valley' });
    expect(leadCaption({ ...slide(1, 'album'), place: null }, now)).toEqual({ who: 'Nora', when: '2024' });
    expect(leadCaption({ ...slide(1, 'recent'), fallback: undefined }, now)).toEqual({
      who: 'Nora', when: 'December 25, 2024 · two years ago · Oak Valley',
    });
  });
});
