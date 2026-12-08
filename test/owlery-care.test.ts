import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, mintToken, setGrants, updateUser } from '../server/auth.ts';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { sha256, rid } from '../server/lib/ids.ts';
import { HttpError } from '../server/lib/http.ts';
import {
  careFor,
  careRow,
  careWords,
  feedOwl,
  flightsFlown,
  lastFlightHome,
  owlState,
  preenOwl,
  TRINKET_LADDER,
  trinkets,
} from '../server/modules/owlery/care.ts';
import { claimOwl, owlery, sendLetter } from '../server/modules/owlery/index.ts';
import { allMigrations } from '../server/modules/index.ts';
import { restore } from '../server/restore-drill.ts';
import { FAMILY, seedUsers, userId } from '../server/seed.ts';
import { familyOwlLine } from '../client/src/screens/Family.tsx';
import { owlCornerCopy, owlRingState } from '../client/src/screens/Owlery.tsx';
import { CHRISTMAS_THEMES, themeBlock, tokenThemes } from './fixtures/christmas-looks.ts';

const M = '/api/m/owlery';
let tmp: string;

type App = ReturnType<typeof createApp>;

function freshDb(): DB {
  return openDb(join(tmp, `${rid('owlery-care')}.sqlite`), allMigrations());
}

function freshApp(): App {
  return createApp(join(tmp, `${rid('owlery-care-app')}.sqlite`));
}

/** A browser-shaped request: same-origin, JSON body, and one cookie jar. */
function req(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {},
): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const call = (app: App, path: string, init: Parameters<typeof req>[1] = {}) =>
  app.fetch(req(`${M}${path}`, init));

/**
 * Open a real cookie session without spending most of this model suite
 * hashing eight fixture secrets. Actor resolution still reads the real member
 * role and derives the registered module scopes.
 */
