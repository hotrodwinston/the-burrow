import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  ICAL_URL_HELP,
  PUBLIC_ICAL_URL_HELP,
  publicIcalUrl,
} from '../server/modules/calendar/ical.ts';
import {
  feedConfig,
  liveFeeds,
  seedFeeds,
} from '../server/modules/calendar/feeds.ts';
import {
  resetCalendarFetch,
  setCalendarFetch,
} from '../server/modules/calendar/google.ts';
import { dormantReason, stopCalendar, syncFeed } from '../server/modules/calendar/sync.ts';
import { CalendarLegend } from '../client/src/screens/Calendar.tsx';
import { CalendarKeeperView } from '../client/src/screens/CalendarKeeper.tsx';
import type { CalendarFeed, CalendarState } from '../client/src/api.ts';
import { seedUsers, userId } from '../server/seed.ts';

const NOW = Date.parse('2026-09-01T18:00:00Z');
const PUBLIC_LINK = 'https://school.example/calendar/term.ics';

const ENV = [
  'BURROW_CAL_CLIENT_ID',
  'BURROW_CAL_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_CLIENT_ID',
  'BURROW_CAL_FAMILY_CLIENT_SECRET',
  'BURROW_CAL_WORK_CLIENT_ID',
  'BURROW_CAL_WORK_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID',
  'BURROW_CAL_FAMILY_ICAL_URL',
  'BURROW_CAL_WORK_REFRESH_TOKEN',
  'BURROW_CAL_WORK_ICAL_URL',
  'BURROW_CAL_WORK_CALENDAR_ID',
  'BURROW_CAL_WORK_PERSON',
  'BURROW_CAL_WORK_LABEL',
] as const;

function clearEnv(): void {
  for (const key of ENV) delete process.env[key];
}

function ics(...lines: string[]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//School//Calendar//EN',
    ...lines,
    'END:VCALENDAR',
  ].join('\r\n') + '\r\n';
}

function upcomingIcs(): string {
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
  return ics(
    'BEGIN:VEVENT',
    'UID:term-start@school.example',
    'SUMMARY:Term starts',
    `DTSTART:${day}T170000Z`,
    `DTEND:${day}T180000Z`,
    'END:VEVENT',
  );
}

beforeEach(() => {
  clearEnv();
});

afterEach(() => {
  clearEnv();
  resetCalendarFetch();
});

describe('publicIcalUrl', () => {
  test('accepts public https and webcal .ics links and canonicalises them', () => {
    expect(publicIcalUrl(PUBLIC_LINK)).toBe(PUBLIC_LINK);
    expect(publicIcalUrl(`  ${PUBLIC_LINK}  `)).toBe(PUBLIC_LINK);
    expect(publicIcalUrl('webcal://school.example/calendar/term.ics')).toBe(PUBLIC_LINK);
    expect(publicIcalUrl('https://school.example/calendar/TERM.ICS#frag')).toBe(
      'https://school.example/calendar/TERM.ICS',
    );
    expect(publicIcalUrl('https://school.example:443/calendar/term.ics?v=2')).toBe(
      'https://school.example/calendar/term.ics?v=2',
    );
  });

  test('refuses other schemes, credentials, odd ports, non-ics paths and local hosts', () => {
    for (const bad of [
      '',
      null,
      undefined,
      'http://school.example/calendar/term.ics',
      'ftp://school.example/calendar/term.ics',
      'https://user:pass@school.example/calendar/term.ics',
      'https://school.example:8443/calendar/term.ics',
      'https://school.example/calendar/term',
      'https://school.example/calendar/term.ics.txt',
      'https://localhost/calendar/term.ics',
      'https://localhost./calendar/term.ics',
      'https://calendar.local/term.ics',
      'https://service.internal/term.ics',
      'https://box/term.ics',
      'https://127.0.0.1/term.ics',
      'https://10.0.0.8/term.ics',
      'https://172.16.1.4/term.ics',
      'https://192.168.1.20/term.ics',
      'https://169.254.1.2/term.ics',
      'https://[::1]/term.ics',
      'https://[fe80::1]/term.ics',
    ]) {
      expect({ bad, url: publicIcalUrl(bad) }).toEqual({ bad, url: null });
    }
  });

  test('the public-link help does not replace the strict Google help', () => {
    expect(PUBLIC_ICAL_URL_HELP).toContain('ends with .ics');
    expect(PUBLIC_ICAL_URL_HELP).not.toBe(ICAL_URL_HELP);
    expect(ICAL_URL_HELP).toContain('calendar.google.com');
  });
});

