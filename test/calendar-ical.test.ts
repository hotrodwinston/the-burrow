import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { integrationStatus, readIntegrationChange } from '../server/integrations.ts';
import {
  ICAL_URL_HELP,
  googleIcalUrl,
  icalEvents,
} from '../server/modules/calendar/ical.ts';
import {
  feedConfig,
  feedRow,
  liveFeeds,
  seedFeeds,
} from '../server/modules/calendar/feeds.ts';
import {
  resetCalendarFetch,
  setCalendarFetch,
} from '../server/modules/calendar/google.ts';
import { dormantReason, syncFeed } from '../server/modules/calendar/sync.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { CalendarKeeperView, icalStatuses } from '../client/src/screens/CalendarKeeper.tsx';
import type { CalendarFeed, CalendarState } from '../client/src/api.ts';

const LINK =
  'https://calendar.google.com/calendar/ical/family%40example.com/private-abc123/basic.ics';
const NOW = Date.parse('2026-09-01T18:00:00Z');

const ENV_KEYS = [
  'BURROW_CAL_CLIENT_ID',
  'BURROW_CAL_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_CLIENT_ID',
  'BURROW_CAL_FAMILY_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID',
  'BURROW_CAL_WORK_REFRESH_TOKEN',
  'BURROW_CAL_WORK_CALENDAR_ID',
  'BURROW_CAL_WORK_ICAL_URL',
  'BURROW_CAL_FAMILY_ICAL_URL',
] as const;

function clearEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

function ics(...lines: string[]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
    ...lines,
    'END:VCALENDAR',
  ].join('\r\n') + '\r\n';
}

const WINDOW = {
  fromDay: '2026-08-02',
  toDay: '2026-10-31',
  timeMin: '2026-08-02T05:00:00.000Z',
  timeMax: '2026-11-01T05:00:00.000Z',
};

beforeEach(() => {
  clearEnv();
});

afterEach(() => {
  clearEnv();
  resetCalendarFetch();
});

describe('googleIcalUrl', () => {
  test('accepts a Google secret or public iCal address and nothing else', () => {
    expect(googleIcalUrl(LINK)).toBe(LINK);
    expect(googleIcalUrl(`  ${LINK}  `)).toBe(LINK);
    expect(
      googleIcalUrl('https://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics'),
    ).not.toBeNull();
    expect(googleIcalUrl('')).toBeNull();
    expect(googleIcalUrl(null)).toBeNull();
    expect(googleIcalUrl('http://calendar.google.com/calendar/ical/x/private-y/basic.ics')).toBeNull();
    expect(googleIcalUrl('https://evil.example/calendar/ical/x/private-y/basic.ics')).toBeNull();
    expect(googleIcalUrl('https://calendar.google.com/calendar/other/basic.ics')).toBeNull();
    expect(googleIcalUrl('https://calendar.google.com/calendar/ical/x/private-y/basic.txt')).toBeNull();
  });
});