function cookieFor(app: App, name: string): string {
  const raw = rid('testsid') + crypto.randomUUID().replaceAll('-', '');
  const at = new Date();
  app.db
    .query(
      'INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    )
    .run(
      sha256(raw),
      userId(name),
      at.toISOString(),
      new Date(at.getTime() + 3_600_000).toISOString(),
      'owlery-care-test',
    );
  return `${COOKIE}=${raw}`;
}

function household() {
  const app = freshApp();
  seedUsers(app.db);
  return {
    app,
    cookies: Object.fromEntries(FAMILY.map((person) => [person.name, cookieFor(app, person.name)])),
  };
}

beforeAll(() => {
  setSystemTime(new Date('2026-08-23T12:00:00.000Z'));
  tmp = mkdtempSync(join(tmpdir(), 'burrow-owlery-care-test-'));
});

afterAll(() => {
  setSystemTime();
  rmSync(tmp, { recursive: true, force: true });
});

describe('owl care migration', () => {
  test('owlery_care has the exact columns, defaults, primary key, and owl foreign key', () => {
    const db = freshDb();
    const columns = db
      .query<
        { name: string; type: string; notnull: number; dflt_value: string | null; pk: number },
        []
      >('PRAGMA table_info(owlery_care)')
      .all()
      .map(({ name, type, notnull, dflt_value, pk }) => ({
        name,
        type,
        notnull,
        default: dflt_value,
        pk,
      }));

    expect(columns).toEqual([
      { name: 'user_id', type: 'TEXT', notnull: 0, default: null, pk: 1 },
      { name: 'fed_at', type: 'TEXT', notnull: 0, default: null, pk: 0 },
      { name: 'preened_at', type: 'TEXT', notnull: 0, default: null, pk: 0 },
      { name: 'feeds', type: 'INTEGER', notnull: 1, default: '0', pk: 0 },
      { name: 'preens', type: 'INTEGER', notnull: 1, default: '0', pk: 0 },
    ]);
    expect(
      db
        .query<
          { from: string; to: string; table: string; on_update: string; on_delete: string },
          []
        >('PRAGMA foreign_key_list(owlery_care)')
        .all()
        .map(({ from, to, table, on_update, on_delete }) => ({
          from,
          to,
          table,
          on_update,
          on_delete,
        })),
    ).toEqual([
      {
        from: 'user_id',
        to: 'user_id',
        table: 'owlery_owls',
        on_update: 'NO ACTION',
        on_delete: 'NO ACTION',
      },
    ]);
  });
});

describe('owl care pure state', () => {
  const home = '2026-08-23T12:02:00.000Z';
  const before = '2026-08-23T12:01:59.999Z';
  const after = '2026-08-23T12:02:00.001Z';

  test('owlState covers never-flown, null, before, equal, after, and mixed care ordering', () => {
    expect([home, before, after].every((value) => new Date(value).toISOString() === value)).toBe(
      true,
    );
    expect(owlState({ lastHomeAt: null, fedAt: null, preenedAt: null })).toEqual({
      resting: true,
      hungry: false,
      ruffled: false,
    });
    expect(owlState({ lastHomeAt: null, fedAt: after, preenedAt: before })).toEqual({
      resting: true,
      hungry: false,
      ruffled: false,
    });
    expect(owlState({ lastHomeAt: home, fedAt: null, preenedAt: null })).toEqual({
      resting: false,
      hungry: true,
      ruffled: true,
    });
    expect(owlState({ lastHomeAt: home, fedAt: before, preenedAt: before })).toEqual({
      resting: false,
      hungry: true,
      ruffled: true,
    });
    expect(owlState({ lastHomeAt: home, fedAt: home, preenedAt: home })).toEqual({
      resting: false,
      hungry: false,
      ruffled: false,
    });
    expect(owlState({ lastHomeAt: home, fedAt: after, preenedAt: before })).toEqual({
      resting: false,
      hungry: false,
      ruffled: true,
    });
    expect(owlState({ lastHomeAt: home, fedAt: before, preenedAt: after })).toEqual({
      resting: false,
      hungry: true,
      ruffled: false,
    });
    expect(owlState({ lastHomeAt: home, fedAt: after, preenedAt: after })).toEqual({
      resting: false,
      hungry: false,
      ruffled: false,
    });

    for (const fedAt of [null, before, home, after]) {
      for (const preenedAt of [null, before, home, after]) {
        expect(owlState({ lastHomeAt: home, fedAt, preenedAt })).toEqual({
          resting: false,
          hungry: fedAt === null || fedAt < home,
          ruffled: preenedAt === null || preenedAt < home,
        });
      }
    }
  });

  test('trinkets returns every earned rung plus the exact next rung and need', () => {
    expect(TRINKET_LADDER).toEqual([
      { key: 'ribbon', label: 'a ribbon', glyph: '🎀', at: 5 },
      { key: 'feather', label: 'a feather', glyph: '🪶', at: 10 },
      { key: 'bell', label: 'a little bell', glyph: '🔔', at: 25 },
      { key: 'golden-feather', label: 'a golden feather', glyph: '✨', at: 50 },
    ]);

    const cases = [
      [0, [], 'ribbon', 5],
      [4, [], 'ribbon', 1],
      [5, ['ribbon'], 'feather', 5],
      [9, ['ribbon'], 'feather', 1],
      [10, ['ribbon', 'feather'], 'bell', 15],
      [24, ['ribbon', 'feather'], 'bell', 1],
      [25, ['ribbon', 'feather', 'bell'], 'golden-feather', 25],
      [49, ['ribbon', 'feather', 'bell'], 'golden-feather', 1],
      [50, ['ribbon', 'feather', 'bell', 'golden-feather'], null, null],
      [51, ['ribbon', 'feather', 'bell', 'golden-feather'], null, null],
    ] as const;

    for (const [flights, earned, next, needs] of cases) {
      const result = trinkets(flights);
      expect(result.earned.map(({ key }) => key)).toEqual([...earned]);
      expect(result.next?.trinket.key ?? null).toBe(next);
      expect(result.next?.needs ?? null).toBe(needs);
    }
  });

  test('careWords names all five family-card states exactly', () => {
    expect(careWords({ resting: true, hungry: false, ruffled: false }, 'Athena')).toBe(
      'Athena is resting',
    );
    expect(careWords({ resting: false, hungry: true, ruffled: true }, 'Athena')).toBe(
      'Athena came home hungry and ruffled',
    );
    expect(careWords({ resting: false, hungry: true, ruffled: false }, 'Athena')).toBe(
      'Athena came home hungry',
    );
    expect(careWords({ resting: false, hungry: false, ruffled: true }, 'Athena')).toBe(
      'Athena is ruffled',
    );
    expect(careWords({ resting: false, hungry: false, ruffled: false }, 'Athena')).toBe(
      'Athena is content',
    );
  });
});

describe("her owl's corner", () => {
  const resting = { resting: true, hungry: false, ruffled: false };
  const hungry = { resting: false, hungry: true, ruffled: false };
  const ruffled = { resting: false, hungry: false, ruffled: true };
  const hungryAndRuffled = { resting: false, hungry: true, ruffled: true };
  const content = { resting: false, hungry: false, ruffled: false };

  test('owlRingState emits only the space-separated portrait states', () => {
    expect(owlRingState(null)).toBe('');
    expect(owlRingState(resting)).toBe('');
    expect(owlRingState(content)).toBe('');
    expect(owlRingState(hungry)).toBe('hungry');
    expect(owlRingState(ruffled)).toBe('ruffled');
    expect(owlRingState(hungryAndRuffled)).toBe('hungry ruffled');
  });

  test('owlCornerCopy names all five states and keeps the same caring actions', () => {
    expect(owlCornerCopy(resting, 'Athena')).toEqual({
      status: 'Athena is resting',
      feedLabel: 'Give Athena a treat',
      preenLabel: 'Preen Athena',
      small: null,
    });
    expect(owlCornerCopy(hungryAndRuffled, 'Athena')).toEqual({
      status: 'Athena came home hungry and ruffled',
      feedLabel: 'Give Athena a treat',
      preenLabel: 'Preen Athena',
      small: null,
    });
    expect(owlCornerCopy(hungry, 'Athena')).toEqual({
      status: 'Athena came home hungry',
      feedLabel: 'Give Athena a treat',
      preenLabel: 'Preen Athena',
      small: null,
    });
    expect(owlCornerCopy(ruffled, 'Athena')).toEqual({
      status: 'Athena is ruffled',
      feedLabel: 'Give Athena a treat',
      preenLabel: 'Preen Athena',
      small: null,
    });
    expect(owlCornerCopy(content, 'Athena')).toEqual({
      status: 'Athena is content',
      feedLabel: 'Give Athena a treat',
      preenLabel: 'Preen Athena',
      small: 'Athena would love one anyway',
    });
  });

  test('the mailbox no longer shows an owl corner, and the care routes stay for older letters', () => {
    const owlerySource = readFileSync(
      new URL('../client/src/screens/Owlery.tsx', import.meta.url),
      'utf8',
    );
    const apiSource = readFileSync(new URL('../client/src/api.ts', import.meta.url), 'utf8');

    expect(owlerySource.length).toBeGreaterThan(0);
    expect(owlerySource).not.toContain('className="ow-care card"');
    expect(owlerySource).not.toContain('data-care={owlRingState(');
    expect(owlerySource).not.toContain('className="ow-care-badge"');
    expect(owlerySource).not.toContain('className="ow-trinkets"');
    expect(owlerySource).not.toContain('Her first trinket comes at 5 letters.');
    expect(owlerySource).not.toContain('The treat jar is full');
    expect(apiSource).toContain("'/api/m/owlery/owl/feed'");
    expect(apiSource).toContain("'/api/m/owlery/owl/preen'");
    expect(apiSource).toContain('care: OwlCare | null');
  });
  function owl(care: { resting: boolean; hungry: boolean; ruffled: boolean; flights: number }) {
    return {
      user_id: 'u-athena',
      portrait: 1,
      name: 'Athena',
      claimed_at: '2026-01-01T00:00:00.000Z',
      care: { ...care, earned: [], next: null },
    } as unknown as Parameters<typeof familyOwlLine>[0];
  }

  test('familyOwlLine names all five care states and the delivered flight count', () => {
    expect(familyOwlLine(owl({ resting: true, hungry: false, ruffled: false, flights: 0 })))
      .toEqual({ dt: 'Athena', dd: 'is resting · 0 letters flown' });
    expect(familyOwlLine(owl({ resting: false, hungry: true, ruffled: true, flights: 2 })))
      .toEqual({ dt: 'Athena', dd: 'came home hungry and ruffled · 2 letters flown' });
    expect(familyOwlLine(owl({ resting: false, hungry: true, ruffled: false, flights: 3 })))
      .toEqual({ dt: 'Athena', dd: 'came home hungry · 3 letters flown' });
    expect(familyOwlLine(owl({ resting: false, hungry: false, ruffled: true, flights: 4 })))
      .toEqual({ dt: 'Athena', dd: 'is ruffled · 4 letters flown' });
    expect(familyOwlLine(owl({ resting: false, hungry: false, ruffled: false, flights: 5 })))
      .toEqual({ dt: 'Athena', dd: 'is content · 5 letters flown' });
  });

  test('the Family source no longer fetches or renders an owl row', () => {
    const familySource = readFileSync(
      new URL('../client/src/screens/Family.tsx', import.meta.url),
      'utf8',
    );
    const cssSource = readFileSync(new URL('../client/src/app.css', import.meta.url), 'utf8');
    const owlRowStart = cssSource.indexOf('.fc-owl-row dt,');
    const owlRowEnd = cssSource.indexOf('}', owlRowStart);

    expect(familySource.length).toBeGreaterThan(0);
    expect(cssSource.length).toBeGreaterThan(0);
    expect(familySource.match(/api\.owls\(\)/g) ?? []).toHaveLength(0);
    expect(familySource.match(/className="fc-owl-row"/g) ?? []).toHaveLength(0);
    expect(owlRowStart).toBeGreaterThanOrEqual(0);
    expect(owlRowEnd).toBeGreaterThan(owlRowStart);
    const owlRowCss = cssSource.slice(owlRowStart, owlRowEnd + 1);
    expect(owlRowCss.length).toBeGreaterThan(0);
    expect(owlRowCss).toMatch(/min-width:\s*0/);
    expect(owlRowCss).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

describe('owl care queries and writes', () => {
  test('lastFlightHome and flightsFlown count delivered letters only, at the injected instant', () => {
    const db = freshDb();
    seedUsers(db);
    const leo = userId('Leo');
    const firstTakeoff = new Date('2026-08-23T12:00:00.000Z');
    const secondTakeoff = new Date('2026-08-23T12:02:00.000Z');
    claimOwl(db, leo, 1, 'Athena', firstTakeoff);

    sendLetter(
      db,
      leo,
      { audience: userId('Maya'), body_text: 'first flight' },
      firstTakeoff,
      120,
    );
    sendLetter(
      db,
      leo,
      { audience: userId('Nora'), body_text: 'second flight' },
      secondTakeoff,
      300,
    );

    const beforeFirstHome = new Date('2026-08-23T12:01:59.999Z');
    expect(lastFlightHome(db, leo, beforeFirstHome)).toBeNull();
    expect(flightsFlown(db, leo, beforeFirstHome)).toBe(0);

    const secondStillFlying = new Date('2026-08-23T12:06:59.999Z');
    expect(lastFlightHome(db, leo, secondStillFlying)).toBe('2026-08-23T12:02:00.000Z');
    expect(flightsFlown(db, leo, secondStillFlying)).toBe(1);

    const secondHome = new Date('2026-08-23T12:07:00.000Z');
    expect(lastFlightHome(db, leo, secondHome)).toBe('2026-08-23T12:07:00.000Z');
    expect(flightsFlown(db, leo, secondHome)).toBe(2);
  });

  test('careFor derives rest and needs from delivered flights, care rows, and trinkets', () => {
    const db = freshDb();
    seedUsers(db);
    const leo = userId('Leo');
    const takeoff = new Date('2026-08-23T12:00:00.000Z');
    claimOwl(db, leo, 2, 'Mallow', takeoff);

    expect(careFor(db, leo, takeoff)).toEqual({
      resting: true,
      hungry: false,
      ruffled: false,
      fed_at: null,
      preened_at: null,
      feeds: 0,
      preens: 0,
      flights: 0,
      trinkets: {
        earned: [],
        next: { trinket: TRINKET_LADDER[0], needs: 5 },
      },
    });

    sendLetter(
      db,
      leo,
      { audience: userId('Eli'), body_text: 'care flight' },
      takeoff,
      120,
    );
    expect(careFor(db, leo, new Date('2026-08-23T12:01:59.999Z'))).toEqual(
      expect.objectContaining({ resting: true, hungry: false, ruffled: false, flights: 0 }),
    );
    expect(careFor(db, leo, new Date('2026-08-23T12:02:00.000Z'))).toEqual(
      expect.objectContaining({ resting: false, hungry: true, ruffled: true, flights: 1 }),
    );

    feedOwl(db, leo, new Date('2026-08-23T12:02:01.000Z'));
    expect(careFor(db, leo, new Date('2026-08-23T12:02:01.000Z'))).toEqual(
      expect.objectContaining({ resting: false, hungry: false, ruffled: true, feeds: 1 }),
    );
    preenOwl(db, leo, new Date('2026-08-23T12:02:02.000Z'));
    expect(careFor(db, leo, new Date('2026-08-23T12:02:02.000Z'))).toEqual(
      expect.objectContaining({ resting: false, hungry: false, ruffled: false, preens: 1 }),
    );
  });

  test('feedOwl and preenOwl upsert timestamps and increment independent counters', () => {
    const db = freshDb();
    seedUsers(db);
    const nora = userId('Nora');
    claimOwl(db, nora, 3, 'Juniper');

    expect(careRow(db, nora)).toBeNull();
    expect(feedOwl(db, nora, new Date('2026-08-23T12:00:00.000Z'))).toEqual({
      user_id: nora,
      fed_at: '2026-08-23T12:00:00.000Z',
      preened_at: null,
      feeds: 1,
      preens: 0,
    });
    expect(preenOwl(db, nora, new Date('2026-08-23T12:01:00.000Z'))).toEqual({
      user_id: nora,
      fed_at: '2026-08-23T12:00:00.000Z',
      preened_at: '2026-08-23T12:01:00.000Z',
      feeds: 1,
      preens: 1,
    });
    expect(feedOwl(db, nora, new Date('2026-08-23T12:02:00.000Z'))).toEqual({
      user_id: nora,
      fed_at: '2026-08-23T12:02:00.000Z',
      preened_at: '2026-08-23T12:01:00.000Z',
      feeds: 2,
      preens: 1,
    });
    expect(preenOwl(db, nora, new Date('2026-08-23T12:03:00.000Z'))).toEqual({
      user_id: nora,
      fed_at: '2026-08-23T12:02:00.000Z',
      preened_at: '2026-08-23T12:03:00.000Z',
      feeds: 2,
      preens: 2,
    });
    expect(careRow(db, nora)).toEqual({
      user_id: nora,
      fed_at: '2026-08-23T12:02:00.000Z',
      preened_at: '2026-08-23T12:03:00.000Z',
      feeds: 2,
      preens: 2,
    });
  });

  test('care reads null and both care writes are bad requests before an owl is claimed', () => {
    const { app, cookies } = household();
    const maya = userId('Maya');
    expect(Object.keys(cookies)).toHaveLength(FAMILY.length);
    expect(careFor(app.db, maya, new Date('2026-08-23T12:00:00.000Z'))).toBeNull();

    for (const care of [feedOwl, preenOwl]) {
      try {
        care(app.db, maya, new Date('2026-08-23T12:00:00.000Z'));
        throw new Error('expected care write to fail');
      } catch (error) {
        expect(error).toBeInstanceOf(HttpError);
        expect((error as HttpError).status).toBe(400);
        expect((error as HttpError).message).toBe('open your mailbox first');
      }
    }
  });
});

describe('owl care routes', () => {
  test('delivered flights drive the mailbox through feed, preen, and a new need', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    const takeoff = new Date('2026-08-23T12:00:00.000Z');
    claimOwl(app.db, leo, 1, 'Athena', takeoff);

    setSystemTime(takeoff);
    const random = Math.random;
    Math.random = () => 0;
    let sent: Response;
    try {
      sent = await call(app, '/letters', {
        method: 'POST',
        cookie: cookies.Leo,
        body: { audience: userId('Maya'), body_text: 'first care flight' },
      });
    } finally {
      Math.random = random;
    }
    expect(sent!.status).toBe(200);
    const firstId = ((await sent!.json()) as { id: string }).id;
    expect(
      app.db
        .query<{ deliver_at: string }, [string]>(
          'SELECT deliver_at FROM owlery_letters WHERE id = ?',
        )
        .get(firstId),
    ).toEqual({ deliver_at: '2026-08-23T12:02:00.000Z' });

    const firstHome = new Date('2026-08-23T12:02:00.001Z');
    setSystemTime(firstHome);
    const hungry = await call(app, '/mailbox', { cookie: cookies.Leo });
    expect(hungry.status).toBe(200);
    expect((await hungry.json()) as unknown).toEqual(
      expect.objectContaining({
        care: expect.objectContaining({
          resting: false,
          hungry: true,
          ruffled: true,
          feeds: 0,
          preens: 0,
          flights: 1,
        }),
      }),
    );

    const fed = await call(app, '/owl/feed', { method: 'POST', cookie: cookies.Leo });
    expect(fed.status).toBe(200);
    expect(await fed.json()).toEqual({
      care: expect.objectContaining({
        resting: false,
        hungry: false,
        ruffled: true,
        feeds: 1,
        preens: 0,
        flights: 1,
      }),
    });

    const preened = await call(app, '/owl/preen', {
      method: 'POST',
      cookie: cookies.Leo,
    });
    expect(preened.status).toBe(200);
    expect(await preened.json()).toEqual({
      care: expect.objectContaining({
        resting: false,
        hungry: false,
        ruffled: false,
        feeds: 1,
        preens: 1,
        flights: 1,
      }),
    });

    const secondTakeoff = new Date('2026-08-23T12:03:00.000Z');
    setSystemTime(secondTakeoff);
    const secondId = sendLetter(
      app.db,
      leo,
      { audience: userId('Nora'), body_text: 'second care flight' },
      secondTakeoff,
      120,
    );
    expect(secondId).toStartWith('ow_');
    setSystemTime(new Date('2026-08-23T12:05:00.001Z'));
    const neededAgain = await call(app, '/mailbox', { cookie: cookies.Leo });
    expect(neededAgain.status).toBe(200);
    expect((await neededAgain.json()) as unknown).toEqual(
      expect.objectContaining({
        care: expect.objectContaining({
          resting: false,
          hungry: true,
          ruffled: true,
          feeds: 1,
          preens: 1,
          flights: 2,
        }),
      }),
    );

    const audits = app.db
      .query<{ action: string; target: string | null; meta: string | null }, []>(
        `SELECT action, target, meta FROM audit_log
          WHERE action IN ('owlery.owl.feed', 'owlery.owl.preen')
          ORDER BY id`,
      )
      .all();
    expect(audits).toEqual([
      { action: 'owlery.owl.feed', target: leo, meta: '{"feeds":1}' },
      { action: 'owlery.owl.preen', target: leo, meta: '{"preens":1}' },
    ]);
    app.db.close();
  });

  test('feeding a content owl still succeeds and increments its treat count', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    const takeoff = new Date('2026-08-23T12:00:00.000Z');
    const settledAt = new Date('2026-08-23T12:02:00.001Z');
    claimOwl(app.db, leo, 1, 'Athena', takeoff);
    sendLetter(
      app.db,
      leo,
      { audience: userId('Maya'), body_text: 'content owl flight' },
      takeoff,
      120,
    );
    feedOwl(app.db, leo, settledAt);
    preenOwl(app.db, leo, settledAt);
    setSystemTime(settledAt);

    const response = await call(app, '/owl/feed', {
      method: 'POST',
      cookie: cookies.Leo,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      care: expect.objectContaining({
        resting: false,
        hungry: false,
        ruffled: false,
        feeds: 2,
        preens: 1,
        flights: 1,
      }),
    });
    app.db.close();
  });

  test('an audit failure rolls the care write back atomically', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    app.db.query(
      `CREATE TRIGGER abort_owl_care_audit
         BEFORE INSERT ON audit_log
         WHEN NEW.action = 'owlery.owl.feed'
       BEGIN
         SELECT RAISE(ABORT, 'forced owl care audit failure');
       END`,
    ).run();
    const error = spyOn(console, 'error').mockImplementation(() => {});
    let response: Response;
    try {
      response = await call(app, '/owl/feed', {
        method: 'POST',
        cookie: cookies.Leo,
      });
    } finally {
      error.mockRestore();
    }

    expect(response!.status).toBe(500);
    expect(careRow(app.db, leo)).toBeNull();
    expect(
      app.db
        .query<{ n: number }, []>(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'owlery.owl.feed'",
        )
        .get()!.n,
    ).toBe(0);
    app.db.close();
  });

  test('care writes stay on the actor person and /owls exposes only the family summary', async () => {
    const { app, cookies } = household();
    const alex = userId('Alex');
    const leo = userId('Leo');
    const maya = userId('Maya');
    claimOwl(app.db, alex, 1, 'Archimedes');
    claimOwl(app.db, leo, 2, 'Athena');
    claimOwl(app.db, maya, 3, 'Juniper');

    const keeper = await call(app, `/owl/feed?user=${leo}`, {
      method: 'POST',
      cookie: cookies.Alex,
    });
    expect(keeper.status).toBe(200);
    expect(careRow(app.db, alex)?.feeds).toBe(1);
    expect(careRow(app.db, leo)).toBeNull();

    const bound = mintToken(
      app.db,
      'Leo owl keeper',
      ['owlery:read', 'owlery:write'],
      leo,
    ).token;
    const agentFeed = await call(app, '/owl/feed', { method: 'POST', bearer: bound });
    expect(agentFeed.status).toBe(200);
    expect(careRow(app.db, leo)?.feeds).toBe(1);
    const forged = await call(app, `/owl/feed?user=${maya}`, {
      method: 'POST',
      bearer: bound,
    });
    expect(forged.status).toBe(403);
    expect(((await forged.json()) as { message: string }).message).toBe(
      'a bound token acts only as its own person',
    );
    expect(careRow(app.db, maya)).toBeNull();

    const noOwl = await call(app, '/owl/feed', {
      method: 'POST',
      cookie: cookies.Nora,
    });
    expect(noOwl.status).toBe(400);
    expect(((await noOwl.json()) as { message: string }).message).toBe('open your mailbox first');

    const eli = userId('Eli');
    updateUser(app.db, eli, { role: 'guest' });
    setGrants(app.db, eli, ['owlery']);
    const guest = await call(app, '/owl/preen', {
      method: 'POST',
      cookie: cookies.Eli,
    });
    expect(guest.status).toBe(400);
    expect(((await guest.json()) as { message: string }).message).toBe('open your mailbox first');

    const response = await call(app, '/owls', { cookie: cookies.Leo });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      owls: Array<{ user_id: string; care: Record<string, unknown> }>;
    };
    expect(payload.owls).toHaveLength(3);
    expect(payload.owls.every(({ care }) => care !== null)).toBe(true);
    for (const { care } of payload.owls) {
      expect(Object.keys(care).sort()).toEqual(['flights', 'hungry', 'resting', 'ruffled']);
    }
    expect(payload.owls.find((owl) => owl.user_id === leo)?.care).toEqual({
      resting: true,
      hungry: false,
      ruffled: false,
      flights: 0,
    });
    expect(JSON.stringify(payload)).not.toContain('fed_at');
    expect(JSON.stringify(payload)).not.toContain('preened_at');
    expect(JSON.stringify(payload)).not.toContain('feeds');
    expect(JSON.stringify(payload)).not.toContain('preens');
    expect(JSON.stringify(payload)).not.toContain('trinkets');
    app.db.close();
  });
});

describe('owl care export and restore', () => {
  test('care.json exports only cared owls by family name in family order', () => {
    const db = freshDb();
    seedUsers(db);
    const maya = userId('Maya');
    const leo = userId('Leo');
    const nora = userId('Nora');
    claimOwl(db, nora, 1, 'Pippin');
    claimOwl(db, leo, 2, 'Athena');
    claimOwl(db, maya, 3, 'Juniper');
    feedOwl(db, leo, new Date('2026-08-23T12:03:00.000Z'));
    preenOwl(db, leo, new Date('2026-08-23T12:04:00.000Z'));
    feedOwl(db, maya, new Date('2026-08-23T12:01:00.000Z'));

    const files = owlery.exportContent(db);
    const careIndex = files.findIndex(({ path }) => path === 'owlery/care.json');
    expect(careIndex).toBe(files.findIndex(({ path }) => path === 'owlery/owls.json') + 1);
    expect(JSON.parse(files[careIndex]!.content!)).toEqual([
      {
        user: 'Maya',
        fed_at: '2026-08-23T12:01:00.000Z',
        preened_at: null,
        feeds: 1,
        preens: 0,
      },
      {
        user: 'Leo',
        fed_at: '2026-08-23T12:03:00.000Z',
        preened_at: '2026-08-23T12:04:00.000Z',
        feeds: 1,
        preens: 1,
      },
    ]);
    expect(files[careIndex]!.content).not.toContain(maya);
    expect(files[careIndex]!.content).not.toContain(leo);
    expect(files[careIndex]!.content).not.toContain('Nora');
    db.close();
  });

  test('care.json is optional for legacy exports', () => {
    const db = freshDb();
    seedUsers(db);
    const leo = userId('Leo');
    claimOwl(db, leo, 1, 'Athena');
    feedOwl(db, leo, new Date('2026-08-23T12:03:00.000Z'));
    const exportDir = join(tmp, rid('owlery-care-legacy-export'));
    writeExport(db, exportDir);
    rmSync(join(exportDir, 'owlery', 'care.json'));

    const target = join(tmp, `${rid('owlery-care-legacy-restored')}.sqlite`);
    const counts = restore(exportDir, target, join(tmp, rid('owlery-care-legacy-media')));
    expect(counts.owlery_care).toBe(0);
    expect(counts.owlery_owls).toBe(1);
    db.close();
  });

  test('care restore rejects unknown and owl-less people by row index and rolls back earlier rows', () => {
    const db = freshDb();
    seedUsers(db);
    const leo = userId('Leo');
    claimOwl(db, leo, 1, 'Athena');
    const exportDir = join(tmp, rid('owlery-care-orphan-export'));
    writeExport(db, exportDir);
    const valid = {
      user: 'Leo',
      fed_at: '2026-08-23T12:03:00.000Z',
      preened_at: null,
      feeds: 2,
      preens: 0,
    };

    for (const [caseName, user] of [
      ['owl-less', 'Maya'],
      ['unknown', 'Not A Burrow Person'],
    ] as const) {
      writeFileSync(
        join(exportDir, 'owlery', 'care.json'),
        JSON.stringify([valid, { ...valid, user }], null, 2) + '\n',
      );
      const target = join(tmp, `${rid(`owlery-care-${caseName}-restored`)}.sqlite`);
      expect(() => restore(exportDir, target, join(tmp, rid(`owlery-care-${caseName}-media`)))).toThrow(
        /owlery\/care\.json row 1/,
      );
      const restored = openDb(target, allMigrations());
      expect(
        restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM owlery_care').get()!.n,
      ).toBe(0);
      expect(
        restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM owlery_owls').get()!.n,
      ).toBe(1);
      restored.close();
    }
    db.close();
  });

  test('care restore requires exact keys, nullable canonical ISO timestamps, and counters', () => {
    const db = freshDb();
    seedUsers(db);
    const leo = userId('Leo');
    claimOwl(db, leo, 1, 'Athena');
    const exportDir = join(tmp, rid('owlery-care-invalid-export'));
    writeExport(db, exportDir);
    const valid = {
      user: 'Leo',
      fed_at: '2026-08-23T12:03:00.000Z',
      preened_at: null,
      feeds: 2,
      preens: 0,
    };
    const malformedRows: Record<string, unknown>[] = [
      { ...valid, extra: true },
      { ...valid, fed_at: 'August 23, 2026' },
      { ...valid, preened_at: 42 },
      { ...valid, feeds: -1 },
      { ...valid, preens: 1.5 },
    ];

    for (const [i, row] of malformedRows.entries()) {
      writeFileSync(
        join(exportDir, 'owlery', 'care.json'),
        JSON.stringify([row], null, 2) + '\n',
      );
      const target = join(tmp, `${rid(`owlery-care-invalid-${i}`)}.sqlite`);
      expect(() => restore(exportDir, target, join(tmp, rid(`owlery-care-invalid-media-${i}`)))).toThrow(
        /owlery\/care\.json row 0/,
      );
      const restored = openDb(target, allMigrations());
      expect(
        restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM owlery_care').get()!.n,
      ).toBe(0);
      restored.close();
    }
    db.close();
  });
});