describe('public-link calendars through the Keeper routes', () => {
  let tmp: string;
  type App = ReturnType<typeof createApp>;

  function freshApp(): App {
    const app = createApp(join(tmp, `${rid('calendar-public')}.sqlite`));
    seedUsers(app.db);
    return app;
  }

  function sessionFor(app: App, name: string): string {
    const raw = `${rid('pub')}${crypto.randomUUID().replaceAll('-', '')}`;
    const at = new Date();
    app.db
      .query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
      .run(
        sha256(raw),
        userId(name),
        at.toISOString(),
        new Date(at.getTime() + 3_600_000).toISOString(),
        'calendar-public-test',
      );
    return `${COOKIE}=${raw}`;
  }

  function post(app: App, path: string, cookie: string, body?: unknown): Promise<Response> {
    return app.fetch(
      new Request(`http://burrow.local${path}`, {
        method: 'POST',
        headers: {
          cookie,
          origin: 'http://burrow.local',
          host: 'burrow.local',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  }

  function get(app: App, path: string, cookie: string): Promise<Response> {
    return app.fetch(new Request(`http://burrow.local${path}`, { headers: { cookie } }));
  }

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'burrow-calendar-public-'));
  });

  afterAll(() => {
    stopCalendar();
    rmSync(tmp, { recursive: true, force: true });
  });

  test('adds, syncs and removes a public calendar, and never stores the link in audit', async () => {
    const app = freshApp();
    const alex = sessionFor(app, 'Alex');
    const calls: { method: string; url: string }[] = [];
    setCalendarFetch(async (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input) });
      return new Response(upcomingIcs(), { status: 200, headers: { 'content-type': 'text/calendar' } });
    });

    const added = await post(app, '/api/m/calendar/feeds', alex, {
      label: '  School   term  ',
      url: 'webcal://school.example/calendar/term.ics',
    });
    expect(added.status).toBe(200);
    const addedFeed = await added.json();
    expect(addedFeed).toMatchObject({
      id: 'extra-1',
      label: 'School term',
      person: null,
      state: 'not_connected',
      last_error: null,
    });
    expect(dormantReason(app.db)).toBeNull();
    expect(liveFeeds(app.db).map((feed) => feed.id)).toEqual(['extra-1']);
    expect(feedConfig('extra-1', app.db)).toMatchObject({
      configured: true,
      icalUrl: PUBLIC_LINK,
      label: 'School term',
    });

    const synced = await post(app, '/api/m/calendar/feeds/extra-1/sync', alex);
    expect(synced.status).toBe(200);
    const syncedFeed = await synced.json();
    expect(syncedFeed).toMatchObject({ id: 'extra-1', label: 'School term', state: 'connected', stale: false });
    expect(calls).toEqual([{ method: 'GET', url: PUBLIC_LINK }]);
    expect(
      app.db.query<{ feed_id: string }, []>('SELECT feed_id FROM calendar_events').all(),
    ).toEqual([{ feed_id: 'extra-1' }]);

    const state = await get(app, '/api/m/calendar/state', alex).then((res) => res.json());
    expect(state.feeds.map((feed: { id: string }) => feed.id)).toEqual(['family', 'work', 'extra-1']);
    expect(state.feeds.find((feed: { id: string }) => feed.id === 'extra-1').label).toBe('School term');

    const audit = app.db
      .query<{ action: string; target: string | null; meta: string | null }, []>(
        "SELECT action, target, meta FROM audit_log WHERE action LIKE 'calendar.%' ORDER BY id",
      )
      .all();
    expect(audit.map(({ action, target }) => `${action}:${target}`)).toEqual([
      'calendar.feed.add:extra-1',
      'calendar.feed.sync:extra-1',
    ]);
    expect(audit.map((row) => row.meta).join(' ')).not.toContain('http');
    expect(audit.map((row) => row.meta).join(' ')).not.toContain('term.ics');

    const removed = await post(app, '/api/m/calendar/feeds/extra-1/remove', alex);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ ok: true, id: 'extra-1' });
    expect(app.db.query('SELECT * FROM calendar_events').all()).toEqual([]);
    expect(app.db.query('SELECT * FROM calendar_public_feeds').all()).toEqual([]);
    expect(app.db.query('SELECT * FROM calendar_feeds WHERE id = ?').all('extra-1')).toEqual([]);
    const after = await get(app, '/api/m/calendar/state', alex).then((res) => res.json());
    expect(after.feeds.map((feed: { id: string }) => feed.id)).toEqual(['family', 'work']);
    expect(
      app.db
        .query<{ action: string; target: string | null }, []>(
          "SELECT action, target FROM audit_log WHERE action = 'calendar.feed.remove'",
        )
        .all(),
    ).toEqual([{ action: 'calendar.feed.remove', target: 'extra-1' }]);

    app.db.close();
  });

  test('refuses bad links, duplicate links and non-keepers with a clear answer', async () => {
    const app = freshApp();
    const alex = sessionFor(app, 'Alex');
    const nora = sessionFor(app, 'Nora');

    const member = await post(app, '/api/m/calendar/feeds', nora, { label: 'School', url: PUBLIC_LINK });
    expect(member.status).toBe(403);

    for (const body of [
      { label: '', url: PUBLIC_LINK },
      { label: 'School', url: 'http://school.example/term.ics' },
      { label: 'School', url: 'https://127.0.0.1/term.ics' },
      { label: 'School', url: 'https://school.example/term' },
      { label: 'x'.repeat(61), url: PUBLIC_LINK },
    ]) {
      const res = await post(app, '/api/m/calendar/feeds', alex, body);
      expect(res.status).toBe(400);
    }
    const invalid = await post(app, '/api/m/calendar/feeds', alex, {
      label: 'School',
      url: 'https://127.0.0.1/term.ics',
    });
    expect((await invalid.json()).message).toContain(PUBLIC_ICAL_URL_HELP);

    expect((await post(app, '/api/m/calendar/feeds', alex, { label: 'School', url: PUBLIC_LINK })).status).toBe(200);
    const duplicate = await post(app, '/api/m/calendar/feeds', alex, { label: 'School again', url: PUBLIC_LINK });
    expect(duplicate.status).toBe(400);
    const duplicateBody = await duplicate.json();
    expect(duplicateBody.message).toContain('already added');
    // The link is never echoed back in an error.
    expect(JSON.stringify(duplicateBody)).not.toContain('term.ics');

    const base = await post(app, '/api/m/calendar/feeds/family/remove', alex);
    expect(base.status).toBe(400);
    const unknown = await post(app, '/api/m/calendar/feeds/extra-6/remove', alex);
    expect(unknown.status).toBe(404);
    expect((await get(app, '/api/m/calendar/state', alex)).status).toBe(200);

    app.db.close();
  });

  test('allows six added calendars and refuses a seventh', async () => {
    const app = freshApp();
    const alex = sessionFor(app, 'Alex');
    for (let n = 1; n <= 6; n += 1) {
      const res = await post(app, '/api/m/calendar/feeds', alex, {
        label: `Calendar ${n}`,
        url: `https://cal${n}.example/feed.ics`,
      });
      expect(res.status).toBe(200);
      expect((await res.json()).id).toBe(`extra-${n}`);
    }
    const seventh = await post(app, '/api/m/calendar/feeds', alex, {
      label: 'Calendar 7',
      url: 'https://cal7.example/feed.ics',
    });
    expect(seventh.status).toBe(400);
    expect((await seventh.json()).message).toContain('up to 6 calendars');

    const state = await get(app, '/api/m/calendar/state', alex).then((res) => res.json());
    expect(state.feeds.map((feed: { id: string }) => feed.id)).toEqual([
      'family', 'work', 'extra-1', 'extra-2', 'extra-3', 'extra-4', 'extra-5', 'extra-6',
    ]);

    const removed = await post(app, '/api/m/calendar/feeds/extra-3/remove', alex);
    expect(removed.status).toBe(200);
    const reused = await post(app, '/api/m/calendar/feeds', alex, {
      label: 'Replacement',
      url: 'https://cal7.example/feed.ics',
    });
    expect(reused.status).toBe(200);
    expect((await reused.json()).id).toBe('extra-3');
    app.db.close();
  });

  test('a failing public link reports a generic message, never the link', async () => {
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    db.query(
      'INSERT INTO calendar_public_feeds (id, label, url, created_at) VALUES (?, ?, ?, ?)',
    ).run('extra-1', 'School', PUBLIC_LINK, new Date(NOW).toISOString());
    seedFeeds(db, NOW);
    setCalendarFetch(async () => new Response('no', { status: 404 }));
    const outcome = await syncFeed(db, 'extra-1', NOW);
    expect(outcome).toMatchObject({ feed: 'extra-1', result: 'disconnected' });
    const row = db
      .query<{ state: string; last_error: string }, []>(
        "SELECT state, last_error FROM calendar_feeds WHERE id = 'extra-1'",
      )
      .get()!;
    expect(row.state).toBe('disconnected');
    expect(row.last_error).toContain('the calendar link refused this request (404)');
    expect(row.last_error).not.toContain('school.example');
    expect(row.last_error).not.toContain('term.ics');
    db.close();
  });

  test('follows a public redirect, but refuses a redirect toward a private address', async () => {
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    db.query(
      'INSERT INTO calendar_public_feeds (id, label, url, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)',
    ).run(
      'extra-1', 'Redirected', PUBLIC_LINK, new Date(NOW).toISOString(),
      'extra-2', 'Unsafe', 'https://school.example/unsafe.ics', new Date(NOW).toISOString(),
    );
    seedFeeds(db, NOW);
    const calls: { url: string; method: string; redirect: string | undefined }[] = [];
    setCalendarFetch(async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET', redirect: init?.redirect });
      if (url === PUBLIC_LINK) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.school.example/term-final.ics' },
        });
      }
      if (url === 'https://cdn.school.example/term-final.ics') {
        return new Response(
          ics(
            'BEGIN:VEVENT',
            'UID:term-start@school.example',
            'SUMMARY:Term starts',
            'DTSTART:20260902T170000Z',
            'DTEND:20260902T180000Z',
            'END:VEVENT',
          ),
          { status: 200 },
        );
      }
      if (url === 'https://school.example/unsafe.ics') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1/private.ics' },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    const good = await syncFeed(db, 'extra-1', NOW);
    expect(good).toMatchObject({ feed: 'extra-1', result: 'synced', events: 1 });
    expect(calls).toEqual([
      { url: PUBLIC_LINK, method: 'GET', redirect: 'manual' },
      { url: 'https://cdn.school.example/term-final.ics', method: 'GET', redirect: 'manual' },
    ]);

    const unsafe = await syncFeed(db, 'extra-2', NOW);
    expect(unsafe).toMatchObject({ feed: 'extra-2', result: 'disconnected' });
    const row = db
      .query<{ state: string; last_error: string }, []>(
        "SELECT state, last_error FROM calendar_feeds WHERE id = 'extra-2'",
      )
      .get()!;
    expect(row.state).toBe('disconnected');
    expect(row.last_error).toContain('redirected to an address it may not read');
    expect(calls.some((call) => call.url.includes('127.0.0.1'))).toBe(false);
    expect(db.query('SELECT * FROM calendar_events WHERE feed_id = ?').all('extra-2')).toEqual([]);
    db.close();
  });

  test('the Keeper desk offers the add form, counts added calendars and offers remove', () => {
    const family: CalendarFeed = {
      id: 'family',
      label: 'Family',
      person: null,
      state: 'not_connected',
      account_email: null,
      last_synced_at: null,
      last_error: null,
      stale: true,
    };
    const work: CalendarFeed = { ...family, id: 'work', label: 'Dad · work', person: { id: '', name: 'Dad' } };
    const extra = (n: number): CalendarFeed => ({
      ...family,
      id: `extra-${n}` as CalendarFeed['id'],
      label: `Calendar ${n}`,
      state: 'connected',
      last_synced_at: new Date(NOW).toISOString(),
      stale: false,
    });
    const state: CalendarState = {
      feeds: [family, work, extra(1)],
      now: new Date(NOW).toISOString(),
      tz: 'America/Chicago',
      synced_at: new Date(NOW).toISOString(),
      stale: true,
      stale_after_ms: 7_200_000,
    };
    const html = renderToStaticMarkup(
      createElement(CalendarKeeperView, {
        state,
        now: new Date(NOW),
        pending: null,
        notice: null,
        onAction: () => undefined,
        onAddCalendar: () => undefined,
        onRemoveCalendar: () => undefined,
      }),
    );
    expect(html).toContain('More calendars');
    expect(html).toContain('1 of 6 added');
    expect(html).toContain('data-cal-extra-add="true"');
    expect(html).toContain('data-cal-action="extra-1:remove"');
    expect(html).toContain('Remove calendar');
    expect(html).toContain('Calendar 1');
    expect(html).not.toContain(PUBLIC_LINK);

    const full: CalendarState = {
      ...state,
      feeds: [family, work, extra(1), extra(2), extra(3), extra(4), extra(5), extra(6)],
    };
    const fullHtml = renderToStaticMarkup(
      createElement(CalendarKeeperView, {
        state: full,
        now: new Date(NOW),
        pending: null,
        notice: null,
        onAction: () => undefined,
        onAddCalendar: () => undefined,
        onRemoveCalendar: () => undefined,
      }),
    );
    expect(fullHtml).toContain('6 of 6 added');
    expect(fullHtml).toContain('All 6 added calendars are in use');
    expect(fullHtml).not.toContain('data-cal-extra-add="true"');
  });

  test('the legend lists an added calendar with its own name', () => {
    const family: CalendarFeed = {
      id: 'family', label: 'Family', person: null, state: 'connected',
      account_email: null, last_synced_at: new Date(NOW).toISOString(), last_error: null, stale: false,
    };
    const work: CalendarFeed = {
      ...family, id: 'work', label: 'Dad · work', person: { id: '', name: 'Dad' },
    };
    const extra: CalendarFeed = { ...family, id: 'extra-1', label: 'School term' };
    const html = renderToStaticMarkup(createElement(CalendarLegend, { feeds: [family, work, extra] }));
    expect(html).toContain('data-feed="extra-1"');
    expect(html).toContain('School term');
  });
});