describe('icalEvents', () => {
  test('reads a timed event, an all-day span and escaped text', () => {
    const text = ics(
      'BEGIN:VEVENT',
      'UID:meeting@google.com',
      'SUMMARY:Sponsor call\\, Acme',
      'LOCATION:Room 2\\nSecond floor',
      'DTSTART;TZID=America/Chicago:20260901T130000',
      'DTEND;TZID=America/Chicago:20260901T143000',
      'LAST-MODIFIED:20260828T090000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:camp@google.com',
      'SUMMARY:Church camp',
      'DTSTART;VALUE=DATE:20260904',
      'DTEND;VALUE=DATE:20260907',
      'END:VEVENT',
    );
    const events = icalEvents(text, WINDOW);
    // Google's `<event id>@google.com` UID becomes the event id the API mirror uses.
    const meeting = events.find((event) => event.id === 'meeting')!;
    expect(meeting.summary).toBe('Sponsor call, Acme');
    expect(meeting.location).toBe('Room 2\nSecond floor');
    expect(meeting.start).toEqual({
      dateTime: '2026-09-01T18:00:00.000Z',
      timeZone: 'America/Chicago',
    });
    expect(meeting.end?.dateTime).toBe('2026-09-01T19:30:00.000Z');
    expect(meeting.updated).toBe('2026-08-28T09:00:00.000Z');

    const camp = events.find((event) => event.id === 'camp')!;
    expect(camp.start).toEqual({ date: '2026-09-04' });
    expect(camp.end).toEqual({ date: '2026-09-07' });
  });

  test('expands a weekly rule, drops EXDATE and replaces a moved RECURRENCE-ID instance', () => {
    const text = ics(
      'BEGIN:VEVENT',
      'UID:piano@google.com',
      'SUMMARY:Piano lesson',
      'DTSTART;TZID=America/Chicago:20260831T160000',
      'DTEND;TZID=America/Chicago:20260831T164500',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'EXDATE;TZID=America/Chicago:20260907T160000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:piano@google.com',
      'RECURRENCE-ID;TZID=America/Chicago:20260914T160000',
      'SUMMARY:Piano lesson (moved)',
      'DTSTART;TZID=America/Chicago:20260914T170000',
      'DTEND;TZID=America/Chicago:20260914T174500',
      'END:VEVENT',
    );
    const events = icalEvents(text, WINDOW);
    expect(events.map((event) => event.id)).toEqual([
      'piano#20260831T210000Z',
      'piano#20260914T210000Z',
      'piano#20260921T210000Z',
    ]);
    const moved = events.find((event) => event.id === 'piano#20260914T210000Z')!;
    expect(moved.summary).toBe('Piano lesson (moved)');
    expect(moved.start?.dateTime).toBe('2026-09-14T22:00:00.000Z');
  });

  test('reads a monthly last-Friday rule across the window', () => {
    const text = ics(
      'BEGIN:VEVENT',
      'UID:games@google.com',
      'SUMMARY:Game night',
      'DTSTART;TZID=America/Chicago:20260828T190000',
      'DTEND;TZID=America/Chicago:20260828T210000',
      'RRULE:FREQ=MONTHLY;BYDAY=-1FR',
      'END:VEVENT',
    );
    const events = icalEvents(text, WINDOW);
    expect(events.map((event) => event.start?.dateTime)).toEqual([
      '2026-08-29T00:00:00.000Z', // Aug 28, 7 PM CDT
      '2026-09-26T00:00:00.000Z', // Sep 25, 7 PM CDT
      '2026-10-31T00:00:00.000Z', // Oct 30, 7 PM CDT
    ]);
  });
});

describe('a feed read from an iCal link needs no OAuth', () => {
  test('the link alone configures the feed, syncs through one GET, and stores the rows', async () => {
    process.env.BURROW_CAL_FAMILY_ICAL_URL = LINK;
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    seedFeeds(db, NOW);
    expect(feedConfig('family')).toMatchObject({ configured: true, icalUrl: LINK });
    expect(liveFeeds().map((feed) => feed.id)).toEqual(['family']);
    expect(dormantReason()).toBeNull();

    const calls: { method: string; url: string }[] = [];
    const body = ics(
      'BEGIN:VEVENT',
      'UID:soccer@google.com',
      'SUMMARY:Soccer practice',
      'DTSTART;TZID=America/Chicago:20260901T170000',
      'DTEND;TZID=America/Chicago:20260901T183000',
      'END:VEVENT',
    );
    setCalendarFetch(async (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input) });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/calendar' } });
    });

    const outcome = await syncFeed(db, 'family', NOW);
    expect(outcome).toMatchObject({ feed: 'family', result: 'synced', events: 1 });
    expect(calls).toEqual([{ method: 'GET', url: LINK }]);
    expect(feedRow(db, 'family')?.state).toBe('connected');
    expect(feedRow(db, 'family')?.account_email).toBeNull();
    const row = db
      .query<{ id: string; title: string; start_at: number }, []>(
        'SELECT id, title, start_at FROM calendar_events',
      )
      .get();
    expect(row?.id).toBe('family:soccer');
    expect(row?.title).toBe('Soccer practice');
    expect(row?.start_at).toBe(Date.parse('2026-09-01T22:00:00.000Z'));
    db.close();
  });

  test('a wall-added event listed by the iCal feed is one row, under the id the wall tracks', async () => {
    process.env.BURROW_CAL_FAMILY_ICAL_URL = LINK;
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    seedFeeds(db, NOW);
    const googleId = `b0${'a'.repeat(32)}`;
    const restoredId = `b0${'b'.repeat(32)}`;
    db.query(
      "INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'wall', 'saved'), (?, ?, 'wall', 'saved')",
    ).run(googleId, userId('Nora'), restoredId, userId('Nora'));
    const insert = db.query(
      `INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
       VALUES (?, 'family', ?, NULL, 0, ?, ?, NULL, NULL, ?)`,
    );
    // One row from Google's reply (Z), one restored local row (+00:00).
    insert.run(`family:${googleId}`, 'Board game night', NOW, NOW + 3_600_000, new Date(NOW - 3_600_000).toISOString());
    insert.run(`family:${restoredId}`, 'Pancake breakfast', NOW, NOW + 3_600_000, new Date(NOW - 3_600_000).toISOString().replace('Z', '+00:00'));
    const body = ics(
      'BEGIN:VEVENT',
      `UID:${googleId}@google.com`,
      'SUMMARY:Board game night (phone edit)',
      'DTSTART:20260901T180000Z',
      'DTEND:20260901T190000Z',
      'LAST-MODIFIED:20260901T173000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      `UID:${restoredId}@google.com`,
      'SUMMARY:Pancake breakfast',
      'DTSTART:20260901T180000Z',
      'DTEND:20260901T190000Z',
      'LAST-MODIFIED:20260901T173000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:phone@google.com',
      'SUMMARY:Library day',
      'DTSTART:20260902T180000Z',
      'DTEND:20260902T190000Z',
      'END:VEVENT',
    );
    setCalendarFetch(async () => new Response(body, { status: 200 }));
    const outcome = await syncFeed(db, 'family', NOW);
    expect(outcome).toMatchObject({ feed: 'family', result: 'synced', events: 3 });
    const rows = db
      .query<{ id: string; title: string }, []>('SELECT id, title FROM calendar_events ORDER BY id')
      .all();
    expect(rows).toEqual([
      { id: `family:${googleId}`, title: 'Board game night (phone edit)' },
      { id: `family:${restoredId}`, title: 'Pancake breakfast' },
      { id: 'family:phone', title: 'Library day' },
    ]);
    db.close();
  });

  test('a refused link disconnects the feed without printing the link', async () => {
    process.env.BURROW_CAL_FAMILY_ICAL_URL = LINK;
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    seedFeeds(db, NOW);
    setCalendarFetch(async () => new Response('no', { status: 404 }));
    const outcome = await syncFeed(db, 'family', NOW);
    expect(outcome.result).toBe('disconnected');
    expect(outcome.error).toContain('Google refused this iCal link (404)');
    expect(JSON.stringify(outcome)).not.toContain(LINK);
    expect(JSON.stringify(outcome)).not.toContain('private-abc123');
    expect(feedRow(db, 'family')?.state).toBe('disconnected');
    db.close();
  });
});

describe('the iCal link is hidden like a token', () => {
  test('integration status reports set + source and never the value', () => {
    process.env.BURROW_CAL_FAMILY_ICAL_URL = LINK;
    const db = openDb(':memory:', allMigrations());
    const status = integrationStatus(db);
    const field = status.groups.flatMap((group) => group.fields).find((entry) => entry.key === 'BURROW_CAL_FAMILY_ICAL_URL')!;
    expect(field.secret).toBe(true);
    expect(field.set).toBe(true);
    expect(field.source).toBe('env');
    expect(field.value).toBeNull();
    expect(JSON.stringify(status)).not.toContain(LINK);
    expect(JSON.stringify(status)).not.toContain('private-abc123');
    db.close();
  });

  test('saving accepts a Google link and refuses anything else', () => {
    expect(readIntegrationChange({ set: { BURROW_CAL_FAMILY_ICAL_URL: LINK } }).set).toEqual({
      BURROW_CAL_FAMILY_ICAL_URL: LINK,
    });
    expect(() => readIntegrationChange({ set: { BURROW_CAL_FAMILY_ICAL_URL: 'https://evil.example/x.ics' } })).toThrow(ICAL_URL_HELP);
    expect(() => readIntegrationChange({ set: { BURROW_CAL_WORK_ICAL_URL: 'http://calendar.google.com/calendar/ical/x/basic.ics' } })).toThrow(ICAL_URL_HELP);
  });
});