describe('the public-feeds migration keeps existing mirror rows', () => {
  test('rebuilds calendar_feeds without losing rows or events', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'burrow-calendar-public-migrate-'));
    try {
      const path = join(tmp, 'before.sqlite');
      const before = allMigrations().filter(({ name }) => name !== 'calendar/005_public_feeds.sql');
      const old = openDb(path, before);
      seedUsers(old);
      old.query(
        `INSERT INTO calendar_feeds (id, label, state, updated_at)
         VALUES ('family', 'Family', 'connected', ?), ('work', 'Dad · work', 'connected', ?)`,
      ).run(new Date(NOW).toISOString(), new Date(NOW).toISOString());
      old.query(
        `INSERT INTO calendar_events
           (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
         VALUES ('family:kept', 'family', 'Kept', NULL, 0, ?, ?, NULL, NULL, ?)`,
      ).run(NOW, NOW + 3_600_000, new Date(NOW).toISOString());
      const feedIdsBefore = old
        .query<{ id: string }, []>('SELECT id FROM calendar_feeds ORDER BY id')
        .all();
      old.close();

      const migrated = openDb(path, allMigrations());
      expect(
        migrated.query<{ id: string }, []>('SELECT id FROM calendar_feeds ORDER BY id').all(),
      ).toEqual(feedIdsBefore);
      expect(
        migrated.query<{ id: string; title: string }, []>('SELECT id, title FROM calendar_events').all(),
      ).toEqual([{ id: 'family:kept', title: 'Kept' }]);
      expect(
        migrated
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'calendar_public_feeds'",
          )
          .all(),
      ).toEqual([{ name: 'calendar_public_feeds' }]);
      expect(migrated.query('PRAGMA foreign_key_check').all()).toEqual([]);
      migrated.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