describe('the Keeper test route and the desk form', () => {
  let tmp: string;
  type App = ReturnType<typeof createApp>;

  function freshApp(): App {
    const app = createApp(join(tmp, `${rid('calendar-ical')}.sqlite`));
    seedUsers(app.db);
    return app;
  }

  function sessionFor(app: App, name: string): string {
    const raw = `${rid('ical')}${crypto.randomUUID().replaceAll('-', '')}`;
    const at = new Date();
    app.db
      .query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
      .run(sha256(raw), userId(name), at.toISOString(), new Date(at.getTime() + 3_600_000).toISOString(), 'calendar-ical-test');
    return `${COOKIE}=${raw}`;
  }

  function post(app: App, path: string, cookie: string, body: unknown): Promise<Response> {
    return app.fetch(
      new Request(`http://burrow.local${path}`, {
        method: 'POST',
        headers: { cookie, origin: 'http://burrow.local', host: 'burrow.local', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  }

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'burrow-calendar-ical-'));
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  test('tests a typed link and the saved link, never echoing it', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, 'Alex');
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
    const body = ics(
      'BEGIN:VEVENT',
      'UID:soccer@google.com',
      'SUMMARY:Soccer practice',
      `DTSTART:${tomorrow}T180000Z`,
      `DTEND:${tomorrow}T193000Z`,
      'END:VEVENT',
    );
    const urls: string[] = [];
    setCalendarFetch(async (input) => {
      urls.push(String(input));
      return new Response(body, { status: 200 });
    });

    const res = await post(app, '/api/m/calendar/ical/test', cookie, { feed: 'family', url: LINK });
    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(answer).toEqual({ ok: true, feed: 'family', events: 1, message: 'The link works. 1 event in the last 30 and next 60 days.' });
    expect(JSON.stringify(answer)).not.toContain(LINK);
    expect(urls).toEqual([LINK]);

    process.env.BURROW_CAL_FAMILY_ICAL_URL = LINK;
    const saved = await post(app, '/api/m/calendar/ical/test', cookie, { feed: 'family' });
    expect(saved.status).toBe(200);
    expect(urls).toEqual([LINK, LINK]);

    const audit = app.db
      .query<{ action: string; meta: string }, []>("SELECT action, meta FROM audit_log WHERE action = 'calendar.ical.test' ORDER BY id")
      .all();
    expect(audit.length).toBe(2);
    expect(JSON.stringify(audit)).not.toContain(LINK);
    expect(JSON.stringify(audit)).not.toContain('private-abc123');

    const refused = await post(app, '/api/m/calendar/ical/test', cookie, { feed: 'family', url: 'https://evil.example/x.ics' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      error: 'bad_request',
      message: expect.stringContaining('Secret address in iCal format'),
    });
    app.db.close();
  });

  test('a member cannot test a link and the route requires a body', async () => {
    const app = freshApp();
    const nora = sessionFor(app, 'Nora');
    const denied = await post(app, '/api/m/calendar/ical/test', nora, { feed: 'family', url: LINK });
    expect(denied.status).toBe(403);
    const alex = sessionFor(app, 'Alex');
    const empty = await post(app, '/api/m/calendar/ical/test', alex, {});
    expect(empty.status).toBe(400);
    app.db.close();
  });

  test('the Keeper desk renders a hidden paste field and test/save buttons per feed', () => {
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
    const state: CalendarState = {
      feeds: [family, work],
      now: new Date(NOW).toISOString(),
      tz: 'America/Chicago',
      synced_at: null,
      stale: true,
      stale_after_ms: 7_200_000,
    };
    const statuses = icalStatuses({
      applied: true,
      groups: [
        {
          id: 'calendar',
          title: 'Google Calendar',
          note: '',
          fields: [
            {
              key: 'BURROW_CAL_FAMILY_ICAL_URL',
              label: 'Family calendar iCal link',
              help: '',
              kind: 'url',
              secret: true,
              restart: false,
              value: null,
              set: true,
              source: 'ui',
            },
            {
              key: 'BURROW_CAL_WORK_ICAL_URL',
              label: 'Work calendar iCal link',
              help: '',
              kind: 'url',
              secret: true,
              restart: false,
              value: null,
              set: false,
              source: 'unset',
            },
          ],
        },
      ],
    });
    const html = renderToStaticMarkup(
      createElement(CalendarKeeperView, {
        state,
        now: new Date(NOW),
        pending: null,
        notice: null,
        onAction: () => undefined,
        ical: statuses,
        icalBusy: null,
        icalNotice: null,
        icalReset: 0,
        onIcal: () => undefined,
      }),
    );
    expect(html.match(/type="password"/g) ?? []).toHaveLength(2);
    expect(html).toContain('data-cal-ical="family:test"');
    expect(html).toContain('data-cal-ical="work:test"');
    expect(html).toContain('data-cal-ical="family:save"');
    expect(html).toContain('data-cal-ical="family:clear"');
    expect(html).toContain('Test link');
    expect(html).toContain('set · saved here');
    expect(html).not.toContain(LINK);
  });
});

